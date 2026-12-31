import { SHOP_ID_TAKEN_MESSAGE } from '@invento/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({
  documentDirectory: 'file:///app/',
  FileSystemUploadType: { MULTIPART: 1 },
  deleteAsync: vi.fn(async () => undefined),
  makeDirectoryAsync: vi.fn(async () => undefined),
  downloadAsync: vi.fn(),
  uploadAsync: vi.fn(),
  readAsStringAsync: vi.fn(async () => ''),
  getInfoAsync: vi.fn(async () => ({ exists: true, size: 2048 })),
}));
vi.mock('expo-file-system/legacy', () => fs);
vi.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
const { ApiError } = vi.hoisted(() => ({ ApiError: class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } } }));
const api = vi.hoisted(() => ({
  appSession: { current: null as unknown },
  fetchBusinesses: vi.fn(),
  backupRequest: vi.fn(),
  persistSession: vi.fn(async () => undefined),
  getApiServerUrl: () => 'https://api.test/api',
  GUEST_BACKUP_MESSAGE: 'guest message',
}));
vi.mock('./api', () => ({ ...api, ApiError }));
const offline = vi.hoisted(() => ({ syncOffline: vi.fn(async () => undefined), offlineCommands: vi.fn(async () => [] as unknown[]), refreshOfflineSnapshot: vi.fn(async () => undefined) }));
vi.mock('./offline-catalog', () => offline);
vi.mock('./runtime-mode', () => ({ isDeviceOnly: (session: { mode?: string } | null) => session?.mode === 'guest' }));

import { downloadShopBackup, restoreAsNewShop, restoreIntoCurrentShop, uploadShopBackup } from './shop-backup';

const user = { id: 'u1', name: 'Owner', email: 'o@example.com' };
const session = { accessToken: 'old', refreshToken: 'r', businessId: 'shop-1', businessName: 'Asha', user };
const owner = [{ role: 'OWNER', business: { id: 'shop-1', name: 'Asha', slug: 'asha' } }];

describe('shop backup on the phone', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.appSession.current = session;
    offline.offlineCommands.mockResolvedValue([]);
    api.fetchBusinesses.mockResolvedValue(owner);
  });

  it('syncs first and refuses while changes are still waiting on the phone', async () => {
    offline.offlineCommands.mockResolvedValue([{}, {}]);
    await expect(downloadShopBackup(session)).rejects.toThrow('2 changes on this phone have not reached the server');
    expect(offline.syncOffline).toHaveBeenCalledWith(session, true);
    expect(fs.downloadAsync).not.toHaveBeenCalled();
  });

  it('is for the owner only, and never for a shop kept only on the phone', async () => {
    api.fetchBusinesses.mockResolvedValue([{ ...owner[0], role: 'ADMIN' }]);
    await expect(downloadShopBackup(session)).rejects.toThrow('Only the shop owner');
    await expect(downloadShopBackup({ ...session, mode: 'guest' } as never)).rejects.toThrow('guest message');
  });

  it('downloads with the latest token into the app files', async () => {
    api.fetchBusinesses.mockImplementation(async () => {
      api.appSession.current = { ...session, accessToken: 'renewed' };
      return owner;
    });
    fs.downloadAsync.mockResolvedValue({ status: 200 });
    const file = await downloadShopBackup(session);
    expect(file).toMatchObject({ name: expect.stringMatching(/^invento-asha-\d{4}-\d{2}-\d{2}\.zip$/), size: 2048 });
    expect(fs.downloadAsync).toHaveBeenCalledWith('https://api.test/api/backup/export', file.uri, { headers: { Authorization: 'Bearer renewed', 'X-Business-Id': 'shop-1' } });
  });

  it('shows the server message when a download is refused, and keeps no partial file', async () => {
    fs.downloadAsync.mockResolvedValue({ status: 403 });
    fs.readAsStringAsync.mockResolvedValue(JSON.stringify({ success: false, error: { message: 'Business access is unavailable.' } }));
    await expect(downloadShopBackup(session)).rejects.toThrow('Business access is unavailable.');
    expect(fs.deleteAsync).toHaveBeenLastCalledWith(expect.stringContaining('exports/invento-asha'), { idempotent: true });
  });

  it('says a connection is needed when the server cannot be reached', async () => {
    api.fetchBusinesses.mockRejectedValue(new TypeError('Network request failed'));
    await expect(downloadShopBackup(session)).rejects.toThrow('needs a connection');
  });

  it('uploads a backup as a form and returns what it holds', async () => {
    fs.uploadAsync.mockResolvedValue({ status: 200, body: JSON.stringify({ success: true, data: { importId: 'imp-1' } }) });
    expect(await uploadShopBackup(session, { uri: 'file:///cache/b.zip', name: 'b.zip', size: 10 })).toEqual({ importId: 'imp-1' });
    expect(fs.uploadAsync).toHaveBeenCalledWith('https://api.test/api/backup/imports', 'file:///cache/b.zip', expect.objectContaining({ uploadType: 1, fieldName: 'file', httpMethod: 'POST' }));
    fs.uploadAsync.mockResolvedValue({ status: 400, body: JSON.stringify({ error: { message: 'This is not an Invento backup file.' } }) });
    await expect(uploadShopBackup(session, { uri: 'x', name: 'b.zip', size: 1 })).rejects.toThrow('not an Invento backup');
  });

  it('opens a shop restored as new on this phone', async () => {
    api.backupRequest.mockResolvedValue({ businessId: 'shop-2', name: 'Asha Copy', slug: 'asha-copy' });
    const next = await restoreAsNewShop(session, 'imp/1', ' Asha Copy ', 'asha-copy');
    expect(api.backupRequest).toHaveBeenCalledWith('/imports/imp%2F1/restore', { method: 'POST', body: JSON.stringify({ target: 'new', name: 'Asha Copy', slug: 'asha-copy' }) }, session);
    expect(next).toMatchObject({ businessId: 'shop-2', businessName: 'Asha Copy', accessToken: 'old' });
    expect(api.persistSession).toHaveBeenCalledWith(next);
    expect(api.appSession.current).toBe(next);
  });

  it('opens the shop an earlier try restored when only its answer was lost', async () => {
    api.backupRequest.mockRejectedValue(new ApiError(SHOP_ID_TAKEN_MESSAGE, 409));
    api.fetchBusinesses.mockResolvedValue([{ role: 'OWNER', business: { id: 'shop-2', name: 'Asha Copy', slug: 'asha-copy' } }]);
    await expect(restoreAsNewShop(session, 'imp-1', 'Asha Copy', 'asha-copy')).resolves.toMatchObject({ businessId: 'shop-2', businessName: 'Asha Copy' });
    await expect(restoreAsNewShop(session, 'imp-1', 'Other', 'other')).rejects.toThrow(SHOP_ID_TAKEN_MESSAGE);
  });

  it('downloads the shop again after restoring into it', async () => {
    api.backupRequest.mockResolvedValue({ businessId: 'shop-1' });
    await restoreIntoCurrentShop(session, 'imp-1');
    expect(JSON.parse(api.backupRequest.mock.calls[0][1].body)).toEqual({ target: 'existing', businessId: 'shop-1' });
    expect(offline.refreshOfflineSnapshot).toHaveBeenCalledWith(session);
  });
});
