// The parts of reading a bill with Gemini on the phone that need no device APIs:
// the request, the answer and the error wording. The photo itself is read in
// gemini-scan.ts.
import {
  billRequestText, buildFoundBills, chosenBillNote, buildScanProposal, CATALOGUE_LIMIT, finderRequestText, GEMINI_FINDER_INSTRUCTIONS, GEMINI_FINDER_SCHEMA, GEMINI_READER_INSTRUCTIONS, GEMINI_RESPONSE_SCHEMA,
  geminiToBillFinding, geminiToBillReading, parseGeminiFinding, parseGeminiReading,
  type FoundBill, type MatchAlias, type MatchProduct, type SaleBillScan, type ScanBox,
} from '@invento/shared';
import { KeyRefused, type DayUsage } from './scan-keys-core';

export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

export type ScanProduct = { id: string; name: string; sku: string; unit: string; sellingPrice: string; status: string; sellingOptions?: Array<{ id: string; name?: string; unit: string }> };

/** Active products in name order, as the server offers them. */
export function matchProducts(products: ScanProduct[]): { products: MatchProduct[]; prices: Map<string, string> } {
  const active = products.filter((product) => product.status === 'ACTIVE').sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    products: active.map((product) => ({ id: product.id, name: product.name, sku: product.sku, unit: product.unit, sellingOptions: (product.sellingOptions ?? []).map((option) => ({ id: option.id, unit: option.unit, ...(option.name ? { name: option.name } : {}) })) })),
    prices: new Map(active.map((product) => [product.id, product.sellingPrice])),
  };
}

export function geminiRequest(model: string, image: { base64: string; mimeType: string; width: number; height: number }, catalogue: MatchProduct[], prices: Map<string, string>, aliasNames: Map<string, string[]> = new Map(), region?: ScanBox) {
  return {
    url: `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`,
    body: {
      systemInstruction: { parts: [{ text: GEMINI_READER_INSTRUCTIONS }] },
      contents: [{
        role: 'user',
        parts: [
          { inlineData: { mimeType: image.mimeType, data: image.base64 } },
          { text: billRequestText(image, catalogue.map((product) => ({ name: product.name, unit: product.unit, price: prices.get(product.id) ?? '0.00', aliases: aliasNames.get(product.id) }))) + (region ? chosenBillNote(region) : '') },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: GEMINI_RESPONSE_SCHEMA, temperature: 0, maxOutputTokens: 16000 },
    },
  };
}

/** The request that only finds the separate bills on a page; no catalogue is sent and no items are read. */
export function geminiFinderRequest(model: string, image: { base64: string; mimeType: string; width: number; height: number }) {
  return {
    url: `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`,
    body: {
      systemInstruction: { parts: [{ text: GEMINI_FINDER_INSTRUCTIONS }] },
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: image.mimeType, data: image.base64 } }, { text: finderRequestText(image) }] }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: GEMINI_FINDER_SCHEMA, temperature: 0, maxOutputTokens: 2000 },
    },
  };
}

type GeminiAnswer = { candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>; promptFeedback?: { blockReason?: string } };

/** The text of Gemini's answer. Throws with a message for the person when it stopped early or was blocked. */
function answerText(answer: unknown, tooLong: string): string {
  const response = answer as GeminiAnswer;
  const candidate = response?.candidates?.[0];
  if (candidate?.finishReason === 'MAX_TOKENS') throw new Error(tooLong);
  if (response?.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== 'STOP')) throw new Error('This photo could not be read as a bill.');
  return candidate?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
}

/** Turns Gemini's answer to the finder into the bills to choose from. */
export function billsFromGemini(answer: unknown, image: { width: number; height: number }, newId: () => string): FoundBill[] {
  const text = answerText(answer, 'This page has too many bills to tell apart. Photograph one bill.');
  let finding;
  try { finding = parseGeminiFinding(JSON.parse(text)); }
  catch { throw new Error('Could not read the bill. Try a clearer photo.'); }
  return buildFoundBills({ finding: geminiToBillFinding(finding, image), seen: image, newId });
}

/** The tokens Gemini says one answer used. */
export function geminiUsage(answer: unknown): Pick<DayUsage, 'tokensIn' | 'tokensOut'> {
  const used = (answer as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } } | null)?.usageMetadata;
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return { tokensIn: count(used?.promptTokenCount), tokensOut: count(used?.candidatesTokenCount) + count(used?.thoughtsTokenCount) };
}

/** The next 08:00 UTC: midnight in California, when Gemini's daily allowance starts again. */
function nextGeminiDay(now: number): number {
  const reset = new Date(now);
  reset.setUTCHours(8, 0, 0, 0);
  return reset.getTime() > now ? reset.getTime() : reset.getTime() + 86_400_000;
}

/**
 * The refusal behind an HTTP error from Gemini, when it is about the key: its
 * allowance is used up (429) or the key is not accepted. Null for anything
 * else (a wrong model name, Gemini being busy), which the next key would not fix.
 */
export function geminiRefusal(status: number, body: unknown, model: string, now: number): KeyRefused | null {
  const detail = JSON.stringify(body ?? '');
  const message = geminiErrorMessage(status, body, model);
  if (status === 429) {
    // The quota that ran out is named in the error details: per day or per minute.
    const retryAt = /PerDay/i.test(detail) ? nextGeminiDay(now) : /PerMinute/i.test(detail) ? now + 60_000 : null;
    return new KeyRefused(message, 'limit', retryAt);
  }
  if (status === 401 || status === 403 || (status === 400 && /API_KEY_INVALID|API key not valid/i.test(detail))) return new KeyRefused(message, 'rejected');
  return null;
}

/** What to tell the person when Gemini answers with an HTTP error. */
export function geminiErrorMessage(status: number, body: unknown, model: string): string {
  const detail = JSON.stringify(body ?? '');
  if (status === 400 && /API_KEY_INVALID|API key not valid/i.test(detail)) return 'Gemini did not accept your API key. Check it in Profile → Bill scan.';
  if (status === 401 || status === 403) return 'Gemini did not accept your API key. Check it in Profile → Bill scan.';
  if (status === 404) return `Gemini has no model called “${model}”. Check the model name in Profile → Bill scan.`;
  if (status === 429) return 'Your free Gemini limit has been reached for now. Try again later.';
  if (status >= 500) return 'Gemini is busy right now. Try again in a minute.';
  return 'Gemini could not read this bill. Try again.';
}

/**
 * Checks a key and model with the smallest request Gemini offers: reading the
 * model's description (no photo, no tokens used). Resolves when both work;
 * throws with a message for the person when they don't.
 */
export async function checkGeminiKey(apiKey: string, model: string, fetchImpl: typeof fetch = fetch, timeoutMs = 15_000): Promise<void> {
  const key = apiKey.trim();
  const name = model.trim();
  if (!key) throw new Error('Enter your Gemini API key first.');
  if (!name) throw new Error('Choose a Gemini model first.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`${GEMINI_ENDPOINT}/${encodeURIComponent(name)}`, { method: 'GET', headers: { 'x-goog-api-key': key }, signal: controller.signal });
  } catch {
    throw new Error(controller.signal.aborted ? 'Gemini did not answer in time. Check your internet connection and try again.' : 'Could not reach Gemini. Check your internet connection and try again.');
  } finally {
    clearTimeout(timeout);
  }
  if (response.ok) return;
  const body: unknown = await response.json().catch(() => null);
  if (response.status === 400 && !/API_KEY_INVALID|API key not valid/i.test(JSON.stringify(body ?? ''))) throw new Error(`Gemini has no model called “${name}”. Choose another model.`);
  const message = geminiErrorMessage(response.status, body, name);
  throw new Error(message === 'Gemini could not read this bill. Try again.' ? 'Gemini did not accept this key and model. Check both and try again.' : message);
}

/** Turns Gemini's answer into the lines to review. Throws with a message for the person when it can't. */
export function proposalFromGemini(answer: unknown, input: { products: MatchProduct[]; catalogue: MatchProduct[]; image: SaleBillScan['image']; newId: () => string; aliases?: readonly MatchAlias[] }): SaleBillScan {
  const text = answerText(answer, 'This bill is too long to read in one photo. Photograph it in parts.');
  let reading;
  try { reading = parseGeminiReading(JSON.parse(text)); }
  catch { throw new Error('Could not read the bill. Try a clearer photo.'); }
  const seen = { width: input.image.width, height: input.image.height };
  return buildScanProposal({ reading: geminiToBillReading(reading, seen), products: input.products, catalogue: input.catalogue, image: input.image, seen, newId: input.newId, aliases: input.aliases });
}

export { CATALOGUE_LIMIT };
