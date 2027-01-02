// What a sale or purchase form tells the person when something stops them,
// and the way forward it offers. Pure, so it is tested without the screens.
import { supplierOffersProduct } from './supplier-catalog';

export const ASK_FOR_STOCK = 'Ask someone who can adjust stock to add it.';
export const OPTION_PRICE_ZERO = "This option's price is 0. Edit it on the product.";
export const NOT_FROM_SUPPLIER = "This supplier doesn't supply this product. Remove it or change supplier.";

/**
 * How to fix a line that asks for more stock than the shop has: adjust the
 * stock, or record opening stock first when the product has none yet (the
 * adjust screen needs it). Without inventory.adjust, who to ask.
 */
export type StockFix = { kind: 'adjust' | 'opening' } | { kind: 'ask'; message: string };

export function stockShortfallFix(hasStockRecord: boolean, canAdjust: boolean): StockFix {
  if (!canAdjust) return { kind: 'ask', message: ASK_FOR_STOCK };
  return { kind: hasStockRecord ? 'adjust' : 'opening' };
}

/** Why Save can't be pressed yet for a missing contact or no items, or ''. */
export function saveBlocker(input: { contact: 'customer' | 'supplier'; hasContact: boolean; itemCount: number }): string {
  if (!input.hasContact) return `Choose a ${input.contact}`;
  if (input.itemCount <= 0) return 'Add at least one item';
  return '';
}

type CatalogProduct = { id: string; category?: string | null };
type Catalog = { categories?: string[]; productIds?: string[] };

/**
 * The bill lines a supplier supplies, and how many were taken off. With no
 * supplier (not chosen, or no longer on the list) nothing is taken off: the
 * lines are checked again when a supplier is chosen.
 */
export function linesFromSupplier<T>(quantities: Record<string, T>, products: CatalogProduct[], supplier: Catalog | undefined): { kept: Record<string, T>; removed: number } {
  if (!supplier) return { kept: quantities, removed: 0 };
  const byId = new Map(products.map((product) => [product.id, product]));
  const kept: Record<string, T> = {};
  let removed = 0;
  for (const [productId, value] of Object.entries(quantities)) {
    const product = byId.get(productId);
    if (product && supplierOffersProduct(supplier, product, products)) kept[productId] = value;
    else if (product) removed++;
  }
  return { kept, removed };
}

export function removedBySupplierNotice(removed: number, supplierName?: string): string {
  if (removed <= 0) return '';
  return `${removed} item${removed === 1 ? '' : 's'} removed: ${supplierName ? `${supplierName} doesn't` : "this supplier doesn't"} supply ${removed === 1 ? 'it' : 'them'}.`;
}

/** The optional pieces in one box or pack, as on the product form: a whole number from 1 to 100000. */
export function piecesPerUnitError(value: string): string {
  if (value === '') return '';
  if (!/^\d{1,6}$/.test(value) || Number(value) < 1 || Number(value) > 100000) return 'Enter pieces per box or pack as a whole number from 1 to 100000.';
  return '';
}
