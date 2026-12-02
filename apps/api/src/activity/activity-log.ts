import type { Prisma } from '@prisma/client';
import type { ActivityType } from '@invento/shared';
import { supportAccess } from '../auth/business-access.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { billNumber } from './activity-summary.js';

export const SUMMARY_MAX = 300;

export type ActivityEntry = {
  businessId: string;
  actorId: string;
  /** A code from ACTIVITY_ACTIONS in @invento/shared. */
  action: string;
  entityType: ActivityType | string;
  entityId: string;
  summary: string;
};

type ActivityClient = Pick<Prisma.TransactionClient, 'activityLog'>;

/** An activity line, or a function that builds it; returning null writes no line (an edit that changed nothing). */
export type ActivityBuilder = ActivityEntry | (() => ActivityEntry | null | Promise<ActivityEntry | null>);

/**
 * Writes one activity line. Call it with the transaction client of the action
 * it describes, so the line is saved only when the action is (and the action
 * fails when the line can't be saved).
 */
export async function recordActivity(client: ActivityClient, build: ActivityBuilder) {
  const entry = typeof build === 'function' ? await build() : build;
  if (!entry) return;
  const support = supportAccess.getStore();
  const viaSupport = support?.userId === entry.actorId && support.businessId === entry.businessId;
  const summary = entry.summary.length > SUMMARY_MAX ? `${entry.summary.slice(0, SUMMARY_MAX - 1)}…` : entry.summary;
  await client.activityLog.create({ data: { ...entry, summary, viaSupport } });
}

/**
 * Runs `work` in a transaction. Mobile sync builds services on its own
 * transaction client (`tx as PrismaService`), which has no `$transaction`:
 * then the work joins that transaction instead of opening a new one.
 */
export function inTransaction<T>(prisma: PrismaService | Prisma.TransactionClient, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const client = prisma as Partial<PrismaService>;
  return typeof client.$transaction === 'function'
    ? (client.$transaction as PrismaService['$transaction'])((tx) => work(tx))
    : work(prisma as Prisma.TransactionClient);
}

/** The bill's number, party and total, for activity summaries of bill actions. */
export async function billHeading(tx: Prisma.TransactionClient, kind: 'sale' | 'purchase', id: string) {
  const select = { id: true, documentNumber: true, invoiceNumber: true, total: true } as const;
  const bill =
    kind === 'sale'
      ? await tx.sale.findUniqueOrThrow({ where: { id }, select: { ...select, customer: { select: { name: true } } } }).then(({ customer, ...b }) => ({ ...b, party: customer.name }))
      : await tx.purchase.findUniqueOrThrow({ where: { id }, select: { ...select, supplier: { select: { name: true } } } }).then(({ supplier, ...b }) => ({ ...b, party: supplier.name }));
  return { number: billNumber(bill), party: bill.party, total: bill.total };
}
