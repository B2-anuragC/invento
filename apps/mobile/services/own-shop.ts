import { SHOP_ID_TAKEN_MESSAGE } from '@invento/shared';

import type { BusinessMembership } from './api';

/**
 * Shop IDs are made by the app, so "already taken" by one of this account's own
 * shops means an earlier try went through and only its answer was lost: returns
 * that shop. Any other failure is thrown again.
 */
export async function ownShopFor(slug: string, error: unknown, memberships: () => Promise<BusinessMembership[]>): Promise<BusinessMembership['business']> {
  if (!(error instanceof Error) || error.message !== SHOP_ID_TAKEN_MESSAGE) throw error;
  const own = (await memberships()).find((membership) => membership.business.slug === slug);
  if (!own) throw error;
  return own.business;
}
