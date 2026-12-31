// The unique shop ID (Business.slug) a new shop is created with. Nobody types or
// sees it: the apps make one from the shop name; the API normalizes whatever it receives the
// same way, so older clients and replayed guest-shop moves keep working.

import { slugify } from './utils/strings.js';

export const SHOP_NAME_MAX = 120;
export const SHOP_ID_MIN = 2;
export const SHOP_ID_MAX = 80;
export const SHOP_ID_TAKEN_MESSAGE = 'This shop ID is already taken. Choose a different one.';
export const SHOP_ID_RULE_MESSAGE = 'Use at least 2 letters or numbers for the shop ID.';

/** slugify() capped at SHOP_ID_MAX, with no hyphen left at either end after the cut. */
export function shopIdFrom(value: string): string {
  return slugify(value).slice(0, SHOP_ID_MAX).replace(/^-+|-+$/g, '');
}

/**
 * A shop ID nobody has to choose: the name, for whoever reads the database, and
 * a random ending so it is never taken. A name with no Latin letters gives "shop-…".
 */
export function newShopId(name: string): string {
  const ending = Array.from({ length: 8 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
  return `${shopIdFrom(shopIdFrom(name).slice(0, SHOP_ID_MAX - 12)) || 'shop'}-${ending}`;
}

/** True when the shop name (trimmed) is at least 2 characters. */
export function canCreateShop(name: string): boolean {
  return name.trim().length >= SHOP_ID_MIN;
}
