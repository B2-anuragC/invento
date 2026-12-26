// Pure helpers for the quick sale screen, kept out of the component so they
// can be memoised there and tested here.
import { rankMap } from './search-helpers';

type SuggestProduct = { id: string; updatedAt: string };
type SearchProduct = { name: string; sku?: string | null; barcode?: string | null; category?: string | null };
type OptionProduct = { id: string; sellingPrice: string | number; sellingOptions?: { id: string; sellingPrice: string | number }[] | null };
type DraftLine = { productId: string; optionId?: string; quantity: string; price: string };

/** Most recently sold first (then most recently edited), or the shop's favorites. */
export function suggestedProducts<T extends SuggestProduct>(products: readonly T[], recentIds: readonly string[], favorites: Record<string, boolean>, group: 'recent' | 'favorites', limit = 8): T[] {
  if (group === 'favorites') return products.filter((product) => favorites[product.id]).slice(0, limit);
  const ranks = rankMap(recentIds);
  const rank = (id: string) => ranks.get(id) ?? Infinity;
  return [...products].sort((a, b) => (rank(a.id) - rank(b.id)) || b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

/** Products whose name, SKU, barcode or category contains the (already trimmed, lower-case) query. */
export function matchingProducts<T extends SearchProduct>(products: readonly T[], query: string): T[] {
  if (!query) return [...products];
  return products.filter((product) => [product.name, product.sku, product.barcode, product.category].some((value) => value?.toLowerCase().includes(query)));
}

/**
 * Lines restored from a saved draft: products that no longer exist are dropped,
 * and a selling-option line takes the option's current price (it cannot be
 * edited on the line, so an old copy would silently charge a stale price).
 */
export function restoreQuickLines<L extends DraftLine>(lines: readonly L[], products: readonly OptionProduct[]): L[] {
  const byId = new Map(products.map((product) => [product.id, product]));
  return lines.flatMap((line) => {
    const product = byId.get(line.productId);
    if (!product) return [];
    if (!line.optionId) return [line];
    const option = product.sellingOptions?.find((entry) => entry.id === line.optionId);
    return [option ? { ...line, price: String(option.sellingPrice) } : line];
  });
}
