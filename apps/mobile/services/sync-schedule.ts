// When the phone talks to the server. Bills and other changes are saved on the
// device first and sent right away; besides that, the app checks the server and
// refreshes its copy only every SYNC_INTERVAL_MS, so a running app is not
// calling the server every few seconds.

/** How often an open app syncs in the background. */
export const SYNC_INTERVAL_MS = 30 * 60 * 1000;
/** How long the server check waits before calling the server unreachable. */
export const SERVER_CHECK_TIMEOUT_MS = 5000;

export type SyncDueInput = { online: boolean; pending: number; lastSync: string | null; lastAttempt: number };

/**
 * Whether opening the app or getting the network back should sync now:
 * when changes are waiting, the last attempt failed, the device has never
 * synced, or the last sync is SYNC_INTERVAL_MS old.
 */
export function syncDue(input: SyncDueInput, now = Date.now()): boolean {
  if (input.pending > 0 || !input.online || !input.lastSync) return true;
  const synced = Date.parse(input.lastSync);
  const last = Math.max(input.lastAttempt, Number.isNaN(synced) ? 0 : synced);
  return now - last >= SYNC_INTERVAL_MS;
}

/** Reads GET /health: the server is up only when it answers and its database is connected. */
export function serverIsUp(httpOk: boolean, body: unknown): boolean {
  if (!httpOk || !body || typeof body !== 'object') return false;
  const data = (body as { data?: unknown }).data ?? body;
  return typeof data === 'object' && data !== null && (data as { status?: unknown }).status === 'ok';
}
