import { openDatabaseAsync } from 'expo-sqlite';

let database: ReturnType<typeof openDatabaseAsync> | undefined;
async function db() {
  if (!database) database = openDatabaseAsync('invento-offline-v1.db').then(async (connection) => {
    await connection.execAsync('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS business_state (scope TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS offline_rows (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) WITHOUT ROWID;');
    return connection;
  }).catch((error) => { database = undefined; throw error; });
  return database;
}
export async function readOfflineState(scope: string): Promise<string | null> {
  return (await (await db()).getFirstAsync<{ value: string }>('SELECT value FROM business_state WHERE scope = ?', scope))?.value ?? null;
}
// The snapshot, local records and outbox commit in one atomic SQLite statement.
export async function writeOfflineState(scope: string, value: string) {
  await (await db()).runAsync('INSERT INTO business_state (scope, value) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET value = excluded.value', scope, value);
}
export async function deleteOfflineState(scope: string) {
  await (await db()).runAsync('DELETE FROM business_state WHERE scope = ?', scope);
}

/**
 * A business downloaded to the phone is kept as one row per record (each sale,
 * product, customer…) plus a few small rows, so saving a bill writes only the
 * rows that changed instead of the whole business. Keys share a prefix per
 * business; see offline-catalog.ts for the layout.
 */
export type OfflineRow = { key: string; value: string };
/** Every row whose key starts with `prefix`. */
export async function readOfflineRows(prefix: string): Promise<OfflineRow[]> {
  return (await db()).getAllAsync<OfflineRow>('SELECT key, value FROM offline_rows WHERE key >= ? AND key < ? ORDER BY key', prefix, `${prefix}\uffff`);
}
/**
 * Writes rows in one transaction: all of it is saved or none of it. A null
 * value deletes the row. `clearPrefix` first deletes every row under that
 * prefix; `clearLegacy` deletes an old single-value copy (business_state) in
 * the same transaction, so a converted business is never kept twice.
 */
export async function writeOfflineRows(rows: { key: string; value: string | null }[], options: { clearPrefix?: string; clearLegacy?: string } = {}) {
  const connection = await db();
  await connection.withExclusiveTransactionAsync(async (txn) => {
    if (options.clearPrefix) await txn.runAsync('DELETE FROM offline_rows WHERE key >= ? AND key < ?', options.clearPrefix, `${options.clearPrefix}\uffff`);
    if (options.clearLegacy) await txn.runAsync('DELETE FROM business_state WHERE scope = ?', options.clearLegacy);
    if (!rows.length) return;
    const upsert = await txn.prepareAsync('INSERT INTO offline_rows (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const remove = await txn.prepareAsync('DELETE FROM offline_rows WHERE key = ?');
    try {
      for (const row of rows) {
        if (row.value === null) await remove.executeAsync(row.key);
        else await upsert.executeAsync(row.key, row.value);
      }
    } finally {
      await upsert.finalizeAsync();
      await remove.finalizeAsync();
    }
  });
}
