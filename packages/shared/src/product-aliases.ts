// Product aliases: other names a shop writes for a product on its bills, such as
// "Alu Sada" for Aluminium Silver. They are learned when someone records a sale
// from a scanned bill they corrected, and make the next scan match straight away.
// One meaning per name per shop: the latest confirmed product wins.
import { normaliseName } from './sale-scan-match.js';

export const ALIAS_MIN_LENGTH = 2;
export const ALIAS_MAX_LENGTH = 80;
/** At most this many names are learned from one bill. */
export const LEARNED_ALIASES_MAX = 50;
/** At most this many names per product are offered to the AI reader. */
export const ALIASES_PER_PRODUCT_FOR_READER = 5;

export type ProductAliasSource = 'SCAN' | 'MANUAL';

export type ProductAliasRecord = {
  id: string;
  productId: string;
  /** The selling option the name stands for (e.g. a box), or null for the product's own unit. */
  sellingOptionId: string | null;
  /** As first written: "Alu Sada". */
  alias: string;
  /** Cleaned up for matching: "alu sada". */
  normalized: string;
  source: ProductAliasSource;
  timesConfirmed: number;
  lastUsedAt: string;
};

/** A name confirmed on a recorded bill: what was written and the product it turned out to be. */
export type LearnedAlias = { written: string; productId: string; sellingOptionId?: string | null };

/** The matching key for a written name, or '' when it is too short or too long to keep. */
export function normaliseAlias(written: string): string {
  const normalized = normaliseName(written);
  return normalized.length >= ALIAS_MIN_LENGTH && normalized.length <= ALIAS_MAX_LENGTH ? normalized : '';
}

/** Valid learned names, one per matching key (the last one wins), at most LEARNED_ALIASES_MAX. */
export function cleanLearnedAliases(learned: readonly LearnedAlias[]): Array<LearnedAlias & { normalized: string }> {
  const byKey = new Map<string, LearnedAlias & { normalized: string }>();
  for (const entry of learned) {
    const normalized = normaliseAlias(entry.written ?? '');
    if (!normalized || !entry.productId) continue;
    byKey.delete(normalized);
    byKey.set(normalized, { written: entry.written.trim().replace(/\s+/g, ' ').slice(0, ALIAS_MAX_LENGTH), productId: entry.productId, sellingOptionId: entry.sellingOptionId ?? null, normalized });
  }
  return [...byKey.values()].slice(-LEARNED_ALIASES_MAX);
}

/**
 * Applies learned names to a shop's aliases, as the server does: a new name is
 * added; the same product again counts one more confirmation; another product
 * replaces the old meaning and starts counting again.
 */
export function mergeLearnedAliases(existing: readonly ProductAliasRecord[], learned: readonly LearnedAlias[], at: string, newId: () => string): ProductAliasRecord[] {
  const result = existing.map((record) => ({ ...record }));
  for (const entry of cleanLearnedAliases(learned)) {
    const current = result.find((record) => record.normalized === entry.normalized);
    if (!current) {
      result.push({ id: newId(), productId: entry.productId, sellingOptionId: entry.sellingOptionId ?? null, alias: entry.written, normalized: entry.normalized, source: 'SCAN', timesConfirmed: 1, lastUsedAt: at });
    } else if (current.productId === entry.productId && current.sellingOptionId === (entry.sellingOptionId ?? null)) {
      current.timesConfirmed += 1;
      current.lastUsedAt = at;
    } else {
      Object.assign(current, { productId: entry.productId, sellingOptionId: entry.sellingOptionId ?? null, alias: entry.written, source: 'SCAN', timesConfirmed: 1, lastUsedAt: at });
    }
  }
  return result;
}

/** The names of each product, most confirmed first, for the AI reader's catalogue. */
export function aliasNamesByProduct(aliases: readonly Pick<ProductAliasRecord, 'productId' | 'alias' | 'timesConfirmed'>[], perProduct = ALIASES_PER_PRODUCT_FOR_READER): Map<string, string[]> {
  const grouped = new Map<string, Array<{ alias: string; timesConfirmed: number }>>();
  for (const record of aliases) grouped.set(record.productId, [...(grouped.get(record.productId) ?? []), record]);
  return new Map([...grouped].map(([productId, records]) => [productId, records.sort((a, b) => b.timesConfirmed - a.timesConfirmed).slice(0, perProduct).map((record) => record.alias)]));
}
