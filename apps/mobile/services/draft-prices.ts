import { formatMoney } from './format';
import type { TransactionDraft } from './transaction-drafts';

type PricedProduct = { id: string; unit: string; sellingPrice: string | number; piecesPerUnit?: number | null; sellingOptions?: { id: string; name: string; sellingPrice: string }[] };
type EarlierLine = { productId: string; unit?: string | null; sellingOptionId?: string | null; sellingPrice: string | number };

const differs = (a: number, b: number) => Math.abs(a - b) >= 0.005;

/** Today's rate for a product sold in `unit`: the stock unit's price, or that price split across its pieces. */
export function currentUnitPrice(product: PricedProduct, unit: string): number {
  const price = Number(product.sellingPrice);
  return unit !== product.unit && unit === 'PIECE' && product.piecesPerUnit ? price / product.piecesPerUnit : price;
}

/**
 * How a line from an earlier bill starts in a repeated sale: at today's price.
 * `price` is set only when the line is sold in a unit other than the stock unit
 * (the screen otherwise falls back to the product's own price). `note` explains a
 * difference from the earlier bill, so the shopkeeper can change it back on purpose.
 */
export function repeatLinePrice(product: PricedProduct, line: EarlierLine): { price?: string; note?: string } {
  const earlier = Number(line.sellingPrice);
  if (line.sellingOptionId) {
    const option = product.sellingOptions?.find((entry) => entry.id === line.sellingOptionId);
    if (!option) return {};
    const today = Number(option.sellingPrice);
    return Number.isFinite(earlier) && differs(earlier, today) ? { note: `Last bill charged ${formatMoney(earlier)} per ${option.name}. Today's price ${formatMoney(today)} is used.` } : {};
  }
  const unit = line.unit ?? product.unit;
  const today = currentUnitPrice(product, unit);
  const result: { price?: string; note?: string } = unit !== product.unit ? { price: today.toFixed(2) } : {};
  if (Number.isFinite(earlier) && differs(earlier, today)) result.note = `Last bill charged ${formatMoney(earlier)}. Today's price ${formatMoney(today)} is used; change it here if needed.`;
  return result;
}

/**
 * The prices to bring back from a saved draft. Newer drafts hold only the prices
 * the person typed. Older drafts copied every product's price; from those, only
 * lines on the bill keep a price, and only when it differs from today's price
 * (an edit) or the line is sold in another unit (a worked-out piece price).
 * `basePrice` is today's price to compare with: the selling price by default.
 */
export function editedPricesFromDraft<P extends { id: string; unit: string }>(draft: Pick<TransactionDraft, 'prices' | 'quantities' | 'sellingUnits' | 'editedPricesOnly'>, products: P[], basePrice: (product: P) => number = (product) => Number((product as unknown as PricedProduct).sellingPrice)): Record<string, string> {
  const byId = new Map(products.map((product) => [product.id, product]));
  return Object.fromEntries(Object.entries(draft.prices).filter(([id, value]) => {
    const product = byId.get(id);
    if (!product) return false;
    if (draft.editedPricesOnly) return true;
    if (!Object.prototype.hasOwnProperty.call(draft.quantities, id)) return false;
    const unit = draft.sellingUnits?.[id] ?? product.unit;
    return unit !== product.unit || differs(Number(value), basePrice(product));
  }));
}
