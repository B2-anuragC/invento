import { describe, expect, it, vi } from 'vitest';
import { GEMINI_RESPONSE_SCHEMA } from '@invento/shared';
import { billsFromGemini, checkGeminiKey, geminiErrorMessage, geminiFinderRequest, geminiRefusal, geminiRequest, geminiUsage, matchProducts, proposalFromGemini } from './gemini-scan-core';

const store = new Map<string, string>();
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { store.set(key, value); },
  deleteItemAsync: async (key: string) => { store.delete(key); },
}));

const products = [
  { id: 'sugar', name: 'Sugar', sku: 'SUG-1', unit: 'KG', sellingPrice: '44.00', status: 'ACTIVE', sellingOptions: [] },
  { id: 'rice', name: 'Chawal', sku: 'RICE-1', unit: 'KG', sellingPrice: '60.00', status: 'ACTIVE', sellingOptions: [{ id: 'rice-500', name: 'Half kg', unit: 'GRAM' }] },
  { id: 'old', name: 'Old soap', sku: 'SOAP', unit: 'PIECE', sellingPrice: '10.00', status: 'INACTIVE' },
];

const answer = (reading: unknown, finishReason = 'STOP') => ({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(reading) }] } }] });
const reading = {
  isSaleBill: true,
  lines: [{ text: 'chawal 5kg @60 = 300', name: 'Chawal', quantity: 5, unit: 'KG', rate: 60, amount: 300, box_2d: [100, 50, 200, 950], readConfidence: 0.99, catalogIndex: 0, catalogConfidence: 0.95 }],
  written: { date: '2026-12-20', customerName: 'Ravi', total: 300 },
};

describe('on-phone Gemini scan', () => {
  it('offers only active products, in name order, with their prices', () => {
    const { products: active, prices } = matchProducts(products);
    expect(active.map((product) => product.id)).toEqual(['rice', 'sugar']);
    expect(active[0].sellingOptions).toEqual([{ id: 'rice-500', name: 'Half kg', unit: 'GRAM' }]);
    expect(prices.get('sugar')).toBe('44.00');
  });

  it('asks Gemini for JSON in the shared schema, with the photo and the numbered catalogue', () => {
    const { products: active, prices } = matchProducts(products);
    const request = geminiRequest('gemini-3.5-flash-lite', { base64: 'AAAA', mimeType: 'image/jpeg', width: 800, height: 1200 }, active, prices);
    expect(request.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
    expect(request.body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: GEMINI_RESPONSE_SCHEMA });
    expect(request.body.contents[0].parts[0]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } });
    expect(request.body.contents[0].parts[1].text).toContain('0 · Chawal · KG · ₹60.00');
    expect(request.body.contents[0].parts[1].text).toContain('800 × 1200 pixels');
  });

  it('turns the answer into matched lines on the phone’s photo', () => {
    const { products: active } = matchProducts(products);
    const scan = proposalFromGemini(answer(reading), { products: active, catalogue: active, image: { url: 'file:///bill.jpg', width: 800, height: 1200 }, newId: () => 'line-1' });
    expect(scan.image.url).toBe('file:///bill.jpg');
    expect(scan.lines[0]).toMatchObject({ id: 'line-1', quantity: '5', rate: '60', match: { productId: 'rice' } });
    expect(scan.lines[0].box).toEqual({ x: 0.05, y: 0.1, width: 0.9, height: 0.1 });
    expect(scan.written).toEqual({ date: '2026-12-20', customerName: 'Ravi', total: '300' });
  });

  it('finds the bills on a page first, without sending the catalogue', () => {
    const request = geminiFinderRequest('gemini-3.5-flash-lite', { base64: 'AAAA', mimeType: 'image/jpeg', width: 800, height: 1200 });
    expect(JSON.stringify(request.body)).not.toContain('catalogue');
    expect(request.body.contents[0].parts[1].text).toContain('800 × 1200 pixels');
    const found = { bills: [
      { box_2d: [520, 50, 900, 950], customerName: 'Ramesh', date: '2026-12-30', total: 12400, items: 8 },
      { box_2d: [40, 50, 480, 950], customerName: null, date: null, total: null, items: 2 },
    ] };
    let n = 0;
    const bills = billsFromGemini(answer(found), { width: 800, height: 1200 }, () => `bill-${++n}`);
    expect(bills.map((bill) => bill.box)).toEqual([{ x: 0.05, y: 0.04, width: 0.9, height: 0.44 }, { x: 0.05, y: 0.52, width: 0.9, height: 0.38 }]);
    expect(bills[1]).toMatchObject({ customerName: 'Ramesh', total: '12400', items: 8 });
    expect(() => billsFromGemini(answer({ bills: 'none' }), { width: 8, height: 8 }, () => 'x')).toThrow(/clearer photo/);
    expect(() => billsFromGemini(answer(found, 'MAX_TOKENS'), { width: 8, height: 8 }, () => 'x')).toThrow(/too many bills/);
  });

  it('sends the whole photo and names the chosen bill in the request', () => {
    const { products: active, prices } = matchProducts(products);
    const photo = { base64: 'AAAA', mimeType: 'image/jpeg', width: 800, height: 1200 };
    const text = (request: ReturnType<typeof geminiRequest>) => (request.body.contents[0].parts[1] as { text: string }).text;
    const chosen = geminiRequest('gemini-3.5-flash-lite', photo, active, prices, new Map(), { x: 0.05, y: 0.5, width: 0.9, height: 0.4 });
    expect(text(chosen)).toContain('Read ONLY the bill inside this rectangle');
    expect(text(chosen)).toContain('[500, 50, 900, 950]');
    expect(text(geminiRequest('gemini-3.5-flash-lite', photo, active, prices))).not.toContain('rectangle');
  });

  it('explains answers it cannot use', () => {
    const input = { products: [], catalogue: [], image: { url: 'file:///bill.jpg', width: 10, height: 10 }, newId: () => 'x' };
    expect(() => proposalFromGemini(answer(reading, 'MAX_TOKENS'), input)).toThrow(/too long/);
    expect(() => proposalFromGemini(answer(reading, 'SAFETY'), input)).toThrow(/could not be read/);
    expect(() => proposalFromGemini({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'not json' }] } }] }, input)).toThrow(/clearer photo/);
    expect(() => proposalFromGemini(answer({ ...reading, isSaleBill: false, lines: [] }), input)).toThrow(/does not look like a sale bill/);
  });

  it('words Gemini’s HTTP errors for the shopkeeper', () => {
    expect(geminiErrorMessage(400, { error: { details: [{ reason: 'API_KEY_INVALID' }] } }, 'm')).toMatch(/API key/);
    expect(geminiErrorMessage(403, null, 'm')).toMatch(/API key/);
    expect(geminiErrorMessage(404, null, 'gemini-9')).toMatch(/gemini-9/);
    expect(geminiErrorMessage(429, null, 'm')).toMatch(/free Gemini limit/);
    expect(geminiErrorMessage(503, null, 'm')).toMatch(/busy/);
  });
});

describe('Gemini refusals and usage', () => {
  it('tells a used-up or refused key apart from other errors', () => {
    const now = Date.UTC(2026, 11, 31, 5, 0, 0);
    const perDay = geminiRefusal(429, { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }, 'm', now);
    expect(perDay).toMatchObject({ kind: 'limit', retryAt: Date.UTC(2026, 11, 31, 8, 0, 0) });
    expect(geminiRefusal(429, { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }] }] } }, 'm', now)).toMatchObject({ kind: 'limit', retryAt: now + 60_000 });
    expect(geminiRefusal(429, null, 'm', now)).toMatchObject({ kind: 'limit', retryAt: null });
    expect(geminiRefusal(403, null, 'm', now)).toMatchObject({ kind: 'rejected' });
    expect(geminiRefusal(400, { error: { details: [{ reason: 'API_KEY_INVALID' }] } }, 'm', now)).toMatchObject({ kind: 'rejected' });
    expect(geminiRefusal(404, null, 'm', now)).toBeNull();
    expect(geminiRefusal(503, null, 'm', now)).toBeNull();
  });
  it('reads the tokens an answer used', () => {
    expect(geminiUsage({ usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300, thoughtsTokenCount: 50 } })).toEqual({ tokensIn: 1200, tokensOut: 350 });
    expect(geminiUsage({})).toEqual({ tokensIn: 0, tokensOut: 0 });
  });
});

describe('checkGeminiKey', () => {
  const reply = (status: number, body: unknown = {}) => vi.fn(async (..._args: unknown[]) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response);
  it('makes one GET for the model with the key in a header', async () => {
    const fetchImpl = reply(200);
    await expect(checkGeminiKey(' key-1 ', 'gemini-3.5-flash-lite', fetchImpl as unknown as typeof fetch)).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite');
    expect(init.method).toBe('GET');
    expect(init.headers).toEqual({ 'x-goog-api-key': 'key-1' });
  });
  it('explains a bad key, an unknown model and a missing connection', async () => {
    await expect(checkGeminiKey('k', 'm', reply(400, { error: { message: 'API key not valid' } }) as unknown as typeof fetch)).rejects.toThrow('did not accept your API key');
    await expect(checkGeminiKey('k', 'gemni-typo', reply(404) as unknown as typeof fetch)).rejects.toThrow('no model called “gemni-typo”');
    await expect(checkGeminiKey('k', 'm', reply(429) as unknown as typeof fetch)).rejects.toThrow('limit');
    await expect(checkGeminiKey('k', 'm', vi.fn(async () => { throw new TypeError('Network request failed'); }) as unknown as typeof fetch)).rejects.toThrow('Could not reach Gemini');
    await expect(checkGeminiKey('', 'm', reply(200) as unknown as typeof fetch)).rejects.toThrow('Enter your Gemini API key');
  });
});
