import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { hashPassword } from './auth.crypto.js';

/** What deleting an account does to each shop the person belongs to. */
export type ShopOutcome = { businessId: string; name: string; outcome: 'deleted' | 'left' };

type Membership = { businessId: string; role: string; business: { name: string }; others: { role: string }[] };

/**
 * Decides, per shop, what deleting the account does: a shop the person is the
 * only member of is deleted with its data; a shared shop keeps going without
 * them. A shared shop they are the only owner of would be left without an
 * owner, so that is refused until they hand ownership to someone else.
 */
export function planAccountDeletion(memberships: Membership[]): ShopOutcome[] {
  return memberships.map((membership) => {
    if (membership.others.length === 0) return { businessId: membership.businessId, name: membership.business.name, outcome: 'deleted' as const };
    if (membership.role === 'OWNER' && !membership.others.some((other) => other.role === 'OWNER')) {
      throw new ConflictException(`You are the only owner of ${membership.business.name}. Make another member its owner, or remove the other members, before deleting your account.`);
    }
    return { businessId: membership.businessId, name: membership.business.name, outcome: 'left' as const };
  });
}

/**
 * Deletes a shop and everything in it. Rows that block a plain cascade
 * (payments, return and bill lines that point at products, bills that point
 * at contacts) go first; the rest cascades from the shop.
 */
export async function deleteBusinessData(tx: Prisma.TransactionClient, businessId: string) {
  const where = { businessId };
  await tx.transactionPayment.deleteMany({ where });
  await tx.saleReturnItem.deleteMany({ where: { saleReturn: { businessId } } });
  await tx.purchaseReturnItem.deleteMany({ where: { purchaseReturn: { businessId } } });
  await tx.saleReturn.deleteMany({ where });
  await tx.purchaseReturn.deleteMany({ where });
  await tx.saleItem.deleteMany({ where: { sale: { businessId } } });
  await tx.purchaseItem.deleteMany({ where: { purchase: { businessId } } });
  await tx.sale.deleteMany({ where });
  await tx.purchase.deleteMany({ where });
  await tx.syncOperation.deleteMany({ where });
  await tx.businessUser.deleteMany({ where });
  await tx.business.delete({ where: { id: businessId } });
}

/**
 * Erases the person: their sign-in details and profile are replaced, every
 * session ends, and they leave or delete their shops (see planAccountDeletion).
 * Bills they recorded in shared shops stay with those shops, attributed to a
 * deleted user, as the shop's own records.
 */
export async function eraseAccount(tx: Prisma.TransactionClient, userId: string): Promise<ShopOutcome[]> {
  const memberships = await tx.businessUser.findMany({ where: { userId }, select: { businessId: true, role: true, business: { select: { name: true } } } });
  const withOthers = await Promise.all(memberships.map(async (membership) => ({
    ...membership,
    others: await tx.businessUser.findMany({ where: { businessId: membership.businessId, userId: { not: userId }, isActive: true }, select: { role: true } }),
  })));
  const outcomes = planAccountDeletion(withOthers);
  for (const shop of outcomes) {
    if (shop.outcome === 'deleted') await deleteBusinessData(tx, shop.businessId);
    else await tx.businessUser.delete({ where: { businessId_userId: { businessId: shop.businessId, userId } } });
  }
  await tx.refreshToken.deleteMany({ where: { userId } });
  await tx.user.update({
    where: { id: userId },
    data: {
      name: 'Deleted user',
      email: `deleted+${userId}@invento.invalid`,
      phone: null,
      avatarUrl: null,
      passwordHash: await hashPassword(randomUUID()),
      isActive: false,
      isPlatformAdmin: false,
      sessionVersion: { increment: 1 },
      lastLoginAt: null,
      lastActivityAt: null,
    },
  });
  return outcomes;
}
