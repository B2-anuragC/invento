import { backupFileName, type BackupPreview, type BackupRestoreRequest, type BackupRestoreResult } from "@invento/shared";
import { api, apiDownload, apiUpload, ownShopFor, type PanelAccess } from "./api.ts";

type PanelAccessShop = PanelAccess["shops"][number];

/** Uploads above this are refused before sending; the server has its own (configurable) limit. */
export const BACKUP_MAX_BYTES = 500 * 1024 * 1024;

/** A wrong pick (a photo, a spreadsheet) is caught here; the server checks the contents. */
export function backupFileProblem(file: { name: string; size: number }): string | null {
  if (!/\.zip$/i.test(file.name)) return "Choose the .zip file made by \"Download full backup\".";
  if (file.size === 0) return "This file is empty.";
  if (file.size > BACKUP_MAX_BYTES) return "This file is larger than 500 MB.";
  return null;
}

/** Downloads the whole shop as one .zip. Owners only; the server refuses anyone else. */
export function downloadBackup(shop: { id: string; slug?: string }) {
  return apiDownload("/backup/export", { headers: { "X-Business-Id": shop.id } }, backupFileName(shop.slug ?? "shop"));
}

/** Sends a backup to the server, which checks it completely and keeps it for an hour. */
export function uploadBackup(file: Blob, name = "backup.zip") {
  const form = new FormData();
  form.append("file", file, name);
  return apiUpload<BackupPreview>("/backup/imports", form);
}

export function restoreBackup(importId: string, request: BackupRestoreRequest) {
  return api<BackupRestoreResult>(`/backup/imports/${encodeURIComponent(importId)}/restore`, { method: "POST", body: JSON.stringify(request) });
}

/** After a restore as a new shop, the panel's shop list must include it. */
export async function restoreAsNewShop(importId: string, name: string, slug: string): Promise<{ shop: PanelAccessShop; access: PanelAccess }> {
  let result: BackupRestoreResult;
  try {
    result = await restoreBackup(importId, { target: "new", name: name.trim(), slug });
  } catch (error) {
    return ownShopFor(slug, error);
  }
  const access = await api<PanelAccess>("/auth/panel-access");
  return { shop: { id: result.businessId, name: result.name, slug: result.slug }, access };
}

/** "1 Dec 2026, 3:30 pm" in India, for when a backup was made. */
export function backupDate(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Saves a downloaded file in the browser. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
