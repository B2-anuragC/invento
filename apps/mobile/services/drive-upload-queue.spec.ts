import { beforeEach, describe, expect, it } from 'vitest';
import { createUploadQueue, DriveRequestError, type QueuedUpload, type UploadQueueDeps } from './drive-upload-queue';
import type { DriveFile } from './google-drive-core';

describe('Drive upload queue', () => {
  let saved: QueuedUpload[];
  let files: Set<string>;
  let connected: boolean;
  let failWith: DriveRequestError | null;
  let uploads: string[];
  let ids: number;

  const deps = (): UploadQueueDeps => ({
    load: async () => structuredClone(saved),
    save: async (items) => { saved = structuredClone(items); },
    keepFile: async (file, id) => { const uri = `file:///app/drive-uploads/${id}`; files.add(uri); return { uri, size: file.size ?? 1000 }; },
    deleteFile: async (uri) => { files.delete(uri); },
    upload: async (item) => {
      if (failWith) throw failWith;
      uploads.push(item.name);
      return { id: `drive-${item.id}`, name: item.name, mimeType: item.mimeType, createdTime: '2026-12-21T10:00:00Z' } satisfies DriveFile;
    },
    canUpload: async () => connected,
    now: () => new Date(2026, 11, 21, 10, 0, 0),
    newId: () => `u${++ids}`,
  });

  beforeEach(() => {
    saved = []; files = new Set(); connected = true; failWith = null; uploads = []; ids = 0;
  });

  it('keeps a copy of each photo or PDF and skips other files', async () => {
    const queue = createUploadQueue(deps());
    const result = await queue.add([
      { uri: 'content://shared/1', name: 'Bill.jpg', mimeType: 'image/jpeg' },
      { uri: 'content://shared/2', name: 'Invoice.pdf', mimeType: 'application/pdf' },
      { uri: 'content://shared/3', name: 'Clip.mp4', mimeType: 'video/mp4' },
      { uri: 'content://shared/4', name: 'Huge.jpg', mimeType: 'image/jpeg', size: 25 * 1024 * 1024 },
    ]);
    expect(result.added.map((item) => item.name)).toEqual(['Bill.jpg', 'Invoice.pdf']);
    expect(result.skipped.map((skip) => skip.name)).toEqual(['Clip.mp4', 'Huge.jpg']);
    expect(saved).toHaveLength(2);
    expect(files.size).toBe(2);
  });

  it('skips an empty file, whether the picker or the copy says 0 bytes', async () => {
    const queue = createUploadQueue({ ...deps(), keepFile: async (file, id) => { const uri = `file:///app/drive-uploads/${id}`; files.add(uri); return { uri, size: file.name === 'Blank.pdf' ? 0 : 1000 }; } });
    const result = await queue.add([
      { uri: 'content://shared/1', name: 'Empty.pdf', mimeType: 'application/pdf', size: 0 },
      { uri: 'content://shared/2', name: 'Blank.pdf', mimeType: 'application/pdf' },
      { uri: 'content://shared/3', name: 'Bill.pdf', mimeType: 'application/pdf' },
    ]);
    expect(result.added.map((item) => item.name)).toEqual(['Bill.pdf']);
    expect(result.skipped.map((skip) => skip.name)).toEqual(['Empty.pdf', 'Blank.pdf']);
    expect(result.skipped[0].reason).toMatch(/empty/);
    expect(files.size).toBe(1);
  });

  it('uploads waiting files and deletes the copy only after Drive has it', async () => {
    const queue = createUploadQueue(deps());
    await queue.add([{ uri: 'a', name: 'One.jpg', mimeType: 'image/jpeg' }, { uri: 'b', name: 'Two.pdf', mimeType: 'application/pdf' }]);
    const result = await queue.drain();
    expect(uploads).toEqual(['One.jpg', 'Two.pdf']);
    expect(result).toEqual({ uploaded: [expect.objectContaining({ name: 'One.jpg' }), expect.objectContaining({ name: 'Two.pdf' })], waiting: 0 });
    expect(saved).toEqual([]);
    expect(files.size).toBe(0);
  });

  it('waits while Drive is not connected, and the files survive a restart', async () => {
    connected = false;
    await createUploadQueue(deps()).add([{ uri: 'a', name: 'Shared.jpg', mimeType: 'image/jpeg' }]);
    expect(await createUploadQueue(deps()).drain()).toMatchObject({ uploaded: [], waiting: 1, stopped: 'offline' });

    connected = true;
    const afterRestart = createUploadQueue(deps());
    expect((await afterRestart.list()).map((item) => item.name)).toEqual(['Shared.jpg']);
    await afterRestart.drain();
    expect(uploads).toEqual(['Shared.jpg']);
    expect(saved).toEqual([]);
  });

  it('keeps files for later when the network drops, and stops trying the rest', async () => {
    const queue = createUploadQueue(deps());
    await queue.add([{ uri: 'a', name: 'One.jpg', mimeType: 'image/jpeg' }, { uri: 'b', name: 'Two.jpg', mimeType: 'image/jpeg' }]);
    failWith = new DriveRequestError('No internet', 0);
    const result = await queue.drain();
    expect(result).toMatchObject({ uploaded: [], waiting: 2, stopped: 'No internet' });
    expect(saved.map((item) => [item.name, item.attempts, item.failed])).toEqual([['One.jpg', 1, false], ['Two.jpg', 0, undefined]]);
    expect(files.size).toBe(2);

    failWith = null;
    await queue.drain();
    expect(uploads).toEqual(['One.jpg', 'Two.jpg']);
  });

  it('marks a file Drive refuses for good as failed, moves on, and can retry or remove it', async () => {
    const queue = createUploadQueue(deps());
    await queue.add([{ uri: 'a', name: 'Refused.jpg', mimeType: 'image/jpeg' }]);
    failWith = new DriveRequestError('Google Drive refused: Storage full', 403);
    await queue.drain();
    expect(saved[0]).toMatchObject({ failed: true, lastError: 'Google Drive refused: Storage full' });

    await queue.add([{ uri: 'b', name: 'Fine.jpg', mimeType: 'image/jpeg' }]);
    failWith = null;
    expect((await queue.drain()).waiting).toBe(0);
    expect(uploads).toEqual(['Fine.jpg']);

    await queue.retry(saved[0].id);
    await queue.drain();
    expect(uploads).toEqual(['Fine.jpg', 'Refused.jpg']);

    await queue.add([{ uri: 'c', name: 'Unwanted.jpg', mimeType: 'image/jpeg' }]);
    await queue.remove(saved[0].id);
    expect(saved).toEqual([]);
    expect(files.size).toBe(0);
  });

  it('runs one upload pass at a time and tells listeners about changes', async () => {
    const queue = createUploadQueue(deps());
    const seen: number[] = [];
    queue.subscribe((items) => seen.push(items.length));
    await queue.add([{ uri: 'a', name: 'One.jpg', mimeType: 'image/jpeg' }]);
    const [first, second] = await Promise.all([queue.drain(), queue.drain()]);
    expect(first).toBe(second);
    expect(uploads).toEqual(['One.jpg']);
    expect(seen).toEqual([1, 0]);
  });
});
