import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { InventoryTransactionType, PaymentMethod, Prisma } from '@prisma/client';
import { lineSectionError, NOTHING_RETURNED, piecesAndFeet, returnSectionsError, sectionFeet, SECTIONS_ON_FINISH_ONLY_MESSAGE, returnLineAmounts, returnQuantityError, returnSettlement, sumAmounts, sumQuantities, type ReturnedSoFar } from '@invento/shared';
import type { InventoryService } from '../inventory/inventory.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { allocateDocumentNumber, assertNotFutureDated } from './document-numbers.js';
import { billHeading, recordActivity } from '../activity/activity-log.js';
import { money } from '../activity/activity-summary.js';
import type { CreateReturnDto } from './dto/transaction-finance.dto.js';
import { InsufficientStockException } from '../inventory/inventory.errors.js';
import { assertNoSectionLines, sectionRows, sectionsInclude, type PricedSection, type SectionInput } from './bill-sections.js';

export type ReturnKind = 'sale' | 'purchase';

const indiaDay = (date: Date) => new Date(date.getTime() + 19_800_000).toISOString().slice(0, 10);

/** A bill line with what earlier returns took from it. Stock is in ledger units (pieces for grouped products). */
export type ReturnableBillLine = {
  id: string;
  productId: string;
  productName: string;
  productUnit: string;
  piecesPerUnit: number | null;
  quantity: string;
  lineTotal: string;
  discountAmount?: string;
  taxAmount: string;
  gstRate: string;
  /** Stock the line moved; null when it is not known (an older line sold with a selling option). */
  stockQuantity: string | null;
  /** A line of an aluminium finish: its section rows, and the feet of them earlier returns took back. */
  sections?: { productId: string; name: string; lengthFeet: string; stockFeet: string }[];
  returnedSections?: { productId: string; stockFeet: string }[];
  returned: ReturnedSoFar;
};

export type PlannedReturnLine = { line: ReturnableBillLine; quantity: string; stockQuantity: string; sections: PricedSection[]; lineTotal: string; discountAmount: string; taxAmount: string };

const thousandths = (value: string) => {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0').slice(0, 3));
};
const fromThousandths = (value: bigint) => `${value / 1000n}.${String(value % 1000n).padStart(3, '0')}`;

/**
 * Works out a return: for each requested line the quantity is checked against
 * what is left, the amounts are reversed in proportion (shared helper), and
 * the stock to put back is the same share of the stock the line moved. That
 * share must be exact: whole pieces for products counted in pieces.
 */
export function planReturn(lines: ReturnableBillLine[], requested: { itemId: string; quantity: string; sections?: SectionInput[] }[]) {
  if (requested.length === 0) throw new BadRequestException('Choose at least one item to return.');
  const byId = new Map(lines.map((line) => [line.id, line]));
  const seen = new Set<string>();
  const planned: PlannedReturnLine[] = requested.map(({ itemId, quantity, sections: given }) => {
    const line = byId.get(itemId);
    if (!line) throw new BadRequestException('A returned item is not on this bill.');
    if (seen.has(itemId)) throw new BadRequestException('Each item can appear only once in a return.');
    seen.add(itemId);
    const invalid = returnQuantityError(line.quantity, line.returned.quantity, quantity);
    if (invalid) throw new BadRequestException(`${line.productName}: ${invalid}`);
    if (line.stockQuantity === null) throw new ConflictException(`${line.productName} on this older bill cannot be returned here. Adjust its stock in Inventory instead.`);

    // The running share of the line's stock for everything returned so far, less what earlier returns put back.
    const sold = thousandths(line.quantity);
    const stock = thousandths(line.stockQuantity);
    const running = (returned: bigint) => (returned === sold ? stock : (stock * returned) / sold);
    const exact = (returned: bigint) => returned === sold || (stock * returned) % sold === 0n;
    const before = thousandths(line.returned.quantity);
    const after = before + thousandths(quantity);
    const wholePieces = line.piecesPerUnit != null || line.productUnit === 'PIECE';
    if (!exact(after) || !exact(before) || (wholePieces && running(after) % 1000n !== 0n)) {
      throw new BadRequestException(wholePieces ? `${line.productName} must be returned in whole pieces.` : `${line.productName}: this quantity cannot be returned exactly. Return whole selling units.`);
    }
    const stockQuantity = running(after) - running(before);
    if (stockQuantity <= 0n) throw new BadRequestException(`${line.productName}: this quantity is too small to return.`);
    const sections = returnedSections(line, given, after === sold);
    return { line, quantity, stockQuantity: fromThousandths(stockQuantity), sections, ...returnLineAmounts(line, line.returned, quantity) };
  });
  const subtotal = sumAmounts(planned.map((entry) => entry.lineTotal));
  const discountTotal = sumAmounts(planned.map((entry) => entry.discountAmount));
  const taxTotal = sumAmounts(planned.map((entry) => entry.taxAmount));
  const total = sumAmounts([subtotal, `-${discountTotal}`, taxTotal]);
  return { lines: planned, subtotal, discountTotal, taxTotal, total };
}

/**
 * The section rows that come back with a return line of an aluminium finish: as given, each within
 * what its section still has on the line; or, when the whole line comes back and none are given, all that is left.
 */
function returnedSections(line: ReturnableBillLine, given: SectionInput[] | undefined, wholeLine: boolean): PricedSection[] {
  if (!line.sections) {
    if (given?.length) throw new BadRequestException(`${line.productName}: ${SECTIONS_ON_FINISH_ONLY_MESSAGE}`);
    return [];
  }
  const sold = line.sections;
  const returned = line.returnedSections ?? [];
  const lengthOf = (productId: string) => sold.find((row) => row.productId === productId)?.lengthFeet ?? null;
  const priced = (productId: string, pieces: number, feet: string | number): PricedSection => {
    const lengthFeet = lengthOf(productId);
    return { productId, pieces, feet: new Prisma.Decimal(feet), lengthFeet: new Prisma.Decimal(lengthFeet ?? 0), stockFeet: new Prisma.Decimal(sectionFeet(pieces, feet, lengthFeet)) };
  };
  if (given === undefined) {
    if (!wholeLine) return [];
    const left = new Map<string, Prisma.Decimal>();
    for (const row of sold) left.set(row.productId, (left.get(row.productId) ?? new Prisma.Decimal(0)).plus(row.stockFeet));
    for (const row of returned) left.set(row.productId, (left.get(row.productId) ?? new Prisma.Decimal(0)).minus(row.stockFeet));
    return [...left].filter(([, feet]) => feet.gt(0)).map(([productId, feet]) => {
      const rest = piecesAndFeet(feet.toFixed(), lengthOf(productId));
      return priced(productId, rest.pieces, rest.feet);
    });
  }
  for (const row of given) {
    const invalid = lineSectionError({ ...row, lengthFeet: undefined });
    if (invalid) throw new BadRequestException(`${line.productName}: ${invalid}`);
  }
  const rows = given.filter((row) => lengthOf(row.productId) === null || row.pieces || Number(row.feet ?? 0)).map((row) => priced(row.productId, row.pieces ?? 0, row.feet ?? 0));
  const problem = returnSectionsError(sold, returned, rows.map((row) => ({ productId: row.productId, pieces: row.pieces, feet: row.feet.toFixed(), stockFeet: row.stockFeet.toNumber() })));
  if (problem) throw new BadRequestException(`${line.productName}: ${problem}`);
  return rows;
}

/** What earlier return lines took back from one bill line. */
export function returnedSoFar(items: { quantity: Prisma.Decimal; lineTotal: Prisma.Decimal; discountAmount?: Prisma.Decimal; taxAmount: Prisma.Decimal }[]): ReturnedSoFar {
  if (items.length === 0) return NOTHING_RETURNED;
  return {
    quantity: sumQuantities(items.map((item) => item.quantity.toFixed())),
    lineTotal: sumAmounts(items.map((item) => item.lineTotal.toFixed())),
    discountAmount: sumAmounts(items.map((item) => item.discountAmount?.toFixed() ?? '0')),
    taxAmount: sumAmounts(items.map((item) => item.taxAmount.toFixed())),
  };
}

type SectionRow = { productId: string; stockFeet: Prisma.Decimal; product?: { name: string; section: string | null } };
type ItemWithReturns = object & { sections?: SectionRow[]; returnItems?: { quantity: Prisma.Decimal; sections?: { productId: string; stockFeet: Prisma.Decimal }[] }[] };
/** A section row as a bill shows it: named, with the feet of it that came back. */
const shownSection = <R extends SectionRow>({ product, ...row }: R, returnItems: NonNullable<ItemWithReturns['returnItems']>) => ({
  ...row,
  name: product?.section ?? product?.name ?? '',
  returnedFeet: returnItems.flatMap((entry) => entry.sections ?? []).filter((entry) => entry.productId === row.productId).reduce((sum, entry) => sum.plus(entry.stockFeet), new Prisma.Decimal(0)),
});
/** Names the section rows of return lines. */
const shownReturn = <N extends { items: { sections?: SectionRow[] }[] }>(note: N) => ({ ...note, items: note.items.map((item) => (item.sections ? { ...item, sections: item.sections.map(({ product, ...row }) => ({ ...row, name: product?.section ?? product?.name ?? '' })) } : item)) });

/**
 * Adds the net amount and each line's returned quantity to a bill read with
 * its lines' return items, and names the section rows of aluminium lines.
 * The bill itself never changes when goods are returned.
 */
export function withReturns<T extends { total: Prisma.Decimal; returnedTotal: Prisma.Decimal; items: ItemWithReturns[]; returns?: { items: { sections?: SectionRow[] }[] }[] }>(bill: T): Omit<T, 'items'> & { netTotal: Prisma.Decimal; items: Array<Omit<T['items'][number], 'returnItems'> & { returnedQuantity: Prisma.Decimal }> } {
  return {
    ...bill,
    netTotal: bill.total.minus(bill.returnedTotal),
    ...(bill.returns ? { returns: bill.returns.map(shownReturn) as T['returns'] } : {}),
    items: bill.items.map(({ returnItems = [], ...item }) => ({
      ...item,
      returnedQuantity: returnItems.reduce((sum, entry) => sum.plus(entry.quantity), new Prisma.Decimal(0)),
      ...(item.sections ? { sections: item.sections.map((row) => shownSection(row, returnItems)) } : {}),
    })) as Array<Omit<T['items'][number], 'returnItems'> & { returnedQuantity: Prisma.Decimal }>,
  };
}

/** Prisma include for a bill with its returns, so withReturns can add the returned quantities. */
export const billReturnsInclude = { returns: { include: { items: { include: sectionsInclude } }, orderBy: { returnDate: 'asc' as const } } };
/** What a bill line needs of its return items for withReturns. */
export const returnItemsSelect = { returnItems: { select: { quantity: true, sections: { select: { productId: true, stockFeet: true } } } } } as const;

/**
 * Records a sales return (credit note) or purchase return (debit note) in one
 * transaction: the bill row is locked, the lines are checked against what is
 * left, the note is numbered in its own series, stock comes back (RETURN_IN)
 * or goes out (RETURN_OUT, refused when it is no longer there), and the value
 * first reduces what is still owed on the bill and the rest is refunded.
 * A retried request (same requestId) returns without changing anything.
 * Lock order: bill row, then the note's counter, then stock rows; sales take
 * stock rows before their own (different) counter, so no cycle can form.
 */
export async function recordReturn(prisma: PrismaService, inventory: InventoryService, kind: ReturnKind, businessId: string, userId: string, billId: string, input: CreateReturnDto): Promise<void> {
  const reason = input.reason?.trim() || null;
  const returnDate = input.returnDate === undefined ? new Date() : new Date(input.returnDate);
  if (input.returnDate !== undefined) assertNotFutureDated(returnDate, 'Return');
  const notFound = kind === 'sale' ? 'Sale not found.' : 'Purchase not found.';
  const existing = async (client: Prisma.TransactionClient | PrismaService) => {
    const where = { businessId_requestId: { businessId, requestId: input.requestId } };
    const found = kind === 'sale' ? await client.saleReturn.findUnique({ where, select: { saleId: true } }).then((row) => row && row.saleId) : await client.purchaseReturn.findUnique({ where, select: { purchaseId: true } }).then((row) => row && row.purchaseId);
    if (found && found !== billId) throw new ConflictException('This return request has already been used.');
    return !!found;
  };
  try {
    await prisma.$transaction(async (tx) => {
      const [bill] = await tx.$queryRaw<{ status: string; total: Prisma.Decimal; amountPaid: Prisma.Decimal | null; returnedTotal: Prisma.Decimal; billDate: Date }[]>(
        Prisma.sql`SELECT status, total, "amountPaid", "returnedTotal", ${Prisma.raw(kind === 'sale' ? '"saleDate"' : '"purchaseDate"')} AS "billDate" FROM ${Prisma.raw(kind === 'sale' ? 'sales' : 'purchases')} WHERE id = ${billId} AND "businessId" = ${businessId} FOR UPDATE`,
      );
      if (!bill) throw new NotFoundException(notFound);
      if (await existing(tx)) return;
      if (bill.status === 'CANCELLED') throw new ConflictException('A cancelled bill cannot be returned.');
      if (bill.status !== 'COMPLETED') throw new ConflictException('Only a completed bill can be returned.');
      if (input.returnDate !== undefined && indiaDay(returnDate) < indiaDay(bill.billDate)) throw new BadRequestException('The return date cannot be before the bill date.');

      await assertNoSectionLines(tx, kind, billId);
      const product = { select: { name: true, unit: true, piecesPerUnit: true, finishId: true } };
      const sectionRowsOf = { sections: { include: { product: { select: { name: true, section: true } } } }, returnItems: { include: { sections: true } } } as const;
      const sectionsOf = (item: { sections: { productId: string; lengthFeet: Prisma.Decimal; stockFeet: Prisma.Decimal; product: { name: string; section: string | null } }[]; returnItems: { sections: { productId: string; stockFeet: Prisma.Decimal }[] }[] }, finish: boolean) => (finish ? { sections: item.sections.map((row) => ({ productId: row.productId, name: row.product.section ?? row.product.name, lengthFeet: row.lengthFeet.toFixed(), stockFeet: row.stockFeet.toFixed() })), returnedSections: item.returnItems.flatMap((entry) => entry.sections).map((row) => ({ productId: row.productId, stockFeet: row.stockFeet.toFixed() })) } : {});
      const lines: ReturnableBillLine[] = kind === 'sale'
        ? (await tx.saleItem.findMany({ where: { saleId: billId }, include: { product, ...sectionRowsOf } })).map((item) => ({
            id: item.id, productId: item.productId, productName: item.product.name, productUnit: item.product.unit, piecesPerUnit: item.product.piecesPerUnit,
            quantity: item.quantity.toFixed(), lineTotal: item.lineTotal.toFixed(), discountAmount: item.discountAmount.toFixed(), taxAmount: item.taxAmount.toFixed(), gstRate: item.gstRate.toFixed(),
            stockQuantity: item.stockQuantity?.toFixed() ?? null, ...sectionsOf(item, !!item.product.finishId), returned: returnedSoFar(item.returnItems),
          }))
        : (await tx.purchaseItem.findMany({ where: { purchaseId: billId }, include: { product, ...sectionRowsOf } })).map((item) => ({
            id: item.id, productId: item.productId, productName: item.product.name, productUnit: item.product.unit, piecesPerUnit: item.product.piecesPerUnit,
            quantity: item.quantity.toFixed(), lineTotal: item.lineTotal.toFixed(), taxAmount: item.taxAmount.toFixed(), gstRate: item.gstRate.toFixed(),
            // A purchase line is bought in the product's unit; the ledger keeps grouped products in pieces.
            stockQuantity: item.quantity.times(item.product.piecesPerUnit ?? 1).toFixed(), ...sectionsOf(item, !!item.product.finishId), returned: returnedSoFar(item.returnItems),
          }));
      const plan = planReturn(lines, input.items);

      const settlement = returnSettlement({ netTotal: bill.total.minus(bill.returnedTotal).toFixed(), amountPaid: bill.amountPaid?.toFixed() ?? null, returnTotal: plan.total });
      const refund = new Prisma.Decimal(settlement.refund);
      const link = kind === 'sale' ? { saleId: billId } : { purchaseId: billId };
      let refundMethod: PaymentMethod | null = null;
      if (refund.gt(0)) {
        const last = await tx.transactionPayment.findFirst({ where: { ...link, kind: 'PAYMENT' }, orderBy: { paidAt: 'desc' }, select: { method: true } });
        refundMethod = input.refundMethod ?? last?.method ?? PaymentMethod.CASH;
      }

      const number = await allocateDocumentNumber(tx, businessId, kind === 'sale' ? 'CREDIT_NOTE' : 'DEBIT_NOTE', returnDate);
      const header = { businessId, ...number, returnDate, subtotal: plan.subtotal, taxTotal: plan.taxTotal, total: plan.total, refundAmount: refund, refundMethod, reason, requestId: input.requestId, createdByUserId: userId };
      const created = kind === 'sale'
        ? await tx.saleReturn.create({ data: { ...header, saleId: billId, discountTotal: plan.discountTotal, items: { create: plan.lines.map((entry) => ({ saleItemId: entry.line.id, productId: entry.line.productId, quantity: entry.quantity, ...sectionRows(entry.sections), stockQuantity: entry.stockQuantity, lineTotal: entry.lineTotal, discountAmount: entry.discountAmount, gstRate: entry.line.gstRate, taxAmount: entry.taxAmount })) } } })
        : await tx.purchaseReturn.create({ data: { ...header, purchaseId: billId, items: { create: plan.lines.map((entry) => ({ purchaseItemId: entry.line.id, productId: entry.line.productId, quantity: entry.quantity, ...sectionRows(entry.sections), lineTotal: entry.lineTotal, gstRate: entry.line.gstRate, taxAmount: entry.taxAmount })) } } });

      // Stable product order, as sales and purchases lock stock rows: each line's product, and each section row's.
      const feet = new Map<string, Prisma.Decimal>();
      for (const entry of plan.lines) for (const row of entry.sections) feet.set(row.productId, (feet.get(row.productId) ?? new Prisma.Decimal(0)).plus(row.stockFeet));
      const movements = [
        ...plan.lines.map((entry) => ({ productId: entry.line.productId, name: entry.line.productName, quantity: entry.stockQuantity, unit: entry.line.piecesPerUnit ? 'PIECE' : undefined })),
        ...[...feet].filter(([, quantity]) => !quantity.isZero()).map(([productId, quantity]) => ({ productId, name: '', quantity: quantity.toFixed(), unit: undefined })),
      ].sort((a, b) => a.productId.localeCompare(b.productId));
      for (const movement of movements) {
        try {
          await inventory.applyMovement(
            {
              businessId,
              productId: movement.productId,
              type: kind === 'sale' ? InventoryTransactionType.RETURN_IN : InventoryTransactionType.RETURN_OUT,
              quantity: movement.quantity,
              unit: movement.unit,
              note: `${kind === 'sale' ? 'Credit note' : 'Debit note'} ${number.documentNumber}`,
              userId,
            },
            tx,
          );
        } catch (error) {
          if (kind === 'purchase' && error instanceof InsufficientStockException) {
            throw new ConflictException(`Not enough ${movement.name} in stock to return: it has already been sold or used.`);
          }
          throw error;
        }
      }

      if (refund.gt(0)) await tx.transactionPayment.create({ data: { ...link, businessId, requestId: `return_${created.id}`, amount: refund, method: refundMethod!, kind: 'REFUND', paidAt: returnDate, createdByUserId: userId } });
      const totals = { returnedTotal: bill.returnedTotal.plus(plan.total), ...(bill.amountPaid !== null && refund.gt(0) ? { amountPaid: bill.amountPaid.minus(refund) } : {}) };
      if (kind === 'sale') await tx.sale.update({ where: { id: billId }, data: totals });
      else await tx.purchase.update({ where: { id: billId }, data: totals });
      await recordActivity(tx, async () => {
        const heading = await billHeading(tx, kind, billId);
        return { businessId, actorId: userId, action: `${kind === 'sale' ? 'SALE' : 'PURCHASE'}_RETURNED`, entityType: kind, entityId: billId, summary: `${number.documentNumber} against ${heading.number} · ${money(plan.total)} · ${heading.party}` };
      });
    });
  } catch (error) {
    // Two copies of one request raced: the loser finds the winner's return.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && (await existing(prisma))) return;
    throw error;
  }
}
