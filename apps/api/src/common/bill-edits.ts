import { actionTime } from './document-numbers.js';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { InventoryTransactionType, PaymentMethod, Prisma } from '@prisma/client';
import { billEditBlockReason, billEditSettlement } from '@invento/shared';
import type { InventoryService } from '../inventory/inventory.service.js';
import { billHeading, recordActivity } from '../activity/activity-log.js';
import { money } from '../activity/activity-summary.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { InsufficientStockException } from '../inventory/inventory.errors.js';

export type BillKind = 'sale' | 'purchase';

const zero = new Prisma.Decimal(0);

/** Ledger notes of a bill's own stock movements: those it made, and the corrections of its item edits. */
export const billStockNotes = (kind: BillKind, id: string) => (kind === 'sale' ? [`Sale ${id}`, `Edited sale ${id}`] : [`Purchase ${id}`, `Edited purchase ${id}`]);

/**
 * The stock a bill holds per product, in ledger units (pieces for grouped
 * products): what a sale took or a purchase added, from the signed ledger
 * rows of the bill and its edits. Products it no longer moves are left out.
 */
export function billStockEffect(kind: BillKind, rows: { productId: string; quantity: Prisma.Decimal }[]): Map<string, Prisma.Decimal> {
  const effect = new Map<string, Prisma.Decimal>();
  for (const row of rows) effect.set(row.productId, (effect.get(row.productId) ?? zero).plus(kind === 'sale' ? row.quantity.negated() : row.quantity));
  for (const [productId, quantity] of effect) if (quantity.isZero()) effect.delete(productId);
  return effect;
}

/** The pieces (lengths) a bill holds per aluminium section, from the same ledger rows. */
export function billPieceEffect(kind: BillKind, rows: { productId: string; pieceCount?: number | null }[]): Map<string, number> {
  const effect = new Map<string, number>();
  for (const row of rows) if (row.pieceCount) effect.set(row.productId, (effect.get(row.productId) ?? 0) + (kind === 'sale' ? -row.pieceCount : row.pieceCount));
  for (const [productId, pieces] of effect) if (!pieces) effect.delete(productId);
  return effect;
}

/** `pieces` is how many more (or, negative, fewer) pieces the bill holds; it can go the other way than the kg. */
export type StockEditMovement = { productId: string; direction: 'more' | 'less'; quantity: Prisma.Decimal; pieces?: number };

/**
 * The stock movements that take a bill from the stock it holds now to the
 * stock its edited lines need, one per product that changes, in product order
 * (the order stock rows are locked in). Only the difference moves, so lowering
 * a purchase whose stock was partly sold is refused only when it is really short.
 */
export function stockEditMovements(current: Map<string, Prisma.Decimal>, next: Map<string, Prisma.Decimal>, pieces: { current: Map<string, number>; next: Map<string, number> } = { current: new Map(), next: new Map() }): StockEditMovement[] {
  const products = [...new Set([...current.keys(), ...next.keys(), ...pieces.current.keys(), ...pieces.next.keys()])].sort((a, b) => a.localeCompare(b));
  return products.flatMap((productId) => {
    const delta = (next.get(productId) ?? zero).minus(current.get(productId) ?? zero);
    const pieceDelta = (pieces.next.get(productId) ?? 0) - (pieces.current.get(productId) ?? 0);
    if (delta.isZero() && !pieceDelta) return [];
    const more = delta.isZero() ? pieceDelta > 0 : delta.gt(0);
    return [{ productId, direction: more ? ('more' as const) : ('less' as const), quantity: delta.abs(), ...(pieceDelta ? { pieces: pieceDelta } : {}) }];
  });
}

/**
 * Pieces each edited line leaves on the bill, summed per product. A line sent
 * without pieces (an older app) keeps the pieces the bill recorded for that
 * product, so editing a price there does not lose them. Fills the lines in place.
 */
export function editedPieces(lines: { productId: string; pieceCount: number | null }[], before: { productId: string; pieceCount: number | null }[]): Map<string, number> {
  const recorded = new Map<string, number>();
  for (const item of before) if (item.pieceCount !== null && item.pieceCount !== undefined) recorded.set(item.productId, (recorded.get(item.productId) ?? 0) + item.pieceCount);
  const pieces = new Map<string, number>();
  for (const line of lines) {
    if (line.pieceCount === null && recorded.has(line.productId)) {
      line.pieceCount = recorded.get(line.productId)!;
      recorded.delete(line.productId);
    }
    if (line.pieceCount !== null) pieces.set(line.productId, (pieces.get(line.productId) ?? 0) + line.pieceCount);
  }
  return pieces;
}

/** Reads the stock and pieces a bill holds per product from the ledger, inside the caller's transaction. */
export async function readBillStockEffect(tx: Prisma.TransactionClient, kind: BillKind, businessId: string, id: string) {
  const rows = await tx.inventoryTransaction.findMany({ where: { businessId, note: { in: billStockNotes(kind, id) } }, select: { productId: true, quantity: true, pieceCount: true } });
  return { stock: billStockEffect(kind, rows), pieces: billPieceEffect(kind, rows) };
}

export type BillEditInput = { requestId: string; reason: string; refundMethod?: PaymentMethod; expectedRefund?: string; editedAt?: string };

export type BillEditPlan = {
  /** The bill's revision when it was priced; the edit is refused if it changed since. */
  revision: number;
  total: Prisma.Decimal;
  /** Stock each product needs after the edit (taken by a sale, added by a purchase), in ledger units. */
  stock: Map<string, Prisma.Decimal>;
  /** Pieces each aluminium section needs after the edit. */
  pieces?: Map<string, number>;
  productNames: Map<string, string>;
  /** Replaces the bill's lines and updates its totals together with the edit fields given. */
  write: (tx: Prisma.TransactionClient, fields: { revision: number; editedAt: Date; editedByUserId: string; editReason: string; editRequestId: string; amountPaid?: Prisma.Decimal }) => Promise<void>;
};

/**
 * Edits the items of a completed sale or purchase in one transaction. The bill
 * row is locked (as payments, returns and cancelling do), so nothing can
 * change it in between; the bill must still be at the revision it was priced
 * at, and when the client sends the refund it showed (expectedRefund), the
 * refund worked out from the locked amount paid must match it: a payment
 * recorded while the form was open does not change the revision, so this is
 * what stops an edit from refunding money the person never saw. Stock moves
 * by the difference between what the bill holds and what its new lines need (refused when it is short), the lines and totals are
 * replaced, money paid above the new total is refunded, and the revision goes
 * up with who edited it, when and why. The same requestId edits only once:
 * a retry returns without changing anything. Lock order: bill row, then stock
 * rows in product order, as cancelling does.
 */
export async function applyBillEdit(prisma: PrismaService, inventory: InventoryService, kind: BillKind, businessId: string, userId: string, id: string, input: BillEditInput, plan: BillEditPlan): Promise<void> {
  const reason = input.reason.trim();
  if (!reason) throw new BadRequestException('Enter why this bill is edited.');
  const table = kind === 'sale' ? 'sales' : 'purchases';
  await prisma.$transaction(async (tx) => {
    const [bill] = await tx.$queryRaw<{ status: string; revision: number; amountPaid: Prisma.Decimal | null; returnedTotal: Prisma.Decimal; editRequestId: string | null; billDate: Date }[]>(
      Prisma.sql`SELECT status, revision, "amountPaid", "returnedTotal", "editRequestId", ${Prisma.raw(kind === 'sale' ? '"saleDate"' : '"purchaseDate"')} AS "billDate" FROM ${Prisma.raw(table)} WHERE id = ${id} AND "businessId" = ${businessId} FOR UPDATE`,
    );
    if (!bill) throw new NotFoundException(kind === 'sale' ? 'Sale not found.' : 'Purchase not found.');
    if (bill.editRequestId === input.requestId) return;
    const returnCount = kind === 'sale' ? await tx.saleReturn.count({ where: { saleId: id } }) : await tx.purchaseReturn.count({ where: { purchaseId: id } });
    const blocked = billEditBlockReason({ status: bill.status, returnedTotal: bill.returnedTotal.toFixed(), returnCount });
    if (blocked) throw new ConflictException(blocked);
    const editedAt = actionTime(input.editedAt, bill.billDate, 'Edit');
    if (bill.revision !== plan.revision) throw new ConflictException('This bill was changed while you were editing it. Reload it and try again.');
    const settlement = billEditSettlement({ amountPaid: bill.amountPaid?.toFixed() ?? null, total: plan.total.toFixed(2) });
    const refund = new Prisma.Decimal(settlement.refund);
    if (input.expectedRefund !== undefined && !refund.equals(input.expectedRefund)) throw new ConflictException('A payment was recorded on this bill while you were editing it. Reload it, check the refund and save again.');

    const current = await readBillStockEffect(tx, kind, businessId, id);
    for (const movement of stockEditMovements(current.stock, plan.stock, { current: current.pieces, next: plan.pieces ?? new Map() })) {
      const product = await tx.product.findUniqueOrThrow({ where: { id: movement.productId }, select: { name: true, piecesPerUnit: true } });
      const more = movement.direction === 'more';
      try {
        await inventory.applyMovement(
          {
            businessId,
            productId: movement.productId,
            type: kind === 'sale' ? (more ? InventoryTransactionType.SALE : InventoryTransactionType.RETURN_IN) : more ? InventoryTransactionType.PURCHASE : InventoryTransactionType.RETURN_OUT,
            // Ledger units: pieces for grouped products.
            quantity: movement.quantity.toFixed(),
            pieceDelta: movement.pieces === undefined ? undefined : kind === 'sale' ? -movement.pieces : movement.pieces,
            unit: product.piecesPerUnit ? 'PIECE' : undefined,
            note: more ? `${kind === 'sale' ? 'Sale' : 'Purchase'} ${id}` : `Edited ${kind} ${id}`,
            userId,
          },
          tx,
        );
      } catch (error) {
        if (error instanceof InsufficientStockException) {
          const name = plan.productNames.get(movement.productId) ?? product.name;
          throw new ConflictException(kind === 'sale' ? `Not enough ${name} in stock for this change.` : `Not enough ${name} in stock to take off this purchase: it has already been sold or used.`);
        }
        throw error;
      }
    }

    const revision = bill.revision + 1;
    if (refund.gt(0)) {
      const link = kind === 'sale' ? { saleId: id } : { purchaseId: id };
      const last = await tx.transactionPayment.findFirst({ where: { ...link, kind: 'PAYMENT' }, orderBy: { paidAt: 'desc' }, select: { method: true } });
      await tx.transactionPayment.create({ data: { ...link, businessId, requestId: `edit_${id}_${revision}`, amount: refund, method: input.refundMethod ?? last?.method ?? PaymentMethod.CASH, kind: 'REFUND', paidAt: editedAt, createdByUserId: userId } });
    }
    await recordActivity(tx, async () => {
      const before = await billHeading(tx, kind, id);
      return { businessId, actorId: userId, action: `${kind === 'sale' ? 'SALE' : 'PURCHASE'}_ITEMS_EDITED`, entityType: kind, entityId: id, summary: `${before.number} · ${money(before.total)} → ${money(plan.total)} · ${before.party} · reason: ${reason}` };
    });
    await plan.write(tx, { revision, editedAt, editedByUserId: userId, editReason: reason, editRequestId: input.requestId, ...(refund.gt(0) ? { amountPaid: new Prisma.Decimal(settlement.amountPaid!) } : {}) });
  });
}