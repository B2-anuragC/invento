import { describe, expect, it } from 'vitest';
import { serverIsUp, SYNC_INTERVAL_MS, syncDue } from './sync-schedule';

const now = Date.parse('2026-12-20T12:00:00Z');
const synced = (msAgo: number) => new Date(now - msAgo).toISOString();

describe('syncDue', () => {
  it('waits until 30 minutes have passed since the last sync', () => {
    expect(syncDue({ online: true, pending: 0, lastSync: synced(SYNC_INTERVAL_MS - 1000), lastAttempt: 0 }, now)).toBe(false);
    expect(syncDue({ online: true, pending: 0, lastSync: synced(SYNC_INTERVAL_MS), lastAttempt: 0 }, now)).toBe(true);
  });

  it('counts a recent attempt even when the last successful sync is older', () => {
    expect(syncDue({ online: true, pending: 0, lastSync: synced(2 * SYNC_INTERVAL_MS), lastAttempt: now - 60_000 }, now)).toBe(false);
  });

  it('syncs now when changes are waiting, the last try failed, or the device never synced', () => {
    expect(syncDue({ online: true, pending: 2, lastSync: synced(1000), lastAttempt: now }, now)).toBe(true);
    expect(syncDue({ online: false, pending: 0, lastSync: synced(1000), lastAttempt: now }, now)).toBe(true);
    expect(syncDue({ online: true, pending: 0, lastSync: null, lastAttempt: now }, now)).toBe(true);
  });
});

describe('serverIsUp', () => {
  it('is up only when /health answers ok with its database connected', () => {
    expect(serverIsUp(true, { success: true, data: { status: 'ok', database: 'connected' } })).toBe(true);
    expect(serverIsUp(true, { success: true, data: { status: 'degraded', database: 'disconnected' } })).toBe(false);
    expect(serverIsUp(false, { data: { status: 'ok' } })).toBe(false);
    expect(serverIsUp(true, null)).toBe(false);
    expect(serverIsUp(true, '<html>Bad gateway</html>')).toBe(false);
  });
});
