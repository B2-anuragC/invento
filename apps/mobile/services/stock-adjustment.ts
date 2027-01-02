import { type StockAdjustmentPlan } from '@invento/shared';

import { formatStock } from './format';

// The adjust stock screen goes back to where it was opened from (Inventory or
// the product page). It hands over what changed here, and that screen picks it
// up when it regains focus, reloads stock and history, and says so.

export type StockNotice = { productId: string; text: string };

let pending: StockNotice | null = null;

export function sendStockNotice(notice: StockNotice): void {
  pending = notice;
}

/** Returns and clears the notice. With a product id, only a notice for that product is taken. */
export function receiveStockNotice(productId?: string): StockNotice | null {
  if (!pending || (productId && pending.productId !== productId)) return null;
  const notice = pending;
  pending = null;
  return notice;
}

type StockProduct = Parameters<typeof formatStock>[1];
type Saved = Extract<StockAdjustmentPlan, { ok: true }>;

/** "8 kg → 6 kg (2 kg removed)": shown before saving. */
export function stockChangePreview(plan: Saved, product: StockProduct): string {
  const change = formatStock(Math.abs(plan.change), product);
  return `${formatStock(plan.before, product)} → ${formatStock(plan.after, product)} (${change} ${plan.change > 0 ? 'added' : 'removed'})`;
}

/** What the screen says after saving. */
export function stockSavedNotice(name: string, plan: Saved, product: StockProduct): string {
  return `Stock updated: ${name} is now ${formatStock(plan.after, product)} (${formatStock(Math.abs(plan.change), product)} ${plan.change > 0 ? 'added' : 'removed'}).`;
}

export const ADJUST_OFFLINE_MESSAGE = 'You are offline. Adjusting stock needs a connection, so it can be checked against the latest stock.';
export const ADJUST_PENDING_MESSAGE = 'Some changes on this phone have not synced yet. Sync them first (View sync), then adjust stock.';
