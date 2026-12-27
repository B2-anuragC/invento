// The Gallery's link to Google Drive on this phone: the person's own Google
// account, signed in with Google on the device. Nothing goes through the
// Invento server. Files live in an "Invento" folder in their Drive.
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as FileSystem from 'expo-file-system/legacy';
import { randomUUID } from 'expo-crypto';
import { GoogleSignin, isErrorWithCode, isSuccessResponse, statusCodes, type User } from '@react-native-google-signin/google-signin';
import {
  createFolderRequest,
  driveErrorMessage,
  fileContentUrl,
  fileUrl,
  folderSearchUrl,
  listFilesUrl,
  multipartUpload,
  parseDriveFile,
  parseFileList,
  parseFolderId,
  DRIVE_FILE_SCOPE,
  type DriveFile,
  type DriveFileList,
} from './google-drive-core';
import { createUploadQueue, DriveRequestError, type QueuedUpload } from './drive-upload-queue';

export type DriveAccount = { email: string; name: string | null; photo: string | null };

/** Google Drive in the Gallery works in the Android app. */
export const driveAvailable = Platform.OS === 'android';

const FOLDER_KEY = 'invento.drive.folderId';
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

let configured = false;
function configure() {
  if (configured || !driveAvailable) return;
  const webClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim();
  GoogleSignin.configure({ scopes: [DRIVE_FILE_SCOPE], ...(webClientId ? { webClientId } : {}) });
  configured = true;
}

// ---- Account --------------------------------------------------------------

let account: DriveAccount | null = null;
const accountListeners = new Set<(account: DriveAccount | null) => void>();
const toAccount = (user: User): DriveAccount => ({ email: user.user.email, name: user.user.name, photo: user.user.photo });
function setAccount(next: DriveAccount | null) {
  account = next;
  for (const listener of accountListeners) listener(next);
}

export function onDriveAccountChange(listener: (account: DriveAccount | null) => void) {
  accountListeners.add(listener);
  return () => { accountListeners.delete(listener); };
}

/** The connected account, restoring an earlier sign-in quietly. */
export async function currentDriveAccount(): Promise<DriveAccount | null> {
  if (!driveAvailable) return null;
  configure();
  if (account) return account;
  if (!GoogleSignin.hasPreviousSignIn()) return null;
  const user = GoogleSignin.getCurrentUser();
  if (user && user.scopes.includes(DRIVE_FILE_SCOPE)) { setAccount(toAccount(user)); return account; }
  try {
    const restored = await GoogleSignin.signInSilently();
    if (restored.type === 'success' && restored.data.scopes.includes(DRIVE_FILE_SCOPE)) setAccount(toAccount(restored.data));
  } catch {
    // Offline: still treat the earlier sign-in as connected.
    if (user) setAccount(toAccount(user));
  }
  return account;
}

/** Opens Google sign-in and asks for access to the files Invento creates. Null when cancelled. */
export async function connectDrive(): Promise<DriveAccount | null> {
  if (!driveAvailable) throw new Error('Google Drive is available in the Android app.');
  configure();
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const response = await GoogleSignin.signIn();
    if (!isSuccessResponse(response)) return null;
    let user = response.data;
    if (!user.scopes.includes(DRIVE_FILE_SCOPE)) {
      const granted = await GoogleSignin.addScopes({ scopes: [DRIVE_FILE_SCOPE] });
      if (!granted || !isSuccessResponse(granted) || !granted.data.scopes.includes(DRIVE_FILE_SCOPE)) throw new Error('Allow Invento to save files in your Google Drive to use the Gallery.');
      user = granted.data;
    }
    await SecureStore.deleteItemAsync(FOLDER_KEY).catch(() => undefined);
    setAccount(toAccount(user));
    void uploadQueue.drain();
    return account;
  } catch (cause) {
    if (isErrorWithCode(cause)) {
      if (cause.code === statusCodes.SIGN_IN_CANCELLED) return null;
      if (cause.code === statusCodes.IN_PROGRESS) throw new Error('Google sign-in is already open.');
      if (cause.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) throw new Error('Google Play services are needed to connect Google Drive.');
      if (/DEVELOPER_ERROR|\b10\b/.test(String(cause.message))) throw new Error('Google sign-in is not set up for this app build yet (OAuth client / SHA-1).');
    }
    throw cause instanceof Error ? cause : new Error('Could not connect Google Drive.');
  }
}

/** Disconnects Drive on this phone. Files already in Drive stay there. */
export async function disconnectDrive(): Promise<void> {
  if (!driveAvailable) return;
  configure();
  await GoogleSignin.revokeAccess().catch(() => undefined);
  await GoogleSignin.signOut().catch(() => undefined);
  await SecureStore.deleteItemAsync(FOLDER_KEY).catch(() => undefined);
  setAccount(null);
}

// ---- Requests -------------------------------------------------------------

// The Android sign-in module keeps one pending getTokens call: a second call
// made before the first settles rejects the first (ASYNC_OP_IN_PROGRESS). The
// Gallery asks for a token per thumbnail at once, so every caller shares the
// call that is already running.
let tokenRequest: Promise<string> | null = null;

async function requestToken(): Promise<string> {
  try {
    return (await GoogleSignin.getTokens()).accessToken;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (/network|connect|timeout|unreachable/i.test(message)) {
      throw new DriveRequestError('Could not reach Google. Check the internet connection.', 0);
    }
    console.warn('[google-drive] getTokens failed', cause);
    throw new DriveRequestError('Google Drive needs you to sign in again. In Profile › Google Drive, disconnect, then connect again.', 401);
  }
}

async function accessToken(): Promise<string> {
  configure();
  if (!(await currentDriveAccount())) throw new DriveRequestError('Connect Google Drive first.', 401);
  tokenRequest ??= requestToken().finally(() => { tokenRequest = null; });
  return tokenRequest;
}

/** Headers for loading a Drive image or thumbnail with expo-image. */
export async function driveImageHeaders(): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await accessToken()}` };
}

async function driveFetch(url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS, retried = false): Promise<unknown> {
  const token = await accessToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: controller.signal, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` } });
  } catch {
    throw new DriveRequestError('Could not reach Google Drive. Check the internet connection.', 0);
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 401 && !retried) {
    // The cached token expired: drop it and try once with a fresh one.
    await GoogleSignin.clearCachedAccessToken(token).catch(() => undefined);
    return driveFetch(url, init, timeoutMs, true);
  }
  if (response.status === 204) return null;
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new DriveRequestError(driveErrorMessage(response.status, body), response.status);
  return body;
}

let folderLookup: Promise<string> | null = null;

/** The "Invento" folder's id, found or created once and then remembered. */
export function driveFolderId(): Promise<string> {
  folderLookup ??= (async () => {
    const saved = await SecureStore.getItemAsync(FOLDER_KEY).catch(() => null);
    if (saved) return saved;
    let id = parseFolderId(await driveFetch(folderSearchUrl()));
    if (!id) {
      const request = createFolderRequest();
      id = parseDriveFile(await driveFetch(request.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: request.body })).id;
    }
    await SecureStore.setItemAsync(FOLDER_KEY, id).catch(() => undefined);
    return id;
  })().finally(() => { folderLookup = null; });
  return folderLookup;
}

async function withFolder<T>(run: (folderId: string) => Promise<T>): Promise<T> {
  try {
    return await run(await driveFolderId());
  } catch (cause) {
    // The folder was deleted in Drive: forget it and make a new one.
    if (cause instanceof DriveRequestError && cause.status === 404) {
      await SecureStore.deleteItemAsync(FOLDER_KEY).catch(() => undefined);
      return run(await driveFolderId());
    }
    throw cause;
  }
}

export function listDriveFiles(pageToken?: string): Promise<DriveFileList> {
  return withFolder(async (folderId) => parseFileList(await driveFetch(listFilesUrl(folderId, pageToken))));
}

export async function getDriveFile(id: string): Promise<DriveFile> {
  return parseDriveFile(await driveFetch(`${fileUrl(id)}?fields=${encodeURIComponent('id,name,mimeType,thumbnailLink,webViewLink,createdTime,size')}`));
}

/** Moves a file to the bin in Drive, so a mistaken delete can be undone there. */
export async function deleteDriveFile(id: string): Promise<void> {
  await driveFetch(`${fileUrl(id)}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
}

/** The address of a file's full content, for viewing with driveImageHeaders(). */
export const driveContentUrl = fileContentUrl;

async function uploadQueued(item: QueuedUpload): Promise<DriveFile> {
  let base64: string;
  try {
    base64 = await FileSystem.readAsStringAsync(item.localUri, { encoding: FileSystem.EncodingType.Base64 });
  } catch {
    throw new DriveRequestError('The saved copy of this file is missing. Remove it and add it again.', 400);
  }
  return withFolder(async (folderId) => {
    const request = multipartUpload({ name: item.name, mimeType: item.mimeType, base64, folderId, boundary: `invento-${randomUUID()}` });
    return parseDriveFile(await driveFetch(request.url, { method: 'POST', headers: { 'Content-Type': request.contentType }, body: request.body }, UPLOAD_TIMEOUT_MS));
  });
}

// ---- Upload queue (saved in the app's own storage) -------------------------

const queueDir = () => `${FileSystem.documentDirectory ?? ''}drive-uploads/`;
const queueFile = () => `${queueDir()}queue.json`;

export const uploadQueue = createUploadQueue({
  async load() {
    if (!driveAvailable || !FileSystem.documentDirectory) return [];
    const info = await FileSystem.getInfoAsync(queueFile());
    if (!info.exists) return [];
    const data: unknown = JSON.parse(await FileSystem.readAsStringAsync(queueFile()));
    return Array.isArray(data) ? data : [];
  },
  async save(items) {
    if (!FileSystem.documentDirectory) return;
    await FileSystem.makeDirectoryAsync(queueDir(), { intermediates: true }).catch(() => undefined);
    await FileSystem.writeAsStringAsync(queueFile(), JSON.stringify(items));
  },
  async keepFile(file, id) {
    if (!FileSystem.documentDirectory) throw new Error('App file storage is unavailable.');
    await FileSystem.makeDirectoryAsync(queueDir(), { intermediates: true }).catch(() => undefined);
    const extension = file.name.match(/\.[a-z0-9]{2,5}$/i)?.[0] ?? '';
    const to = `${queueDir()}${id}${extension}`;
    await FileSystem.copyAsync({ from: file.uri, to });
    const info = await FileSystem.getInfoAsync(to);
    return { uri: to, ...(info.exists && typeof info.size === 'number' ? { size: info.size } : {}) };
  },
  async deleteFile(uri) {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  },
  upload: uploadQueued,
  canUpload: async () => driveAvailable && !!(await currentDriveAccount()),
  now: () => new Date(),
  newId: () => randomUUID(),
});
