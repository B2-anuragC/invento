// Matches the item names read from a handwritten bill to the shop's products.
// Order (docs/AI.md): exact → normalised name → the shop's aliases → fuzzy →
// the reader's catalogue suggestion. Pure, so it is tested without a database or the AI.
import type { ScanMatchSource } from './sale-scan.js';
import type { ProductAliasRecord } from './product-aliases.js';

/** A shop alias as the matcher uses it. */
export type MatchAlias = Pick<ProductAliasRecord, 'productId' | 'sellingOptionId' | 'alias' | 'normalized'>;

/** An alias the shop confirmed: just below an exact name, above any spelling guess. */
export const ALIAS_SCORE = 0.97;

export type MatchProduct = {
  id: string;
  name: string;
  sku: string;
  unit: string;
  sellingOptions: Array<{ id: string; name?: string; unit: string }>;
};

export type ReadLine = {
  name: string;
  unit: string | null;
  readConfidence: number;
  /** Position in the catalogue sent to the reader, or null. */
  catalogIndex: number | null;
  /** The reader's confidence in that catalogue pick (0–1). */
  catalogConfidence: number | null;
};

export type LineMatch = {
  match: { productId: string; optionId?: string; source: ScanMatchSource } | null;
  candidates: Array<{ productId: string; score: number }>;
  confidence: number;
};

/** Below this a product is only offered as a candidate, never picked. */
export const MATCH_THRESHOLD = 0.5;

const clamp = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Lower case, letters (with their vowel signs, as in Devanagari) and digits only, single spaces. */
export function normaliseName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

const compact = (value: string) => normaliseName(value).replace(/ /g, '');

function bigrams(value: string): Map<string, number> {
  const grams = new Map<string, number>();
  const chars = Array.from(value);
  for (let i = 0; i < chars.length - 1; i++) {
    const gram = chars[i] + chars[i + 1];
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
}

/** Dice similarity of letter pairs (0–1), with credit when one name contains the other. */
export function nameSimilarity(a: string, b: string): number {
  const left = compact(a);
  const right = compact(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  let score = 0;
  if (left.length > 1 && right.length > 1) {
    const x = bigrams(left);
    const y = bigrams(right);
    let shared = 0;
    for (const [gram, count] of x) shared += Math.min(count, y.get(gram) ?? 0);
    score = (2 * shared) / (left.length - 1 + right.length - 1);
  }
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if (short.length >= 3 && long.includes(short)) score = Math.max(score, 0.6 + 0.3 * (short.length / long.length));
  const words = new Set(normaliseName(b).split(' '));
  if (normaliseName(a).split(' ').some((word) => word.length >= 3 && words.has(word))) score = Math.max(score, 0.6);
  return clamp(score);
}

/** The selling option for a unit other than the product's own, if the product has one. */
export function optionForUnit(product: MatchProduct, unit: string | null): string | undefined {
  if (!unit || unit === product.unit) return undefined;
  return product.sellingOptions.find((option) => option.unit === unit)?.id;
}

export function matchLine(line: ReadLine, products: MatchProduct[], catalogue: MatchProduct[], aliases: readonly MatchAlias[] = []): LineMatch {
  const read = clamp(line.readConfidence);
  const name = normaliseName(line.name);
  const scores = new Map<string, { score: number; source: ScanMatchSource }>();
  const aliasOption = new Map<string, string>();
  const consider = (productId: string, score: number, source: ScanMatchSource) => {
    const current = scores.get(productId);
    if (!current || score > current.score) scores.set(productId, { score: clamp(score), source });
  };
  if (name) {
    for (const product of products) {
      const raw = line.name.trim().toLowerCase();
      if (raw === product.name.trim().toLowerCase() || raw === product.sku.toLowerCase()) consider(product.id, 1, 'exact');
      else if (name === normaliseName(product.name) || compact(line.name) === compact(product.sku)) consider(product.id, 0.98, 'name');
      else {
        const similarity = nameSimilarity(line.name, product.name);
        if (similarity > 0.3) consider(product.id, similarity * 0.9, 'fuzzy');
      }
    }
    // The shop's own names for its products, learned from earlier bills.
    const known = new Set(products.map((product) => product.id));
    for (const alias of aliases) {
      if (!known.has(alias.productId)) continue;
      if (alias.normalized === name) {
        consider(alias.productId, ALIAS_SCORE, 'alias');
        if (!aliasOption.has(alias.productId) && alias.sellingOptionId) aliasOption.set(alias.productId, alias.sellingOptionId);
      } else {
        const similarity = nameSimilarity(line.name, alias.alias);
        if (similarity > 0.3) consider(alias.productId, similarity * 0.9, 'fuzzy');
      }
    }
  }
  const suggested = line.catalogIndex !== null && Number.isInteger(line.catalogIndex) ? catalogue[line.catalogIndex] : undefined;
  if (suggested && products.some((product) => product.id === suggested.id)) {
    const ai = clamp(line.catalogConfidence ?? 0.6) * 0.97;
    const existing = scores.get(suggested.id);
    // The reader and the spelling agreeing is stronger than either alone.
    if (existing) consider(suggested.id, Math.max(existing.score, ai) + 0.1 * Math.min(existing.score, ai), existing.score >= ai ? existing.source : 'ai');
    else consider(suggested.id, ai, 'ai');
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1].score - a[1].score);
  const candidates = ranked.slice(0, 5).map(([productId, { score }]) => ({ productId, score: round(score) }));
  const best = ranked[0];
  if (!best || best[1].score < MATCH_THRESHOLD) return { match: null, candidates, confidence: round(Math.min(read, 0.5) * (best?.[1].score ?? 0)) };
  const product = products.find((entry) => entry.id === best[0])!;
  // A close runner-up means the pick is a guess between two products.
  const runnerUp = ranked[1]?.[1].score ?? 0;
  const margin = best[1].score - runnerUp < 0.05 && best[1].source !== 'exact' ? 0.85 : 1;
  // A written unit decides the option; without one, the option the alias stands for (e.g. a box).
  const remembered = best[1].source === 'alias' ? aliasOption.get(product.id) : undefined;
  const optionId = line.unit ? optionForUnit(product, line.unit) : remembered && product.sellingOptions.some((option) => option.id === remembered) ? remembered : undefined;
  return {
    match: { productId: product.id, ...(optionId ? { optionId } : {}), source: best[1].source },
    candidates,
    confidence: round(read * best[1].score * margin),
  };
}
