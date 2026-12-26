// Files waiting to go to Google Drive. Each file is first copied into the
// app's own storage (a shared photo can vanish once the sharing app is done),
// listed in a small saved queue, and uploaded when Drive is connected and the
// phone is online. A failed upload stays queued; the copy is deleted only
// after Drive has the file.
import { galleryFileName, galleryMimeType, isGalleryFileType, isRetryableDriveStatus, DRIVE_MAX_FILE_BYTES, type DriveFile } from './google-drive-core';

export type QueuedUpload = {
  id: string;
  name: string;
  mimeType: string;
  /** The app's own copy of the file. */
  localUri: string;
  size?: number;
  addedAt: string;
  attempts: number;
  lastError?: string;
  /** Drive refused it for good (e.g. not allowed); kept so the person can see why and remove it. */
  failed?: boolean;
};

export type IncomingFile = { uri: string; name?: string | null; mimeType?: string | null; size?: number | null };

/** An error from Drive with its HTTP status (0 when there was no answer). */
export class DriveRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'DriveRequestError';
  }
}

export type UploadQueueDeps = {
  load: () => Promise<QueuedUpload[]>;
  save: (items: QueuedUpload[]) => Promise<void>;
  /** Copies the file into app storage and returns the copy. */
  keepFile: (file: IncomingFile & { name: string; mimeType: string }, id: string) => Promise<{ uri: string; size?: number }>;
  deleteFile: (uri: string) => Promise<void>;
  upload: (item: QueuedUpload) => Promise<DriveFile>;
  /** Whether uploading can be tried now: Drive connected and the phone online. */
  canUpload: () => Promise<boolean>;
  now: () => Date;
  newId: () => string;
};

export type AddResult = { added: QueuedUpload[]; skipped: { name: string; reason: string }[] };
export type DrainResult = { uploaded: DriveFile[]; waiting: number; stopped?: string };

export function createUploadQueue(deps: UploadQueueDeps) {
  let items: QueuedUpload[] | null = null;
  let draining: Promise<DrainResult> | null = null;
  const listeners = new Set<(items: QueuedUpload[]) => void>();

  const read = async () => (items ??= (await deps.load().catch(() => [])).filter(validItem));
  const write = async (next: QueuedUpload[]) => {
    items = next;
    await deps.save(next);
    for (const listener of listeners) listener(next);
  };

  // An empty file (0 bytes) is not a photo or document: saving it to Drive
  // leaves a tile that never opens.
  const EMPTY_FILE = 'The file is empty (0 bytes). Pick it again from where it was saved.';

  async function add(files: IncomingFile[]): Promise<AddResult> {
    const added: QueuedUpload[] = [];
    const skipped: AddResult['skipped'] = [];
    for (const file of files) {
      const mimeType = galleryMimeType(file.mimeType, file.name);
      const name = galleryFileName(file.name, mimeType || 'application/octet-stream', deps.now());
      if (!isGalleryFileType(mimeType)) { skipped.push({ name, reason: 'Only photos, PDF, Excel and CSV files can be saved.' }); continue; }
      if (file.size === 0) { skipped.push({ name, reason: EMPTY_FILE }); continue; }
      if (file.size && file.size > DRIVE_MAX_FILE_BYTES) { skipped.push({ name, reason: 'Files up to 20 MB can be saved.' }); continue; }
      const id = deps.newId();
      try {
        const copy = await deps.keepFile({ ...file, name, mimeType }, id);
        const size = copy.size ?? file.size ?? undefined;
        if (size === 0) { await deps.deleteFile(copy.uri).catch(() => undefined); skipped.push({ name, reason: EMPTY_FILE }); continue; }
        if (size && size > DRIVE_MAX_FILE_BYTES) { await deps.deleteFile(copy.uri).catch(() => undefined); skipped.push({ name, reason: 'Files up to 20 MB can be saved.' }); continue; }
        added.push({ id, name, mimeType, localUri: copy.uri, ...(size ? { size } : {}), addedAt: deps.now().toISOString(), attempts: 0 });
      } catch {
        skipped.push({ name, reason: 'The file could not be read.' });
      }
    }
    if (added.length) await write([...(await read()), ...added]);
    return { added, skipped };
  }

  async function remove(id: string): Promise<void> {
    const current = await read();
    const item = current.find((entry) => entry.id === id);
    if (!item) return;
    await write(current.filter((entry) => entry.id !== id));
    await deps.deleteFile(item.localUri).catch(() => undefined);
  }

  /** Tries a failed file again on the next drain. */
  async function retry(id: string): Promise<void> {
    const current = await read();
    await write(current.map((entry) => entry.id === id ? { ...entry, failed: false, lastError: undefined } : entry));
  }

  async function runDrain(): Promise<DrainResult> {
    const uploaded: DriveFile[] = [];
    if (!(await deps.canUpload().catch(() => false))) return { uploaded, waiting: (await read()).filter((item) => !item.failed).length, stopped: 'offline' };
    for (const item of [...(await read())]) {
      if (item.failed) continue;
      // Removed while an earlier file was uploading.
      if (!(await read()).some((entry) => entry.id === item.id)) continue;
      try {
        const file = await deps.upload(item);
        uploaded.push(file);
        await write((await read()).filter((entry) => entry.id !== item.id));
        await deps.deleteFile(item.localUri).catch(() => undefined);
      } catch (cause) {
        const status = cause instanceof DriveRequestError ? cause.status : 0;
        const message = cause instanceof Error ? cause.message : 'Upload failed.';
        const retryable = isRetryableDriveStatus(status);
        await write((await read()).map((entry) => entry.id === item.id ? { ...entry, attempts: entry.attempts + 1, lastError: message, failed: !retryable } : entry));
        // No network or Drive busy: the rest would fail the same way.
        if (retryable) return { uploaded, waiting: (await read()).filter((entry) => !entry.failed).length, stopped: message };
      }
    }
    return { uploaded, waiting: (await read()).filter((entry) => !entry.failed).length };
  }

  /** Uploads waiting files one by one; a second call while running shares the first. */
  function drain(): Promise<DrainResult> {
    draining ??= runDrain().finally(() => { draining = null; });
    return draining;
  }

  return {
    list: async () => [...(await read())],
    add,
    remove,
    retry,
    drain,
    subscribe(listener: (items: QueuedUpload[]) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type UploadQueue = ReturnType<typeof createUploadQueue>;

function validItem(value: unknown): value is QueuedUpload {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<QueuedUpload>;
  return typeof item.id === 'string' && typeof item.name === 'string' && typeof item.mimeType === 'string' && typeof item.localUri === 'string' && typeof item.addedAt === 'string' && typeof item.attempts === 'number';
}
