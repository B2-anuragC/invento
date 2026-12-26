// An in-memory stand-in for offline-storage.ts in unit tests: the single-value
// store (business_state) in `disk` and the row store (offline_rows) in `rows`.
// `fault.storage` / `fault.write` make every write fail, like a full phone.
export function memoryStorage(disk: Map<string, string>, fault: { storage?: boolean; write?: boolean } = {}, rows: Map<string, string> = new Map()) {
  const failing = () => fault.storage || fault.write;
  return {
    readOfflineState: async (key: string) => disk.get(key) ?? null,
    writeOfflineState: async (key: string, value: string) => { if (failing()) throw new Error('Storage full'); disk.set(key, value); },
    deleteOfflineState: async (key: string) => { disk.delete(key); },
    readOfflineRows: async (prefix: string) => [...rows].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => ({ key, value })),
    writeOfflineRows: async (changes: { key: string; value: string | null }[], options: { clearPrefix?: string; clearLegacy?: string } = {}) => {
      if (failing()) throw new Error('Storage full');
      // All or nothing, as the SQLite transaction.
      if (options.clearPrefix) for (const key of [...rows.keys()]) if (key.startsWith(options.clearPrefix)) rows.delete(key);
      if (options.clearLegacy) disk.delete(options.clearLegacy);
      for (const change of changes) { if (change.value === null) rows.delete(change.key); else rows.set(change.key, change.value); }
    },
  };
}
