// What each API key has been used for on this phone, and which keys are
// skipped for now. Not secret, so it lives in ordinary app storage. The rules
// are in scan-keys-core.ts.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { addUsage, emptyBook, withBlock, withoutMissingKeys, type DayUsage, type KeyBlock, type ScanKey, type UsageBook } from './scan-keys-core';

const STORE = 'invento.billScan.usage';

let cached: UsageBook | null = null;
// Changes are applied one after another, so two scans finishing together both count.
let queue: Promise<unknown> = Promise.resolve();

export async function loadScanUsage(): Promise<UsageBook> {
  if (cached) return cached;
  try {
    const book = JSON.parse((await AsyncStorage.getItem(STORE)) ?? 'null') as Partial<UsageBook> | null;
    cached = { usage: book?.usage && typeof book.usage === 'object' ? book.usage : {}, blocks: book?.blocks && typeof book.blocks === 'object' ? book.blocks : {} };
  } catch {
    cached = emptyBook();
  }
  return cached;
}

function change(update: (book: UsageBook) => UsageBook): Promise<UsageBook> {
  const done = queue.then(async () => {
    const next = update(await loadScanUsage());
    cached = next;
    // The figures are a convenience: a failed write must never fail a scan.
    await AsyncStorage.setItem(STORE, JSON.stringify(next)).catch(() => undefined);
    return next;
  });
  queue = done.catch(() => undefined);
  return done;
}

export const recordScanUsage = (keyId: string, used: Partial<DayUsage>, now = Date.now()) => change((book) => addUsage(book, keyId, used, now));
export const blockScanKey = (keyId: string, block: KeyBlock) => change((book) => withBlock(book, keyId, block));
/** The key is tried again on the next scan (it was edited, tested, or the person asked). */
export const unblockScanKey = (keyId: string) => change((book) => withBlock(book, keyId, null));
/** Drops the figures of deleted keys. */
export const forgetMissingScanKeys = (keys: readonly ScanKey[]) => change((book) => withoutMissingKeys(book, keys));
