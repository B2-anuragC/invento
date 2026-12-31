// API keys for reading bills on the phone: the list, its order, what each key
// has been used for, and which key a scan uses. No device APIs here, so all of
// it is tested; storage is in bill-scan-settings.ts and scan-usage.ts.
import { DEFAULT_GEMINI_MODEL } from '@invento/shared';

export type ScanProvider = 'gemini' | 'claude';

export type ScanKey = {
  id: string;
  provider: ScanProvider;
  /** The person's own name for the key, such as "Shop key". */
  name: string;
  apiKey: string;
  model: string;
  /** Inactive keys are kept, with their usage, but never used for a scan. */
  enabled: boolean;
};

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-6';

/** Models offered as chips; anything else can be typed under "Other". The default comes first. */
export const GEMINI_MODEL_CHOICES: readonly string[] = [...new Set([DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'])];
export const CLAUDE_MODEL_CHOICES: readonly string[] = [DEFAULT_CLAUDE_MODEL, 'claude-sonnet-5-6', 'claude-haiku-5-5'];

export const PROVIDERS: readonly ScanProvider[] = ['gemini', 'claude'];
export const providerLabel = (provider: ScanProvider) => (provider === 'claude' ? 'Claude' : 'Gemini');
export const defaultModel = (provider: ScanProvider) => (provider === 'claude' ? DEFAULT_CLAUDE_MODEL : DEFAULT_GEMINI_MODEL);
export const modelChoices = (provider: ScanProvider) => (provider === 'claude' ? CLAUDE_MODEL_CHOICES : GEMINI_MODEL_CHOICES);
export const isKnownModel = (provider: ScanProvider, model: string) => modelChoices(provider).includes(model.trim());
export const keyTitle = (key: Pick<ScanKey, 'provider' | 'name'>) => `${providerLabel(key.provider)} · ${key.name}`;

/** A key with its spaces trimmed and blanks filled in, ready to save. */
export function tidyKey(key: ScanKey): ScanKey {
  return { ...key, name: key.name.trim() || `${providerLabel(key.provider)} key`, apiKey: key.apiKey.trim(), model: key.model.trim() || defaultModel(key.provider) };
}

/** Why this key can't be saved, or ''. `others` are the other saved keys. */
export function scanKeyError(key: ScanKey, others: readonly ScanKey[] = []): string {
  const tidy = tidyKey(key);
  if (!tidy.apiKey) return `Enter the ${providerLabel(key.provider)} API key.`;
  if (/\s/.test(tidy.apiKey)) return 'The API key cannot contain spaces.';
  if (!/^[A-Za-z0-9._-]+$/.test(tidy.model)) return `Enter a model name such as ${defaultModel(key.provider)}.`;
  if (tidy.name.length > 30) return 'Keep the name to 30 letters or fewer.';
  if (others.some((other) => other.id !== key.id && other.provider === key.provider && other.apiKey === tidy.apiKey)) return 'This key is already saved.';
  return '';
}

/** The key shown without giving it away: dots and its last four characters. */
export const maskedKey = (apiKey: string) => (apiKey.length > 4 ? `••••••••${apiKey.slice(-4)}` : '••••••••');

/** The list with one key moved one place up (-1) or down (1). */
export function moveKey(keys: readonly ScanKey[], id: string, by: -1 | 1): ScanKey[] {
  const from = keys.findIndex((key) => key.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= keys.length) return [...keys];
  const next = [...keys];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

// ---- Refusals and blocks ---------------------------------------------------

/**
 * The provider would not serve this key: its limit is used up ('limit') or the
 * key itself is not accepted ('rejected'). The scan moves on to the next key.
 */
export class KeyRefused extends Error {
  constructor(message: string, readonly kind: 'limit' | 'rejected', /** When the limit should be free again, if known. */ readonly retryAt: number | null = null) {
    super(message);
    this.name = 'KeyRefused';
  }
}

/** Why a key is skipped. `until` is when it is tried again; null means not until the key is edited or tested. */
export type KeyBlock = { reason: 'limit' | 'rejected'; until: number | null; message: string };

const UNKNOWN_LIMIT_MS = 10 * 60_000;

export function blockFor(refusal: KeyRefused, now: number): KeyBlock {
  if (refusal.kind === 'rejected') return { reason: 'rejected', until: null, message: refusal.message };
  return { reason: 'limit', until: refusal.retryAt && refusal.retryAt > now ? refusal.retryAt : now + UNKNOWN_LIMIT_MS, message: refusal.message };
}

const blocked = (block: KeyBlock | undefined, now: number) => !!block && (block.until === null || block.until > now);

/** The keys a scan may use now, in the person's order. */
export function usableKeys(keys: readonly ScanKey[], blocks: Readonly<Record<string, KeyBlock>>, now: number): ScanKey[] {
  return keys.filter((key) => key.enabled && !!key.apiKey && !blocked(blocks[key.id], now));
}

export type KeyStatus = 'inUse' | 'next' | 'inactive' | 'limit' | 'rejected';

export function keyStatus(key: ScanKey, keys: readonly ScanKey[], blocks: Readonly<Record<string, KeyBlock>>, now: number): KeyStatus {
  if (!key.enabled) return 'inactive';
  const block = blocks[key.id];
  if (blocked(block, now)) return block!.reason;
  return usableKeys(keys, blocks, now)[0]?.id === key.id ? 'inUse' : 'next';
}

/** The line under a key's name. `formatTime` writes the time a limit is tried again. */
export function statusText(status: KeyStatus, block: KeyBlock | undefined, formatTime: (time: number) => string): string {
  if (status === 'inUse') return 'In use';
  if (status === 'next') return 'Next';
  if (status === 'inactive') return 'Inactive';
  if (status === 'rejected') return 'Key not accepted';
  return block?.until ? `Limit reached · tries again ${formatTime(block.until)}` : 'Limit reached';
}

// ---- Usage -----------------------------------------------------------------

/** What Invento on this phone did with a key on one day. A scan is one bill read; requests include finding the bills. */
export type DayUsage = { scans: number; requests: number; tokensIn: number; tokensOut: number };
export type KeyUsage = { days: Record<string, DayUsage>; lastUsed: number | null };
export type UsageBook = { usage: Record<string, KeyUsage>; blocks: Record<string, KeyBlock> };

export const EMPTY_USAGE: DayUsage = { scans: 0, requests: 0, tokensIn: 0, tokensOut: 0 };
export const emptyBook = (): UsageBook => ({ usage: {}, blocks: {} });
const KEEP_DAYS = 62;
const INDIA_OFFSET_MS = 5.5 * 60 * 60_000;

/** The calendar day in India, as YYYY-MM-DD. */
export const indiaDay = (now: number) => new Date(now + INDIA_OFFSET_MS).toISOString().slice(0, 10);

const plus = (a: DayUsage, b: Partial<DayUsage>): DayUsage => ({ scans: a.scans + (b.scans ?? 0), requests: a.requests + (b.requests ?? 0), tokensIn: a.tokensIn + (b.tokensIn ?? 0), tokensOut: a.tokensOut + (b.tokensOut ?? 0) });

/** The book with this use added to the key's figures for today; days older than two months are dropped. */
export function addUsage(book: UsageBook, keyId: string, used: Partial<DayUsage>, now: number): UsageBook {
  const today = indiaDay(now);
  const oldest = indiaDay(now - KEEP_DAYS * 86_400_000);
  const before = book.usage[keyId]?.days ?? {};
  const days = Object.fromEntries(Object.entries(before).filter(([day]) => day >= oldest));
  days[today] = plus(days[today] ?? EMPTY_USAGE, used);
  return { ...book, usage: { ...book.usage, [keyId]: { days, lastUsed: now } } };
}

/** Today's and this month's figures for one key (India dates). */
export function usageTotals(usage: KeyUsage | undefined, now: number): { today: DayUsage; month: DayUsage } {
  const today = indiaDay(now);
  const month = today.slice(0, 7);
  let total = EMPTY_USAGE;
  for (const [day, used] of Object.entries(usage?.days ?? {})) if (day.startsWith(month)) total = plus(total, used);
  return { today: usage?.days[today] ?? EMPTY_USAGE, month: total };
}

/** Today's and this month's scans across every key. */
export function allUsageTotals(book: UsageBook, keys: readonly ScanKey[], now: number): { today: number; month: number } {
  return keys.reduce((sum, key) => {
    const totals = usageTotals(book.usage[key.id], now);
    return { today: sum.today + totals.today.scans, month: sum.month + totals.month.scans };
  }, { today: 0, month: 0 });
}

export function withBlock(book: UsageBook, keyId: string, block: KeyBlock | null): UsageBook {
  const blocks = { ...book.blocks };
  if (block) blocks[keyId] = block; else delete blocks[keyId];
  return { ...book, blocks };
}

/** The book without figures or blocks for keys that no longer exist. */
export function withoutMissingKeys(book: UsageBook, keys: readonly ScanKey[]): UsageBook {
  const ids = new Set(keys.map((key) => key.id));
  const keep = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));
  return { usage: keep(book.usage), blocks: keep(book.blocks) };
}

/** 38400 → "38k", 610000 → "610k", 1250000 → "1.3M". */
export function shortCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1000) return `${Math.round(value / 1000)}k`;
  return String(value);
}

export const usageLine = (used: DayUsage) => `${used.scans} scan${used.scans === 1 ? '' : 's'} · ${shortCount(used.tokensIn + used.tokensOut)} tokens`;

// ---- Running a scan over the keys ------------------------------------------

export const NO_KEY_LEFT = 'All your API keys have reached their limit or were not accepted. Open Profile → Bill scan to check them.';

export type KeyRun<T> = { result: T; used: Partial<DayUsage> };
export type KeyRunOutcome<T> = { result: T; key: ScanKey; /** Says which key took over, when an earlier one was refused. */ notice: string };

/**
 * Tries the usable keys in order (the preferred key first, when it is usable).
 * A refused key is blocked and the next one tried; any other error stops the
 * scan and is shown. The key that answered has the use added to its figures.
 */
export async function runWithKeys<T>(input: {
  keys: readonly ScanKey[];
  blocks: Readonly<Record<string, KeyBlock>>;
  now: () => number;
  preferId?: string | null;
  run: (key: ScanKey) => Promise<KeyRun<T>>;
  onRefused: (key: ScanKey, block: KeyBlock) => Promise<void> | void;
  onUsed: (key: ScanKey, used: Partial<DayUsage>) => Promise<void> | void;
}): Promise<KeyRunOutcome<T>> {
  const usable = usableKeys(input.keys, input.blocks, input.now());
  const order = [...usable.filter((key) => key.id === input.preferId), ...usable.filter((key) => key.id !== input.preferId)];
  const skipped: string[] = [];
  for (const key of order) {
    try {
      const { result, used } = await input.run(key);
      await input.onUsed(key, used);
      return { result, key, notice: skipped.length ? `${skipped.join(' ')} Used ${key.name}.` : '' };
    } catch (error) {
      if (!(error instanceof KeyRefused)) throw error;
      await input.onRefused(key, blockFor(error, input.now()));
      skipped.push(error.kind === 'limit' ? `${key.name} reached its limit.` : `${key.name} was not accepted.`);
    }
  }
  throw new Error(NO_KEY_LEFT);
}
