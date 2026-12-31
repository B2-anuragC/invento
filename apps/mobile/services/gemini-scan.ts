// Reads a bill photo on the phone with Google Gemini, using one of the keys
// from the phone's Bill scan settings. Nothing goes through Invento's server,
// so this also works for guest shops; the photo goes to Google.
import { Image as NativeImage } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { randomUUID } from 'expo-crypto';
import { aliasNamesByProduct, type BillsOnPhoto, type ProductAliasRecord, type SaleBillScan, type ScanBox } from '@invento/shared';
import { billsFromGemini, checkGeminiKey, CATALOGUE_LIMIT, geminiErrorMessage, geminiFinderRequest, geminiRefusal, geminiRequest, geminiUsage, matchProducts, proposalFromGemini, type ScanProduct } from './gemini-scan-core';
import type { KeyRun, ScanKey } from './scan-keys-core';

export const SCAN_TIMEOUT_MS = 120_000;

/** One tiny request that tells whether this key and model work, before a real bill is scanned. */
export const testGeminiKey = (key: Pick<ScanKey, 'apiKey' | 'model'>) => checkGeminiKey(key.apiKey, key.model);

const imageSize = (uri: string) => new Promise<{ width: number; height: number }>((resolve, reject) => {
  NativeImage.getSize(uri, (width, height) => resolve({ width, height }), reject);
});

export type Photo = { base64: string; width: number; height: number };

/** The saved bill photo, as it is sent to a reader. */
export async function openPhoto(photoUri: string): Promise<Photo> {
  if (!photoUri.startsWith('file:')) throw new Error('Take the photo again to scan it on this phone.');
  // Photos are saved on the phone as JPEGs at most 1600 px wide, which the readers take as they are.
  const [size, base64] = await Promise.all([
    imageSize(photoUri).catch(() => { throw new Error('Could not open this bill photo. Take the photo again.'); }),
    FileSystem.readAsStringAsync(photoUri, { encoding: FileSystem.EncodingType.Base64 }),
  ]);
  return { base64, ...size };
}

async function askGemini(request: { url: string; body: unknown }, key: ScanKey): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(request.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key.apiKey },
      body: JSON.stringify(request.body),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Gemini took too long to read the bill. Try again.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) throw geminiRefusal(response.status, answer, key.model, Date.now()) ?? new Error(geminiErrorMessage(response.status, answer, key.model));
  return answer;
}

/** Finds the separate bills on the photo, before any of them is read. */
export async function findBillsWithGemini(photoUri: string, key: ScanKey): Promise<KeyRun<BillsOnPhoto>> {
  const photo = await openPhoto(photoUri);
  const answer = await askGemini(geminiFinderRequest(key.model, { ...photo, mimeType: 'image/jpeg' }), key);
  return { result: { image: { url: photoUri, width: photo.width, height: photo.height }, bills: billsFromGemini(answer, photo, randomUUID) }, used: { requests: 1, ...geminiUsage(answer) } };
}

/**
 * Reads the bill on the photo. With `region`, Gemini is told to read only the
 * bill inside it; the whole photo is still sent, because a cropped strip made
 * it place its line boxes wrongly.
 */
export async function readBillWithGemini(photoUri: string, shopProducts: ScanProduct[], key: ScanKey, aliases: ProductAliasRecord[] = [], region?: ScanBox): Promise<KeyRun<SaleBillScan>> {
  const photo = await openPhoto(photoUri);
  const { products, prices } = matchProducts(shopProducts);
  const catalogue = products.slice(0, CATALOGUE_LIMIT);
  const answer = await askGemini(geminiRequest(key.model, { ...photo, mimeType: 'image/jpeg' }, catalogue, prices, aliasNamesByProduct(aliases), region), key);
  return { result: proposalFromGemini(answer, { products, catalogue, image: { url: photoUri, width: photo.width, height: photo.height }, newId: randomUUID, aliases }), used: { scans: 1, requests: 1, ...geminiUsage(answer) } };
}
