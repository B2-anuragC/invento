/**
 * A gentle warning (never a block) for a product's prices: a zero selling price,
 * or one below what the shop pays. Empty fields give no warning.
 */
export function sellingPriceWarning(sellingPrice: string, purchasePrice: string): string {
  if (sellingPrice.trim() === '') return '';
  const selling = Number(sellingPrice);
  if (!Number.isFinite(selling)) return '';
  if (selling <= 0) return 'The selling price is ₹0. Bills will need a price typed in each time, or the item is given away free.';
  const purchase = Number(purchasePrice);
  if (purchasePrice.trim() !== '' && Number.isFinite(purchase) && selling < purchase) return 'The selling price is below the purchase price, so each sale loses money. You can still save it.';
  return '';
}
