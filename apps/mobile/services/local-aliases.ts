// Product aliases for a shop kept only on this phone (guest mode), with the
// server's rules: names for products not in the shop, or options the product
// doesn't have, are skipped; one meaning per name, the latest wins.
import { cleanLearnedAliases, mergeLearnedAliases, type LearnedAlias, type ProductAliasRecord } from '@invento/shared';
import type { OfflineSnapshot } from './offline-model';
import type { ProductRecord } from './api';

/** Learns names into the device shop and returns the records they changed. */
export function learnLocalAliases(snapshot: OfflineSnapshot, learned: LearnedAlias[], now: string, newId: () => string): ProductAliasRecord[] {
  const products = new Map((snapshot.products as ProductRecord[]).map((product) => [product.id, product]));
  const valid = cleanLearnedAliases(Array.isArray(learned) ? learned : []).filter((entry) => {
    const product = products.get(entry.productId);
    return product && (!entry.sellingOptionId || (product.sellingOptions ?? []).some((option) => option.id === entry.sellingOptionId));
  });
  if (!valid.length) return [];
  snapshot.productAliases = mergeLearnedAliases(snapshot.productAliases ?? [], valid, now, newId);
  const changed = new Set(valid.map((entry) => entry.normalized));
  return snapshot.productAliases.filter((record) => changed.has(record.normalized));
}
