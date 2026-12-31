import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addUsage, allUsageTotals, blockFor, emptyBook, indiaDay, KeyRefused, keyStatus, maskedKey, moveKey, NO_KEY_LEFT, runWithKeys, scanKeyError, shortCount, statusText, tidyKey, usableKeys, usageLine, usageTotals, withBlock, withoutMissingKeys,
  type KeyBlock, type ScanKey,
} from './scan-keys-core';
import { billsFromClaude, checkClaudeKey, claudeErrorMessage, claudeFinderRequest, claudeRefusal, claudeRequest, claudeUsage, plainClaudeRequest, proposalFromClaude } from './claude-scan-core';

const store = new Map<string, string>();
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { store.set(key, value); },
  deleteItemAsync: async (key: string) => { store.delete(key); },
}));

const key = (id: string, more: Partial<ScanKey> = {}): ScanKey => ({ id, provider: 'gemini', name: id, apiKey: `secret-${id}`, model: 'gemini-3.5-flash-lite', enabled: true, ...more });
const NOW = Date.UTC(2026, 11, 31, 4, 30, 0); // 31 Dec 2026, 10:00 am in India

describe('API key list', () => {
  it('checks a key before it is saved', () => {
    expect(scanKeyError(key('a', { apiKey: ' ' }))).toMatch(/Enter the Gemini API key/);
    expect(scanKeyError(key('a', { provider: 'claude', apiKey: '' }))).toMatch(/Claude API key/);
    expect(scanKeyError(key('a', { apiKey: 'has space' }))).toMatch(/spaces/);
    expect(scanKeyError(key('a', { model: 'bad model' }))).toMatch(/model name/);
    expect(scanKeyError(key('b', { apiKey: 'secret-a' }), [key('a')])).toMatch(/already saved/);
    expect(scanKeyError(key('b', { apiKey: 'secret-a', provider: 'claude' }), [key('a')])).toBe('');
    expect(scanKeyError(key('a'), [key('a')])).toBe('');
  });
  it('fills in a blank name and model, and hides the key', () => {
    expect(tidyKey(key('a', { name: ' ', model: '', provider: 'claude', apiKey: ' k ' }))).toMatchObject({ name: 'Claude key', model: 'claude-opus-5-6', apiKey: 'k' });
    expect(maskedKey('AIzaSy-abcdef4f2a')).toBe('••••••••4f2a');
    expect(maskedKey('abc')).toBe('••••••••');
  });
  it('moves a key up or down, and stays put at the ends', () => {
    const keys = [key('a'), key('b'), key('c')];
    expect(moveKey(keys, 'c', -1).map((entry) => entry.id)).toEqual(['a', 'c', 'b']);
    expect(moveKey(keys, 'a', 1).map((entry) => entry.id)).toEqual(['b', 'a', 'c']);
    expect(moveKey(keys, 'a', -1).map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
    expect(moveKey(keys, 'c', 1).map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('which key a scan uses', () => {
  const keys = [key('a'), key('b', { enabled: false }), key('c'), key('d')];
  const blocks: Record<string, KeyBlock> = {
    a: { reason: 'limit', until: NOW + 60_000, message: 'limit' },
    d: { reason: 'rejected', until: null, message: 'bad key' },
  };
  it('skips inactive, used-up and refused keys, in the person’s order', () => {
    expect(usableKeys(keys, blocks, NOW).map((entry) => entry.id)).toEqual(['c']);
    expect(usableKeys(keys, blocks, NOW + 60_001).map((entry) => entry.id)).toEqual(['a', 'c']);
    expect(usableKeys(keys, {}, NOW).map((entry) => entry.id)).toEqual(['a', 'c', 'd']);
  });
  it('says what each key is doing', () => {
    expect(keys.map((entry) => keyStatus(entry, keys, blocks, NOW))).toEqual(['limit', 'inactive', 'inUse', 'rejected']);
    expect(keys.map((entry) => keyStatus(entry, keys, {}, NOW))).toEqual(['inUse', 'inactive', 'next', 'next']);
    expect(statusText('limit', blocks.a, () => '1 Jan')).toBe('Limit reached · tries again 1 Jan');
    expect(statusText('rejected', blocks.d, () => '')).toBe('Key not accepted');
    expect(statusText('inactive', undefined, () => '')).toBe('Inactive');
  });
  it('blocks a used-up key until its limit is free, and a refused key until it is changed', () => {
    expect(blockFor(new KeyRefused('m', 'limit', NOW + 5000), NOW)).toEqual({ reason: 'limit', until: NOW + 5000, message: 'm' });
    expect(blockFor(new KeyRefused('m', 'limit'), NOW)).toEqual({ reason: 'limit', until: NOW + 600_000, message: 'm' });
    expect(blockFor(new KeyRefused('m', 'rejected'), NOW)).toEqual({ reason: 'rejected', until: null, message: 'm' });
  });

  const runner = (plan: Record<string, 'ok' | 'limit' | 'rejected' | 'broken'>, list = [key('a'), key('b'), key('c')], preferId?: string) => {
    const tried: string[] = []; const refused: string[] = []; const used: string[] = [];
    const outcome = runWithKeys({
      keys: list, blocks: {}, now: () => NOW, preferId,
      run: async (entry) => {
        tried.push(entry.id);
        const what = plan[entry.id];
        if (what === 'limit' || what === 'rejected') throw new KeyRefused('refused', what);
        if (what === 'broken') throw new Error('no connection');
        return { result: `read by ${entry.id}`, used: { scans: 1, requests: 1, tokensIn: 10, tokensOut: 2 } };
      },
      onRefused: (entry) => { refused.push(entry.id); },
      onUsed: (entry) => { used.push(entry.id); },
    });
    return { outcome, tried, refused, used };
  };
  it('uses the first key when it works', async () => {
    const { outcome, tried, used } = runner({ a: 'ok', b: 'ok', c: 'ok' });
    await expect(outcome).resolves.toMatchObject({ result: 'read by a', notice: '' });
    expect(tried).toEqual(['a']); expect(used).toEqual(['a']);
  });
  it('moves to the next key when one is used up or refused, and says so', async () => {
    const { outcome, tried, refused, used } = runner({ a: 'limit', b: 'rejected', c: 'ok' });
    await expect(outcome).resolves.toMatchObject({ result: 'read by c', notice: 'a reached its limit. b was not accepted. Used c.' });
    expect(tried).toEqual(['a', 'b', 'c']); expect(refused).toEqual(['a', 'b']); expect(used).toEqual(['c']);
  });
  it('starts with the key that found the bills', async () => {
    const { outcome, tried } = runner({ a: 'ok', b: 'ok', c: 'ok' }, undefined, 'b');
    await expect(outcome).resolves.toMatchObject({ result: 'read by b' });
    expect(tried).toEqual(['b']);
  });
  it('stops on an error the next key would not fix', async () => {
    const { outcome, tried, refused } = runner({ a: 'broken', b: 'ok', c: 'ok' });
    await expect(outcome).rejects.toThrow('no connection');
    expect(tried).toEqual(['a']); expect(refused).toEqual([]);
  });
  it('says so when no key is left', async () => {
    await expect(runner({ a: 'limit', b: 'limit', c: 'rejected' }).outcome).rejects.toThrow(NO_KEY_LEFT);
    await expect(runner({}, [key('a', { enabled: false })]).outcome).rejects.toThrow(NO_KEY_LEFT);
  });
});

describe('usage figures', () => {
  it('uses India dates', () => {
    expect(indiaDay(Date.UTC(2026, 11, 31, 18, 29))).toBe('2026-12-31');
    expect(indiaDay(Date.UTC(2026, 11, 31, 18, 30))).toBe('2027-01-01');
  });
  it('adds up today and this month, across a month change', () => {
    const day = 86_400_000;
    let book = emptyBook();
    book = addUsage(book, 'a', { scans: 1, requests: 2, tokensIn: 1000, tokensOut: 200 }, NOW - 31 * day); // 30 Nov
    book = addUsage(book, 'a', { scans: 2, requests: 4, tokensIn: 3000, tokensOut: 400 }, NOW - day); // 30 Dec
    book = addUsage(book, 'a', { requests: 1, tokensIn: 500, tokensOut: 20 }, NOW); // finding the bills
    book = addUsage(book, 'a', { scans: 1, requests: 1, tokensIn: 700, tokensOut: 80 }, NOW);
    book = addUsage(book, 'b', { scans: 5, requests: 5 }, NOW);
    expect(usageTotals(book.usage.a, NOW)).toEqual({ today: { scans: 1, requests: 2, tokensIn: 1200, tokensOut: 100 }, month: { scans: 3, requests: 6, tokensIn: 4200, tokensOut: 500 } });
    expect(usageTotals(undefined, NOW).today.scans).toBe(0);
    expect(book.usage.a.lastUsed).toBe(NOW);
    expect(allUsageTotals(book, [key('a'), key('b')], NOW)).toEqual({ today: 6, month: 8 });
    // The first day of the next month starts from nothing.
    expect(usageTotals(book.usage.a, NOW + day).month.scans).toBe(0);
  });
  it('drops days older than two months and the figures of deleted keys', () => {
    let book = addUsage(emptyBook(), 'a', { scans: 1 }, NOW - 70 * 86_400_000);
    book = addUsage(book, 'a', { scans: 1 }, NOW);
    expect(Object.keys(book.usage.a.days)).toEqual(['2026-12-31']);
    book = withBlock(addUsage(book, 'b', { scans: 1 }, NOW), 'b', { reason: 'rejected', until: null, message: 'm' });
    const kept = withoutMissingKeys(book, [key('a')]);
    expect(Object.keys(kept.usage)).toEqual(['a']); expect(kept.blocks).toEqual({});
    expect(withBlock(book, 'b', null).blocks).toEqual({});
  });
  it('writes figures briefly', () => {
    expect(shortCount(950)).toBe('950'); expect(shortCount(38_400)).toBe('38k'); expect(shortCount(1_250_000)).toBe('1.3M');
    expect(usageLine({ scans: 1, requests: 2, tokensIn: 30_000, tokensOut: 8_400 })).toBe('1 scan · 38k tokens');
    expect(usageLine({ scans: 14, requests: 28, tokensIn: 0, tokensOut: 0 })).toBe('14 scans · 0 tokens');
  });
});

describe('saved bill scan settings', () => {
  beforeEach(() => { store.clear(); vi.resetModules(); });
  it('turns the single Gemini key of earlier versions into key 1', async () => {
    store.set('invento.billScan.onDevice', 'true');
    store.set('invento.billScan.geminiApiKey', 'old-key');
    store.set('invento.billScan.geminiModel', 'gemini-3.5-flash');
    const settings = await import('./bill-scan-settings');
    const loaded = await settings.loadBillScanSettings();
    expect(loaded).toEqual({ onDevice: true, keys: [{ id: 'gemini-first', provider: 'gemini', name: 'Gemini key', apiKey: 'old-key', model: 'gemini-3.5-flash', enabled: true }] });
    expect(store.has('invento.billScan.geminiApiKey')).toBe(false);
    expect(store.get('invento.billScan.key.gemini-first')).toBe('old-key');
    expect(settings.scansOnDevice(loaded)).toBe(true);
  });
  it('keeps secrets out of the list, and removes a deleted key’s secret', async () => {
    const settings = await import('./bill-scan-settings');
    expect(await settings.loadBillScanSettings()).toEqual({ onDevice: false, keys: [] });
    const saved = await settings.saveBillScanSettings({ onDevice: true, keys: [key('a', { apiKey: ' secret-a ', name: '' }), key('b', { provider: 'claude', model: '' })] });
    expect(saved.keys.map((entry) => [entry.name, entry.apiKey, entry.model])).toEqual([['Gemini key', 'secret-a', 'gemini-3.5-flash-lite'], ['b', 'secret-b', 'claude-opus-5-6']]);
    expect(store.get('invento.billScan.keys')).not.toContain('secret');
    expect(store.get('invento.billScan.key.b')).toBe('secret-b');
    await settings.saveBillScanSettings({ onDevice: true, keys: [saved.keys[0]] });
    expect(store.has('invento.billScan.key.b')).toBe(false);
    await expect(settings.saveBillScanSettings({ onDevice: true, keys: [key('a', { apiKey: '' })] })).rejects.toThrow(/API key/);
    // Loaded again from storage, as after restarting the app.
    vi.resetModules();
    const again = await (await import('./bill-scan-settings')).loadBillScanSettings();
    expect(again.keys).toEqual([saved.keys[0]]);
  });
  it('scans on the phone only when switched on with an active key', async () => {
    const settings = await import('./bill-scan-settings');
    expect(settings.scansOnDevice({ onDevice: true, keys: [key('a')] })).toBe(true);
    expect(settings.scansOnDevice({ onDevice: false, keys: [key('a')] })).toBe(false);
    expect(settings.scansOnDevice({ onDevice: true, keys: [key('a', { enabled: false })] })).toBe(false);
    expect(settings.scansOnDevice({ onDevice: true, keys: [] })).toBe(false);
  });
});

describe('on-phone Claude scan', () => {
  const photo = { base64: 'AAAA', mimeType: 'image/jpeg', width: 800, height: 1200 };
  const claude = { apiKey: 'sk-ant-test', model: 'claude-opus-5-6' };
  const products = [{ id: 'rice', name: 'Chawal', sku: 'RICE-1', unit: 'KG', sellingOptions: [] }];
  const reading = {
    isSaleBill: true,
    lines: [{ text: 'chawal 5kg @60 = 300', name: 'Chawal', quantity: 5, unit: 'KG', rate: 60, amount: 300, box: { x: 40, y: 120, width: 720, height: 120 }, readConfidence: 0.99, catalogIndex: 0, catalogConfidence: 0.95 }],
    written: { date: '2026-12-20', customerName: 'Ravi', total: 300 },
  };
  const answer = (value: unknown, stop_reason = 'end_turn') => ({ stop_reason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(value) }], usage: { input_tokens: 1500, cache_read_input_tokens: 200, output_tokens: 320 } });

  it('asks for the reading as structured output, with the key in a header', () => {
    const request = claudeRequest(claude, photo, products, new Map([['rice', '60.00']]), new Map(), { x: 0.05, y: 0.5, width: 0.9, height: 0.4 });
    expect(request.url).toBe('https://api.anthropic.com/v1/messages');
    expect(request.headers).toMatchObject({ 'x-api-key': 'sk-ant-test', 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' });
    expect(JSON.stringify(request.body)).not.toContain('sk-ant-test');
    expect(request.body).toMatchObject({ model: 'claude-opus-5-6', max_tokens: 16000, fallbacks: 'default', output_config: { effort: 'medium', format: { type: 'json_schema' } } });
    expect(request.body).not.toHaveProperty('thinking');
    const [image, text] = (request.body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0].content;
    expect(image).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } });
    expect(text.text).toContain('Chawal'); expect(text.text).toContain('[500, 50, 900, 950]');
  });
  it('leaves the fallback option out for Haiku, and can drop the extras', () => {
    const haiku = claudeFinderRequest({ apiKey: 'k', model: 'claude-haiku-5-5' }, photo);
    expect(haiku.headers).not.toHaveProperty('anthropic-beta'); expect(haiku.body).not.toHaveProperty('fallbacks');
    expect(haiku.body.max_tokens).toBe(4000);
    const plain = plainClaudeRequest(claudeFinderRequest(claude, photo));
    expect(plain.headers).not.toHaveProperty('anthropic-beta'); expect(plain.body).not.toHaveProperty('fallbacks');
    expect(plain.body.output_config).toEqual({ format: { type: 'json_schema', schema: expect.anything() } });
  });
  it('every object in the schemas is closed and lists all its fields', () => {
    const check = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const schema = node as Record<string, unknown>;
      if (schema.type === 'object') {
        expect(schema.additionalProperties).toBe(false);
        expect([...(schema.required as string[])].sort()).toEqual(Object.keys(schema.properties as object).sort());
      }
      Object.values(schema).forEach(check);
    };
    check(claudeRequest(claude, photo, [], new Map()).body.output_config);
    check(claudeFinderRequest(claude, photo).body.output_config);
  });
  it('turns the answer into lines with boxes as fractions of the photo', () => {
    const scan = proposalFromClaude(answer(reading), { products, catalogue: products, image: { url: 'file:///bill.jpg', width: 800, height: 1200 }, newId: () => 'line-1' });
    expect(scan.lines[0]).toMatchObject({ quantity: '5', box: { x: 0.05, y: 0.1, width: 0.9, height: 0.1 } });
    const bills = billsFromClaude(answer({ bills: [{ box: { x: 40, y: 600, width: 720, height: 480 }, customerName: 'Ramesh', date: null, total: 12400, items: 8 }] }), { width: 800, height: 1200 }, () => 'b1');
    expect(bills[0]).toMatchObject({ customerName: 'Ramesh', box: { x: 0.05, y: 0.5, width: 0.9, height: 0.4 } });
  });
  it('explains answers it cannot use', () => {
    const input = { products: [], catalogue: [], image: { url: 'file:///bill.jpg', width: 10, height: 10 }, newId: () => 'x' };
    expect(() => proposalFromClaude(answer(reading, 'max_tokens'), input)).toThrow(/too long/);
    expect(() => proposalFromClaude(answer(reading, 'refusal'), input)).toThrow(/could not be read/);
    expect(() => proposalFromClaude(answer(reading, 'schema_enforcement_failed'), input)).toThrow(/Try again/);
    expect(() => proposalFromClaude({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] }, input)).toThrow(/clearer photo/);
    expect(() => proposalFromClaude(answer({ ...reading, lines: [{ name: 'x' }] }), input)).toThrow(/clearer photo/);
    expect(() => billsFromClaude(answer({ bills: 'none' }), { width: 8, height: 8 }, () => 'x')).toThrow(/clearer photo/);
  });
  it('reads the tokens used and tells a used-up or refused key apart', () => {
    expect(claudeUsage(answer(reading))).toEqual({ tokensIn: 1700, tokensOut: 320 });
    expect(claudeRefusal(429, null, 'm', 30, NOW)).toMatchObject({ kind: 'limit', retryAt: NOW + 60_000 });
    expect(claudeRefusal(429, null, 'm', 3600, NOW)).toMatchObject({ kind: 'limit', retryAt: NOW + 3_600_000 });
    expect(claudeRefusal(429, null, 'm', null, NOW)).toMatchObject({ kind: 'limit', retryAt: null });
    expect(claudeRefusal(401, null, 'm', null, NOW)).toMatchObject({ kind: 'rejected' });
    expect(claudeRefusal(402, null, 'm', null, NOW)).toMatchObject({ kind: 'rejected' });
    expect(claudeRefusal(404, null, 'm', null, NOW)).toBeNull();
    expect(claudeRefusal(529, null, 'm', null, NOW)).toBeNull();
    expect(claudeErrorMessage(404, null, 'claude-9')).toMatch(/claude-9/);
    expect(claudeErrorMessage(400, { error: { message: 'Not allowed for this organization.' } }, 'm')).toMatch(/Not allowed for this organization/);
  });
  it('tests a key by reading the model’s description', async () => {
    const reply = (status: number, body: unknown = {}) => vi.fn(async (..._args: unknown[]) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response);
    const ok = reply(200);
    await expect(checkClaudeKey(' sk-ant-test ', 'claude-opus-5-6', ok as unknown as typeof fetch)).resolves.toBeUndefined();
    expect(ok).toHaveBeenCalledWith('https://api.anthropic.com/v1/models/claude-opus-5-6', expect.objectContaining({ method: 'GET', headers: { 'x-api-key': 'sk-ant-test', 'anthropic-version': '2026-10-21' } }));
    await expect(checkClaudeKey('k', 'm', reply(401) as unknown as typeof fetch)).rejects.toThrow(/did not accept/);
    await expect(checkClaudeKey('k', 'claude-9', reply(404) as unknown as typeof fetch)).rejects.toThrow(/claude-9/);
    await expect(checkClaudeKey('', 'm')).rejects.toThrow(/Enter your Claude API key/);
  });
});
