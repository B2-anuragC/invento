import { isAluminiumSection, isFinishStock } from '@invento/shared';

// The Catalog keeps aluminium sections together: one "Aluminium" row stands for
// all of them until the person opens it, searches, or filters. A finish's own KG
// product is never listed: its stock and rate are on the Aluminium page.

/** The finish filter's value for "every aluminium section". */
export const ALL_ALUMINIUM = 'all-aluminium';

export type CatalogFilters = { search: string; finish: string; category: string; stock: string; unit: string; favoritesOnly: boolean };

/** Sections fold into the one row only while nothing narrows the list: a search or filter must still find them. */
export function foldsAluminium(filters: CatalogFilters): boolean {
  return !filters.search.trim() && !filters.finish && filters.category === 'All' && filters.stock === 'all' && filters.unit === 'All' && !filters.favoritesOnly;
}

/** What the Catalog and the inventory list show: everything but the finishes' own KG products. */
export const listedProducts = <P extends { finishId?: string | null; section?: string | null }>(products: readonly P[]): P[] => products.filter((product) => !isFinishStock(product));

export type AluminiumGroup = { sections: number; kg: number; finishes: string[] };

/** What the one row says: how many sections, the kg of their finishes, and which finishes. Null when the shop has no sections. */
export function aluminiumGroup(
  products: readonly { id: string; finishId?: string | null; section?: string | null }[],
  inventory: Readonly<Record<string, { quantity: string | number } | undefined>>,
  finishes: readonly { id: string; name: string }[],
): AluminiumGroup | null {
  const sections = products.filter(isAluminiumSection);
  if (!sections.length) return null;
  const grams = products.filter(isFinishStock).reduce((sum, product) => sum + Math.round(Number(inventory[product.id]?.quantity ?? 0) * 1000), 0);
  const used = new Set(sections.map((section) => section.finishId));
  return { sections: sections.length, kg: grams / 1000, finishes: finishes.filter((finish) => used.has(finish.id)).map((finish) => finish.name) };
}

/** The one category every section is filed under, so the row can open it. Null when they are spread over several, or have none. */
export function sectionsCategory(products: readonly { finishId?: string | null; category?: string | null }[]): string | null {
  const names = new Set(products.filter((product) => product.finishId).map((product) => product.category?.trim() ?? ''));
  const [only] = names;
  return names.size === 1 && only ? only : null;
}

/**
 * The finishes to offer under the chosen category: those its own products use.
 * "All" offers none, so the second row of chips follows the category instead of always being there.
 */
export function categoryFinishes<F extends { id: string }>(category: string, products: readonly { finishId?: string | null; category?: string | null }[], finishes: readonly F[]): F[] {
  if (category === 'All') return [];
  const used = new Set(products.filter((product) => product.finishId && product.category?.trim() === category).map((product) => product.finishId));
  return finishes.filter((finish) => used.has(finish.id));
}
