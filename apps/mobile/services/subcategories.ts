// A subcategory is the kind of product within a category: Glass › One way,
// Hardware › Screws. Like the category it is free text typed on the product, so
// the choices offered are the ones other products of that category already use.

type Filed = { category?: string | null; subcategory?: string | null; status?: string };

/** The subcategories in use under a category, A to Z, each once whatever its capitals. */
export function subcategoriesOf(products: readonly Filed[], category: string): string[] {
  const wanted = category.trim();
  if (!wanted || wanted === 'All') return [];
  const found = new Map<string, string>();
  for (const product of products) {
    const name = product.subcategory?.trim();
    if (!name || product.category?.trim() !== wanted) continue;
    if (!found.has(name.toLowerCase())) found.set(name.toLowerCase(), name);
  }
  return [...found.values()].sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' }));
}

/** Whether a product is of the chosen subcategory; no choice matches every product. */
export function inSubcategory(product: Filed, subcategory: string): boolean {
  return !subcategory || product.subcategory?.trim().toLowerCase() === subcategory.trim().toLowerCase();
}

/** A typed name that only differs in capitals from a saved one becomes the saved one, so "screws" does not start a second chip. */
export function savedSpelling(typed: string, saved: readonly string[]): string {
  const clean = typed.trim();
  return saved.find((name) => name.toLowerCase() === clean.toLowerCase()) ?? clean;
}
