import { describe, expect, it } from 'vitest';
import { serverIsUp, serverAnswers, SERVER_WAKE_WAITS_MS, SYNC_INTERVAL_MS, syncDue } from './sync-schedule';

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

describe('serverAnswers', () => {
  const answers = (results: boolean[]) => { let calls = 0; return { check: async () => results[calls++] ?? false, calls: () => calls }; };
  const noSleep = async () => undefined;

  it('does not wait when the server answers at once', async () => {
    const server = answers([true]);
    const waited: number[] = [];
    expect(await serverAnswers(server.check, { sleep: async (ms) => { waited.push(ms); } })).toBe(true);
    expect(waited).toEqual([]);
  });

  it('keeps checking a server that is waking up', async () => {
    const server = answers([false, false, true]);
    const waited: number[] = [];
    let notices = 0;
    expect(await serverAnswers(server.check, { sleep: async (ms) => { waited.push(ms); }, onWaiting: () => { notices += 1; } })).toBe(true);
    expect(waited).toEqual(SERVER_WAKE_WAITS_MS.slice(0, 2));
    expect(notices).toBe(2);
  });

  it('gives up after the last wait', async () => {
    const server = answers([]);
    expect(await serverAnswers(server.check, { sleep: noSleep })).toBe(false);
    expect(server.calls()).toBe(SERVER_WAKE_WAITS_MS.length + 1);
  });

  it('stops at once when the phone has no internet', async () => {
    const server = answers([]);
    expect(await serverAnswers(server.check, { sleep: noSleep, keepTrying: () => false })).toBe(false);
    expect(server.calls()).toBe(1);
  });
});
