// The parts of reading a bill with Gemini on the phone that need no device APIs:
// the request, the answer and the error wording. The photo itself is read in
// gemini-scan.ts.
import {
  billRequestText, buildScanProposal, CATALOGUE_LIMIT, GEMINI_READER_INSTRUCTIONS, GEMINI_RESPONSE_SCHEMA, geminiToBillReading, parseGeminiReading,
  type MatchAlias, type MatchProduct, type SaleBillScan,
} from '@invento/shared';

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

export function geminiRequest(model: string, image: { base64: string; mimeType: string; width: number; height: number }, catalogue: MatchProduct[], prices: Map<string, string>, aliasNames: Map<string, string[]> = new Map()) {
  return {
    url: `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`,
    body: {
      systemInstruction: { parts: [{ text: GEMINI_READER_INSTRUCTIONS }] },
      contents: [{
        role: 'user',
        parts: [
          { inlineData: { mimeType: image.mimeType, data: image.base64 } },
          { text: billRequestText(image, catalogue.map((product) => ({ name: product.name, unit: product.unit, price: prices.get(product.id) ?? '0.00', aliases: aliasNames.get(product.id) }))) },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: GEMINI_RESPONSE_SCHEMA, temperature: 0, maxOutputTokens: 16000 },
    },
  };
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

/** Turns Gemini's answer into the lines to review. Throws with a message for the person when it can't. */
export function proposalFromGemini(answer: unknown, input: { products: MatchProduct[]; catalogue: MatchProduct[]; image: SaleBillScan['image']; newId: () => string; aliases?: readonly MatchAlias[] }): SaleBillScan {
  const response = answer as { candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>; promptFeedback?: { blockReason?: string } };
  const candidate = response?.candidates?.[0];
  if (candidate?.finishReason === 'MAX_TOKENS') throw new Error('This bill is too long to read in one photo. Photograph it in parts.');
  if (response?.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== 'STOP')) throw new Error('This photo could not be read as a bill.');
  const text = candidate?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
  let reading;
  try { reading = parseGeminiReading(JSON.parse(text)); }
  catch { throw new Error('Could not read the bill. Try a clearer photo.'); }
  const seen = { width: input.image.width, height: input.image.height };
  return buildScanProposal({ reading: geminiToBillReading(reading, seen), products: input.products, catalogue: input.catalogue, image: input.image, seen, newId: input.newId, aliases: input.aliases });
}

export { CATALOGUE_LIMIT };
