// Reads a bill photo on the phone with Google Gemini, using the key from the
// phone's Bill scan settings. Nothing goes through Invento's server, so this
// also works for guest shops; the photo goes to Google.
import { Image as NativeImage } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { randomUUID } from 'expo-crypto';
import { aliasNamesByProduct, type ProductAliasRecord, type SaleBillScan } from '@invento/shared';
import type { BillScanSettings } from './bill-scan-settings';
import { checkGeminiKey, CATALOGUE_LIMIT, geminiErrorMessage, geminiRequest, matchProducts, proposalFromGemini, type ScanProduct } from './gemini-scan-core';

const TIMEOUT_MS = 120_000;

/** One tiny request that tells whether this key and model work, before a real bill is scanned. */
export const testGeminiKey = (settings: Pick<BillScanSettings, 'geminiApiKey' | 'geminiModel'>) => checkGeminiKey(settings.geminiApiKey, settings.geminiModel);

const imageSize = (uri: string) => new Promise<{ width: number; height: number }>((resolve, reject) => {
  NativeImage.getSize(uri, (width, height) => resolve({ width, height }), reject);
});

export async function scanBillOnDevice(photoUri: string, shopProducts: ScanProduct[], settings: BillScanSettings, aliases: ProductAliasRecord[] = []): Promise<SaleBillScan> {
  if (!photoUri.startsWith('file:')) throw new Error('Take the photo again to scan it on this phone.');
  // Photos are saved on the phone as JPEGs at most 1600 px wide, which Gemini reads as they are.
  const [size, base64] = await Promise.all([
    imageSize(photoUri).catch(() => { throw new Error('Could not open this bill photo. Take the photo again.'); }),
    FileSystem.readAsStringAsync(photoUri, { encoding: FileSystem.EncodingType.Base64 }),
  ]);
  const { products, prices } = matchProducts(shopProducts);
  const catalogue = products.slice(0, CATALOGUE_LIMIT);
  const model = settings.geminiModel;
  const request = geminiRequest(model, { base64, mimeType: 'image/jpeg', ...size }, catalogue, prices, aliasNamesByProduct(aliases));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(request.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.geminiApiKey },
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
  if (!response.ok) throw new Error(geminiErrorMessage(response.status, answer, model));
  return proposalFromGemini(answer, { products, catalogue, image: { url: photoUri, ...size }, newId: randomUUID, aliases });
}
