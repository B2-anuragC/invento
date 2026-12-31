// Full shop backup on the phone: the server builds and reads the .zip (with
// every image), the phone downloads it to share or save, and uploads one to
// restore. Owners only. See docs/features/shop-backup/README.md.
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import { BACKUP_MIME_TYPE, backupFileName, type BackupPreview, type BackupRestoreResult } from '@invento/shared';
import { ApiError, appSession, backupRequest, fetchBusinesses, getApiServerUrl, GUEST_BACKUP_MESSAGE, persistSession, type AppSession } from './api';
import { offlineCommands, refreshOfflineSnapshot, syncOffline } from './offline-catalog';
import { ownShopFor } from './own-shop';
import { isDeviceOnly } from './runtime-mode';

export const OWNER_ONLY_MESSAGE = 'Only the shop owner can download or restore a full backup.';
export const OFFLINE_MESSAGE = 'A backup needs a connection to the server. Connect to the internet and try again.';

export type BackupFile = { uri: string; name: string; size: number };

/** The shop's membership of the signed-in person; this also renews the session, so the tokens used below are fresh. */
async function ownerMembership(session: AppSession) {
  if (isDeviceOnly(session)) throw new Error(GUEST_BACKUP_MESSAGE);
  const memberships = await fetchBusinesses(session).catch((error: unknown) => {
    if (error instanceof ApiError) throw error;
    throw new Error(OFFLINE_MESSAGE);
  });
  return memberships.find((m) => m.business.id === session.businessId) ?? null;
}

/** Tokens may have been renewed by the call before; always send the latest. */
const authHeaders = (session: AppSession, businessId?: string): Record<string, string> => {
  const current = appSession.current?.user.id === session.user.id ? appSession.current : session;
  return { Authorization: `Bearer ${current.accessToken}`, ...(businessId ? { 'X-Business-Id': businessId } : {}) };
};

/** The server's message in an error body (JSON), or a general one. */
function errorFromBody(body: string, status: number): Error {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string }; message?: string };
    const message = parsed.error?.message ?? parsed.message;
    if (message) return new ApiError(message, status);
  } catch {
    /* not JSON */
  }
  return new ApiError(status === 413 ? 'This backup is larger than the server accepts.' : 'The server could not complete this. Try again.', status);
}

/**
 * Downloads the whole shop as one .zip into the app's files. Changes still
 * waiting on this phone are synced first, so the backup includes them.
 */
export async function downloadShopBackup(session: AppSession): Promise<BackupFile> {
  if (isDeviceOnly(session)) throw new Error(GUEST_BACKUP_MESSAGE);
  await syncOffline(session, true).catch(() => undefined);
  const waiting = (await offlineCommands(session)).length;
  if (waiting) throw new Error(`${waiting} change${waiting === 1 ? '' : 's'} on this phone ${waiting === 1 ? 'has' : 'have'} not reached the server yet. Open Sync status, sync ${waiting === 1 ? 'it' : 'them'}, then download the backup so nothing is left out.`);
  const membership = await ownerMembership(session);
  if (membership?.role !== 'OWNER') throw new Error(OWNER_ONLY_MESSAGE);
  if (!FileSystem.documentDirectory) throw new Error('App file storage is unavailable.');

  // Only the latest backup is kept on the phone: each one holds every price and contact.
  const dir = `${FileSystem.documentDirectory}exports/`;
  await FileSystem.deleteAsync(dir, { idempotent: true });
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const name = backupFileName(membership.business.slug);
  const uri = `${dir}${name}`;
  const result = await FileSystem.downloadAsync(`${getApiServerUrl()}/backup/export`, uri, { headers: authHeaders(session, session.businessId) }).catch(() => {
    throw new Error(OFFLINE_MESSAGE);
  });
  if (result.status !== 200) {
    const body = await FileSystem.readAsStringAsync(uri).catch(() => '');
    await FileSystem.deleteAsync(uri, { idempotent: true });
    throw errorFromBody(body, result.status);
  }
  const info = await FileSystem.getInfoAsync(uri);
  return { uri, name, size: info.exists ? (info.size ?? 0) : 0 };
}

/** Opens the share sheet so the backup can be saved to Files or Drive, or sent anywhere. */
export async function shareShopBackup(file: BackupFile) {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  await Sharing.shareAsync(file.uri, { mimeType: BACKUP_MIME_TYPE, UTI: 'public.zip-archive', dialogTitle: `Save ${file.name}` });
}

/** Lets the person choose a backup .zip; null when they cancel. */
export async function pickBackupFile(): Promise<BackupFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'], copyToCacheDirectory: true, multiple: false });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  if (!/\.zip$/i.test(asset.name)) throw new Error('Choose the .zip file made by "Download full backup".');
  return { uri: asset.uri, name: asset.name, size: asset.size ?? 0 };
}

/** Uploads a backup; the server checks it completely and keeps it for an hour for the restore. */
export async function uploadShopBackup(session: AppSession, file: BackupFile): Promise<BackupPreview> {
  if (isDeviceOnly(session)) throw new Error(GUEST_BACKUP_MESSAGE);
  // Renews the session if needed and proves the server can be reached before a large upload.
  await fetchBusinesses(session).catch((error: unknown) => {
    if (error instanceof ApiError) throw error;
    throw new Error(OFFLINE_MESSAGE);
  });
  const result = await FileSystem.uploadAsync(`${getApiServerUrl()}/backup/imports`, file.uri, {
    httpMethod: 'POST',
    uploadType: FileSystem.FileSystemUploadType.MULTIPART,
    fieldName: 'file',
    mimeType: BACKUP_MIME_TYPE,
    headers: { ...authHeaders(session), Accept: 'application/json' },
  }).catch(() => {
    throw new Error(OFFLINE_MESSAGE);
  });
  if (result.status !== 200) throw errorFromBody(result.body, result.status);
  return (JSON.parse(result.body) as { data: BackupPreview }).data;
}

/** Restores an uploaded backup as a new shop and opens it on this phone. */
export async function restoreAsNewShop(session: AppSession, importId: string, name: string, slug: string): Promise<AppSession> {
  const result = await backupRequest<BackupRestoreResult>(`/imports/${encodeURIComponent(importId)}/restore`, { method: 'POST', body: JSON.stringify({ target: 'new', name: name.trim(), slug }) }, session)
    .catch(async (error: unknown) => { const { id, name: made } = await ownShopFor(slug, error, () => fetchBusinesses(session)); return { businessId: id, name: made }; });
  const latest = appSession.current?.user.id === session.user.id ? appSession.current : session;
  const next: AppSession = { ...latest, businessId: result.businessId, businessName: result.name };
  await persistSession(next);
  appSession.current = next;
  return next;
}

/** Restores an uploaded backup into the current shop (it must still be empty), then downloads it to the phone. */
export async function restoreIntoCurrentShop(session: AppSession, importId: string): Promise<void> {
  await backupRequest<BackupRestoreResult>(`/imports/${encodeURIComponent(importId)}/restore`, { method: 'POST', body: JSON.stringify({ target: 'existing', businessId: session.businessId }) }, session);
  await refreshOfflineSnapshot(session);
}

/** "2.4 MB" */
export const fileSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
