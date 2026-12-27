import { SHOP_ID_MIN, SHOP_ID_RULE_MESSAGE } from '@invento/shared';

/**
 * The line shown under the shop ID field when a name was typed but the ID is
 * too short, e.g. a Hindi name, which leaves no Latin letters to build it from.
 * Empty when there is nothing to say.
 */
export function shopIdHint(name: string, shopId: string): string {
  return name.trim() && shopId.length < SHOP_ID_MIN ? SHOP_ID_RULE_MESSAGE : '';
}
