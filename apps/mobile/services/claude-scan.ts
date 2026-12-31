// Reads a bill photo on the phone with Claude, using one of the keys from the
// phone's Bill scan settings. Nothing goes through Invento's server; the photo
// goes to Anthropic.
import { randomUUID } from 'expo-crypto';
import { aliasNamesByProduct, type BillsOnPhoto, type ProductAliasRecord, type SaleBillScan, type ScanBox } from '@invento/shared';
import { billsFromClaude, checkClaudeKey, claudeErrorMessage, claudeFinderRequest, claudeRefusal, claudeRequest, claudeUsage, plainClaudeRequest, proposalFromClaude, type ClaudeRequest } from './claude-scan-core';
import { CATALOGUE_LIMIT, matchProducts, type ScanProduct } from './gemini-scan-core';
import { openPhoto, SCAN_TIMEOUT_MS } from './gemini-scan';
import type { KeyRun, ScanKey } from './scan-keys-core';

/** Tells whether this key and model work, without sending a photo or using tokens. */
export const testClaudeKey = (key: Pick<ScanKey, 'apiKey' | 'model'>) => checkClaudeKey(key.apiKey, key.model);

async function send(request: ClaudeRequest): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS);
  try {
    return await fetch(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(request.body), signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Claude took too long to read the bill. Try again.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function askClaude(request: ClaudeRequest, key: ScanKey): Promise<unknown> {
  let response = await send(request);
  // A key or model that does not take the optional extras answers 400: ask once more without them.
  if (response.status === 400) response = await send(plainClaudeRequest(request));
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const retryAfter = Number(response.headers.get('retry-after'));
    throw claudeRefusal(response.status, answer, key.model, Number.isFinite(retryAfter) ? retryAfter : null, Date.now()) ?? new Error(claudeErrorMessage(response.status, answer, key.model));
  }
  return answer;
}

/** Finds the separate bills on the photo, before any of them is read. */
export async function findBillsWithClaude(photoUri: string, key: ScanKey): Promise<KeyRun<BillsOnPhoto>> {
  const photo = await openPhoto(photoUri);
  const answer = await askClaude(claudeFinderRequest(key, { ...photo, mimeType: 'image/jpeg' }), key);
  return { result: { image: { url: photoUri, width: photo.width, height: photo.height }, bills: billsFromClaude(answer, photo, randomUUID) }, used: { requests: 1, ...claudeUsage(answer) } };
}

/** Reads the bill on the photo. With `region`, Claude is told to read only the bill inside it. */
export async function readBillWithClaude(photoUri: string, shopProducts: ScanProduct[], key: ScanKey, aliases: ProductAliasRecord[] = [], region?: ScanBox): Promise<KeyRun<SaleBillScan>> {
  const photo = await openPhoto(photoUri);
  const { products, prices } = matchProducts(shopProducts);
  const catalogue = products.slice(0, CATALOGUE_LIMIT);
  const answer = await askClaude(claudeRequest(key, { ...photo, mimeType: 'image/jpeg' }, catalogue, prices, aliasNamesByProduct(aliases), region), key);
  return { result: proposalFromClaude(answer, { products, catalogue, image: { url: photoUri, width: photo.width, height: photo.height }, newId: randomUUID, aliases }), used: { scans: 1, requests: 1, ...claudeUsage(answer) } };
}
