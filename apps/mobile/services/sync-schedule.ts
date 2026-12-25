// When the phone talks to the server: only to sync, once every SYNC_INTERVAL_MS
// (or when someone taps Sync now). Everything else, saving bills included, works
// on the phone's own copy; saved changes wait in its queue for the next sync.

/** How often the app syncs with the server. */
export const SYNC_INTERVAL_MS = 30 * 60 * 1000;
/** How long the server check waits before calling the server unreachable. */
export const SERVER_CHECK_TIMEOUT_MS = 5000;

export type SyncDueInput = { lastSync: string | null; lastAttempt: number };

/**
 * Whether the scheduled sync should run now: when the device has never
 * downloaded the business, or SYNC_INTERVAL_MS has passed since the last sync
 * or the last attempt (a failed attempt waits for the next slot too).
 */
export function syncDue(input: SyncDueInput, now = Date.now()): boolean {
  if (!input.lastSync) return true;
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
