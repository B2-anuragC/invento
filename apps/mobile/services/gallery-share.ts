// Getting a Gallery file onto the phone to preview or send: a copy is
// downloaded from Drive into the app's cache (reused while it is there), then
// shown, sent to a WhatsApp chat, or handed to Android's Share menu.
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { InventoNative, type WhatsappPackage } from '@/modules/invento-native';
import { driveContentUrl, driveImageHeaders } from './google-drive';
import { DriveRequestError } from './drive-upload-queue';

export type WhatsappApp = { package: WhatsappPackage; label: string };

const safeName = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'file';

/** A copy of the Drive file on the phone, downloaded once and reused. */
export async function downloadDriveFile(file: { id: string; name: string }): Promise<string> {
  if (!FileSystem.cacheDirectory) throw new Error('App file storage is unavailable.');
  const dir = `${FileSystem.cacheDirectory}invento-share/${encodeURIComponent(file.id)}/`;
  const target = `${dir}${safeName(file.name)}`;
  const existing = await FileSystem.getInfoAsync(target);
  if (existing.exists && (existing.size ?? 0) > 0) return target;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => undefined);
  let result: FileSystem.FileSystemDownloadResult;
  try {
    result = await FileSystem.downloadAsync(driveContentUrl(file.id), target, { headers: await driveImageHeaders() });
  } catch (cause) {
    if (cause instanceof DriveRequestError) throw cause;
    throw new Error('Could not download the file. Check the internet connection.');
  }
  if (result.status !== 200) {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);
    throw new Error(result.status === 404 ? 'That file is no longer in Google Drive.' : `Google Drive answered with error ${result.status}.`);
  }
  const saved = await FileSystem.getInfoAsync(target);
  if (!saved.exists || saved.size === 0) {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);
    throw new Error('This file is empty (0 bytes) in Google Drive. Delete it and add the file again.');
  }
  return target;
}

export const readBase64 = (uri: string) => FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });

/** WhatsApp and WhatsApp Business, whichever are installed. */
export function installedWhatsapp(): WhatsappApp[] {
  const packages = InventoNative?.whatsappApps() ?? [];
  return packages.map((item) => ({ package: item, label: item === 'com.whatsapp.w4b' ? 'WhatsApp Business' : 'WhatsApp' }));
}

/** Opens the chat with `number` in WhatsApp, with the file attached and ready to send. */
export async function sendOnWhatsapp(localUri: string, mimeType: string, number: string, app: WhatsappPackage, caption?: string): Promise<void> {
  if (!InventoNative) throw new Error('Sending on WhatsApp needs the latest Invento app build.');
  await InventoNative.sendToWhatsApp(localUri, mimeType, number, app, caption?.trim() || null);
}

/** Android's Share menu, for any other app or when WhatsApp can't open the chat. */
export async function shareElsewhere(localUri: string, mimeType: string, name: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this phone.');
  await Sharing.shareAsync(localUri, { mimeType, dialogTitle: name });
}

/** Whether this app build can hand a file to another app ("Open with"). */
export const openWithAvailable = () => typeof InventoNative?.openWith === 'function';

/** Android's "Open with" list for the file, so it opens in another app on the phone. */
export async function openInAnotherApp(localUri: string, mimeType: string, name: string): Promise<void> {
  if (!InventoNative?.openWith) throw new Error('Opening in another app needs the latest Invento app build.');
  await InventoNative.openWith(localUri, mimeType, `Open ${name} with`);
}

export const pdfPreviewAvailable = () => !!InventoNative;
export const pdfPageCount = (uri: string) => InventoNative!.pdfPageCount(uri);
export const renderPdfPage = (uri: string, page: number, width: number) => InventoNative!.renderPdfPage(uri, page, width);
