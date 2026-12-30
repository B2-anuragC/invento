/** Record types shown in a shop's activity log, in filter order. */
export const ACTIVITY_TYPES = [
  { key: 'sale', label: 'Sales' },
  { key: 'purchase', label: 'Purchases' },
  { key: 'product', label: 'Products' },
  { key: 'stock', label: 'Stock' },
  { key: 'customer', label: 'Customers' },
  { key: 'supplier', label: 'Suppliers' },
  { key: 'settings', label: 'Settings' },
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number]['key'];
export const isActivityType = (value: unknown): value is ActivityType =>
  ACTIVITY_TYPES.some((t) => t.key === value);

const bill = (prefix: 'SALE' | 'PURCHASE', type: ActivityType, noun: string, returns: string) =>
  ({
    [`${prefix}_CREATED`]: { type, label: `Created ${noun}` },
    [`${prefix}_UPDATED`]: { type, label: `Edited ${noun} details` },
    [`${prefix}_ITEMS_EDITED`]: { type, label: `Edited ${noun} items` },
    [`${prefix}_CANCELLED`]: { type, label: `Cancelled ${noun}` },
    [`${prefix}_RETURNED`]: { type, label: `Recorded ${returns}` },
    [`${prefix}_PAYMENT`]: { type, label: 'Recorded payment' },
  }) as Record<string, { type: ActivityType; label: string }>;
const record = (prefix: string, type: ActivityType, noun: string) => ({
  [`${prefix}_CREATED`]: { type, label: `Added ${noun}` },
  [`${prefix}_UPDATED`]: { type, label: `Edited ${noun}` },
  [`${prefix}_DEACTIVATED`]: { type, label: `Deactivated ${noun}` },
});

/** Every action code written to the activity log, with its type and label. */
export const ACTIVITY_ACTIONS: Record<string, { type: ActivityType; label: string }> = {
  ...bill('SALE', 'sale', 'sale', 'sales return'),
  ...bill('PURCHASE', 'purchase', 'purchase', 'purchase return'),
  ...record('PRODUCT', 'product', 'product'),
  ...record('CUSTOMER', 'customer', 'customer'),
  ...record('SUPPLIER', 'supplier', 'supplier'),
  PRODUCTS_IMPORTED: { type: 'product', label: 'Imported products' },
  SALES_IMPORTED: { type: 'sale', label: 'Imported sales' },
  PURCHASES_IMPORTED: { type: 'purchase', label: 'Imported purchases' },
  FINISH_CREATED: { type: 'product', label: 'Added aluminium finish' },
  FINISH_UPDATED: { type: 'product', label: 'Changed aluminium finish' },
  STOCK_OPENING: { type: 'stock', label: 'Recorded opening stock' },
  STOCK_ADJUSTED: { type: 'stock', label: 'Adjusted stock' },
  SETTINGS_UPDATED: { type: 'settings', label: 'Changed shop settings' },
  SHOP_EXPORTED: { type: 'settings', label: 'Downloaded a full backup' },
  SHOP_RESTORED: { type: 'settings', label: 'Restored the shop from a backup' },
};
export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;

/** The label of an action code; unknown codes stay readable ("X_Y" → "X Y"). */
export function activityLabel(code: string): string {
  return ACTIVITY_ACTIONS[code]?.label ?? code.replace(/_/g, ' ');
}
