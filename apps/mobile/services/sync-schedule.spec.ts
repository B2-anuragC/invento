import { describe, expect, it } from 'vitest';
import { serverIsUp, SYNC_INTERVAL_MS, syncDue } from './sync-schedule';

const now = Date.parse('2026-12-20T12:00:00Z');
const synced = (msAgo: number) => new Date(now - msAgo).toISOString();

describe('syncDue', () => {
  it('waits until 30 minutes have passed since the last sync', () => {
    expect(syncDue({ lastSync: synced(SYNC_INTERVAL_MS - 1000), lastAttempt: 0 }, now)).toBe(false);
    expect(syncDue({ lastSync: synced(SYNC_INTERVAL_MS), lastAttempt: 0 }, now)).toBe(true);
  });

  it('counts a recent attempt even when the last successful sync is older', () => {
    expect(syncDue({ lastSync: synced(2 * SYNC_INTERVAL_MS), lastAttempt: now - 60_000 }, now)).toBe(false);
  });

  it('does not sync early for waiting changes or a failed try', () => {
    expect(syncDue({ lastSync: synced(1000), lastAttempt: now }, now)).toBe(false);
    expect(syncDue({ lastSync: synced(2 * SYNC_INTERVAL_MS), lastAttempt: now - 1000 }, now)).toBe(false);
  });

  it('syncs when the device never downloaded the business', () => {
    expect(syncDue({ lastSync: null, lastAttempt: now }, now)).toBe(true);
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
