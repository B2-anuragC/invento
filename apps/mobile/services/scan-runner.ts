// Reads a bill on the phone with the person's API keys, in their order: when a
// key's limit is reached or the key is not accepted, the next one takes over.
// Each key's use is added to its figures. The rules are in scan-keys-core.ts.
import type { BillsOnPhoto, ProductAliasRecord, SaleBillScan, ScanBox } from '@invento/shared';
import { loadBillScanSettings } from './bill-scan-settings';
import { findBillsWithClaude, readBillWithClaude, testClaudeKey } from './claude-scan';
import { findBillsWithGemini, readBillWithGemini, testGeminiKey } from './gemini-scan';
import type { ScanProduct } from './gemini-scan-core';
import { runWithKeys, type KeyRun, type KeyRunOutcome, type ScanKey } from './scan-keys-core';
import { blockScanKey, loadScanUsage, recordScanUsage } from './scan-usage';

async function run<T>(preferId: string | null | undefined, ask: (key: ScanKey) => Promise<KeyRun<T>>): Promise<KeyRunOutcome<T>> {
  const [settings, book] = await Promise.all([loadBillScanSettings(), loadScanUsage()]);
  return runWithKeys({
    keys: settings.keys,
    blocks: book.blocks,
    now: Date.now,
    preferId,
    run: ask,
    onRefused: async (key, block) => { await blockScanKey(key.id, block); },
    onUsed: async (key, used) => { await recordScanUsage(key.id, used); },
  });
}

/** Finds the separate bills on the photo, before any of them is read. */
export const findBillsWithKeys = (photoUri: string): Promise<KeyRunOutcome<BillsOnPhoto>> =>
  run(null, (key) => (key.provider === 'claude' ? findBillsWithClaude(photoUri, key) : findBillsWithGemini(photoUri, key)));

/** Reads the bill; `preferId` is the key that found the bills, so one scan normally stays on one key. */
export const scanBillWithKeys = (photoUri: string, products: ScanProduct[], aliases: ProductAliasRecord[], region: ScanBox | undefined, preferId?: string | null): Promise<KeyRunOutcome<SaleBillScan>> =>
  run(preferId, (key) => (key.provider === 'claude' ? readBillWithClaude(photoUri, products, key, aliases, region) : readBillWithGemini(photoUri, products, key, aliases, region)));

/** Tells whether a key and its model work, without scanning a bill. */
export const testScanKey = (key: Pick<ScanKey, 'provider' | 'apiKey' | 'model'>) => (key.provider === 'claude' ? testClaudeKey(key) : testGeminiKey(key));
