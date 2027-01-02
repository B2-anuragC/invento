// The parts of reading a bill with Claude on the phone that need no device
// APIs: the request, the answer and the error wording. It asks for the same
// reading, with the same instructions, as the Invento server does.
//
// The request is plain HTTPS: Anthropic's TypeScript SDK does not support
// React Native. The person's own key is sent straight to Anthropic.
import {
  BILL_FINDER_INSTRUCTIONS, BILL_READER_INSTRUCTIONS, billRequestText, buildFoundBills, buildScanProposal, chosenBillNote, finderRequestText, resizedSize, SCAN_UNITS,
  type BillFinding, type BillReading, type FoundBill, type MatchAlias, type MatchProduct, type SaleBillScan, type ScanBox,
} from '@invento/shared';
import { KeyRefused, type DayUsage } from './scan-keys-core';

export const CLAUDE_ENDPOINT = 'https://api.anthropic.com/v1';
const API_VERSION = '2026-10-21';
// Lets Anthropic answer with another model when the chosen one declines a photo.
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

type Size = { width: number; height: number };
type Image = Size & { base64: string; mimeType: string };

const nullable = (type: string) => ({ type: [type, 'null'] });
const BOX = { type: 'object', additionalProperties: false, required: ['x', 'y', 'width', 'height'], properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } } };

/** The reading Claude must return: the shared BillReading, as a JSON schema. */
export const CLAUDE_READING_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['isSaleBill', 'lines', 'written'],
  properties: {
    isSaleBill: { type: 'boolean' },
    lines: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['text', 'name', 'quantity', 'unit', 'rate', 'amount', 'pieces', 'feet', 'box', 'readConfidence', 'catalogIndex', 'catalogConfidence'],
        properties: {
          text: { type: 'string' }, name: { type: 'string' },
          quantity: nullable('number'),
          unit: { anyOf: [{ type: 'string', enum: [...SCAN_UNITS] }, { type: 'null' }] },
          rate: nullable('number'), amount: nullable('number'),
          pieces: nullable('integer'), feet: nullable('number'),
          box: BOX,
          readConfidence: { type: 'number' },
          catalogIndex: nullable('integer'), catalogConfidence: nullable('number'),
        },
      },
    },
    written: { type: 'object', additionalProperties: false, required: ['date', 'customerName', 'total'], properties: { date: nullable('string'), customerName: nullable('string'), total: nullable('number') } },
  },
} as const;

export const CLAUDE_FINDING_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['bills'],
  properties: {
    bills: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['box', 'customerName', 'date', 'total', 'items'],
        properties: { box: BOX, customerName: nullable('string'), date: nullable('string'), total: nullable('number'), items: nullable('integer') },
      },
    },
  },
} as const;

export type ClaudeRequest = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

/** The size Claude sees the photo at; its pixel boxes are in this size. */
export const claudeSeen = (image: Size) => resizedSize(image.width, image.height);

function request(apiKey: string, model: string, image: Image, system: string, text: string, schema: unknown, maxTokens: number): ClaudeRequest {
  // Haiku has no server-side fallback, so the option is left out for it.
  const fallback = !/haiku/i.test(model);
  return {
    url: `${CLAUDE_ENDPOINT}/messages`,
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': API_VERSION, ...(fallback ? { 'anthropic-beta': FALLBACK_BETA } : {}) },
    body: {
      model,
      max_tokens: maxTokens,
      system,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
      ...(fallback ? { fallbacks: 'default' } : {}),
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.base64 } }, { type: 'text', text }] }],
    },
  };
}

/**
 * The same request without the optional extras (answering with another model,
 * and the effort setting), for a key or model that does not take them.
 */
export function plainClaudeRequest(sent: ClaudeRequest): ClaudeRequest {
  const { 'anthropic-beta': _beta, ...headers } = sent.headers;
  const { fallbacks: _fallbacks, output_config, ...body } = sent.body;
  return { url: sent.url, headers, body: { ...body, output_config: { format: (output_config as { format: unknown }).format } } };
}

export function claudeRequest(key: { apiKey: string; model: string }, image: Image, catalogue: MatchProduct[], prices: Map<string, string>, aliasNames: Map<string, string[]> = new Map(), region?: ScanBox): ClaudeRequest {
  const text = billRequestText(claudeSeen(image), catalogue.map((product) => ({ name: product.name, unit: product.unit, price: prices.get(product.id) ?? '0.00', aliases: aliasNames.get(product.id) }))) + (region ? chosenBillNote(region) : '');
  return request(key.apiKey, key.model, image, BILL_READER_INSTRUCTIONS, text, CLAUDE_READING_SCHEMA, 16000);
}

/** The request that only finds the separate bills on a page; no catalogue is sent and no items are read. */
export function claudeFinderRequest(key: { apiKey: string; model: string }, image: Image): ClaudeRequest {
  return request(key.apiKey, key.model, image, BILL_FINDER_INSTRUCTIONS, finderRequestText(claudeSeen(image)), CLAUDE_FINDING_SCHEMA, 4000);
}

type ClaudeAnswer = { stop_reason?: string; content?: Array<{ type?: string; text?: string }>; usage?: Record<string, unknown> };

/** The JSON Claude answered with. Throws with a message for the person when it stopped early or declined. */
function answerJson(answer: unknown, tooLong: string): unknown {
  const response = answer as ClaudeAnswer | null;
  if (response?.stop_reason === 'max_tokens') throw new Error(tooLong);
  if (response?.stop_reason === 'refusal') throw new Error('This photo could not be read as a bill.');
  // 'schema_enforcement_failed' and anything else unfinished: the answer is not usable.
  if (response?.stop_reason !== 'end_turn') throw new Error('Could not read the bill. Try again.');
  const text = [...(response.content ?? [])].reverse().find((block) => block.type === 'text')?.text ?? '';
  try { return JSON.parse(text); }
  catch { throw new Error('Could not read the bill. Try a clearer photo.'); }
}

const numberOrNull = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value));
const stringOrNull = (value: unknown) => value === null || typeof value === 'string';
const isBox = (value: unknown) => !!value && typeof value === 'object' && ['x', 'y', 'width', 'height'].every((part) => Number.isFinite((value as Record<string, unknown>)[part]));

function reading(value: unknown): BillReading {
  const root = value as Record<string, unknown> | null;
  const written = root?.written as Record<string, unknown> | undefined;
  const fine = !!root && typeof root.isSaleBill === 'boolean' && Array.isArray(root.lines)
    && !!written && stringOrNull(written.date) && stringOrNull(written.customerName) && numberOrNull(written.total)
    && (root.lines as Array<Record<string, unknown>>).every((line) => !!line && typeof line.text === 'string' && typeof line.name === 'string'
      && numberOrNull(line.quantity) && numberOrNull(line.rate) && numberOrNull(line.amount) && numberOrNull(line.pieces ?? null) && numberOrNull(line.feet ?? null)
      && (line.unit === null || (SCAN_UNITS as readonly unknown[]).includes(line.unit)) && isBox(line.box)
      && typeof line.readConfidence === 'number' && numberOrNull(line.catalogConfidence) && (line.catalogIndex === null || Number.isInteger(line.catalogIndex)));
  if (!fine) throw new Error('Could not read the bill. Try a clearer photo.');
  return root as unknown as BillReading;
}

function finding(value: unknown): BillFinding {
  const bills = (value as { bills?: unknown } | null)?.bills;
  const fine = Array.isArray(bills) && (bills as Array<Record<string, unknown>>).every((bill) => !!bill && isBox(bill.box) && stringOrNull(bill.customerName) && stringOrNull(bill.date) && numberOrNull(bill.total) && numberOrNull(bill.items));
  if (!fine) throw new Error('Could not read the bill. Try a clearer photo.');
  return value as BillFinding;
}

/** Turns Claude's answer into the lines to review. Throws with a message for the person when it can't. */
export function proposalFromClaude(answer: unknown, input: { products: MatchProduct[]; catalogue: MatchProduct[]; image: SaleBillScan['image']; newId: () => string; aliases?: readonly MatchAlias[] }): SaleBillScan {
  const read = reading(answerJson(answer, 'This bill is too long to read in one photo. Photograph it in parts.'));
  return buildScanProposal({ reading: read, products: input.products, catalogue: input.catalogue, image: input.image, seen: claudeSeen(input.image), newId: input.newId, aliases: input.aliases });
}

/** Turns Claude's answer to the finder into the bills to choose from. */
export function billsFromClaude(answer: unknown, image: Size, newId: () => string): FoundBill[] {
  const found = finding(answerJson(answer, 'This page has too many bills to tell apart. Photograph one bill.'));
  return buildFoundBills({ finding: found, seen: claudeSeen(image), newId });
}

/** The tokens Claude says one answer used (cached input included). */
export function claudeUsage(answer: unknown): Pick<DayUsage, 'tokensIn' | 'tokensOut'> {
  const used = (answer as ClaudeAnswer | null)?.usage ?? {};
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return { tokensIn: count(used.input_tokens) + count(used.cache_read_input_tokens) + count(used.cache_creation_input_tokens), tokensOut: count(used.output_tokens) };
}

/** What to tell the person when Claude answers with an HTTP error. */
export function claudeErrorMessage(status: number, body: unknown, model: string): string {
  if (status === 401 || status === 403) return 'Claude did not accept this API key. Check it in Profile → Bill scan.';
  if (status === 402) return 'This Claude key has a billing problem. Check your Anthropic account.';
  if (status === 404) return `Claude has no model called “${model}” for this key. Check the model in Profile → Bill scan.`;
  if (status === 413) return 'This photo is too large for Claude. Take the photo again.';
  if (status === 429) return 'This Claude key has reached its limit for now. Try again later.';
  if (status >= 500) return 'Claude is busy right now. Try again in a minute.';
  // 400: the words are Anthropic's, written for a person, and say what the key or model does not allow.
  const said = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof said === 'string' && said ? `Claude could not read this bill: ${said}` : 'Claude could not read this bill. Try again.';
}

/**
 * The refusal behind an HTTP error from Claude, when it is about the key: its
 * limit is reached (429) or the key or its billing is not accepted. Null for
 * anything else, which the next key would not fix.
 */
export function claudeRefusal(status: number, body: unknown, model: string, retryAfterSeconds: number | null, now: number): KeyRefused | null {
  const message = claudeErrorMessage(status, body, model);
  if (status === 429) return new KeyRefused(message, 'limit', retryAfterSeconds && retryAfterSeconds > 0 ? now + Math.max(retryAfterSeconds, 60) * 1000 : null);
  if (status === 401 || status === 402 || status === 403) return new KeyRefused(message, 'rejected');
  return null;
}

/**
 * Checks a key and model by reading the model's description: no photo is sent
 * and no tokens are used. Resolves when both work; throws with a message for
 * the person when they don't.
 */
export async function checkClaudeKey(apiKey: string, model: string, fetchImpl: typeof fetch = fetch, timeoutMs = 15_000): Promise<void> {
  const key = apiKey.trim();
  const name = model.trim();
  if (!key) throw new Error('Enter your Claude API key first.');
  if (!name) throw new Error('Choose a Claude model first.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`${CLAUDE_ENDPOINT}/models/${encodeURIComponent(name)}`, { method: 'GET', headers: { 'x-api-key': key, 'anthropic-version': API_VERSION }, signal: controller.signal });
  } catch {
    throw new Error(controller.signal.aborted ? 'Claude did not answer in time. Check your internet connection and try again.' : 'Could not reach Claude. Check your internet connection and try again.');
  } finally {
    clearTimeout(timeout);
  }
  if (response.ok) return;
  throw new Error(claudeErrorMessage(response.status, await response.json().catch(() => null), name));
}
