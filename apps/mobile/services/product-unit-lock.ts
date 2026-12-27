/**
 * Once a product has stock, the server refuses to change its stock unit or
 * pieces per box (409). The form shows those fields read-only then, worded as
 * the server words it.
 */
export const UNIT_LOCKED_MESSAGE = 'Stock unit and pieces per unit cannot change after opening stock. Create a separate product for a different package size.';

/**
 * True when the product has a stock record or any stock history, the same test
 * the server makes. A stock record with no createdAt is the placeholder the
 * server sends before opening stock is recorded.
 */
export function unitLocked(inventory: { createdAt?: string | null } | null, historyCount: number): boolean {
  return Boolean(inventory?.createdAt) || historyCount > 0;
}
