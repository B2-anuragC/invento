import { FilesService, type StoredAttachment } from '../files/files.service.js';
import {
  taxFor,
  paidAmount,
  dueDateFor,
  recordTransactionPayment,
} from '../common/transaction-accounting.js';
import type { CancelTransactionDto, CreateReturnDto, RecordPaymentDto } from '../common/dto/transaction-finance.dto.js';
import { cancelTransaction } from '../common/cancellation.js';
import { billReturnsInclude, recordReturn, withReturns, returnItemsSelect } from '../common/returns.js';
import { addSectionStock, assertNoSectionLines, priceLineSections, requestedSections, sectionMovements, sectionRows, sectionsInclude, type PricedSection, type BundleInput, type SectionInput } from '../common/bill-sections.js';
import { allocateDocumentNumber, assertNotFutureDated, assertSameFinancialYear } from '../common/document-numbers.js';
import { requireBusinessPermission } from '../auth/business-access.js';
import { inTransaction, recordActivity } from '../activity/activity-log.js';
import { billNumber, billSummary, BILL_FIELDS, changedFields, changedText } from '../activity/activity-summary.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  InventoryTransactionType,
  PaymentMethod,
  Prisma,
  ProductStatus,
  SupplierStatus,
} from '@prisma/client';
import { billEditBlockReason, chargesGst, lineGstRate } from '@invento/shared';
import { applyBillEdit } from '../common/bill-edits.js';
import type { EditPurchaseItemsDto } from './dto/purchase.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { pageAfter } from '../common/list-page.js';

type PurchaseItemInput = {
  productId: string;
  quantity: string;
  /** A line of an aluminium finish: the sections it is made of, with pieces and/or cut feet and their full length. */
  sections?: SectionInput[];
  /** The same line weighed in bundles, each with its sections; then `sections` is left out and the quantity is their total. */
  bundles?: BundleInput[];
  purchasePrice: string;
};

type CreatePurchaseInput = {
  /** Set by bulk import: record the bill as paid in full whatever its total turns out to be. */
  payInFull?: boolean;
  expectedTotal?: string;
  attachment?: {
    name: string;
    mimeType: string;
    base64?: string;
    url?: string;
    thumbnailUrl?: string;
  };
  amountPaid?: string;
  dueDate?: string;
  requestId?: string;
  paymentMethod?: PaymentMethod;
  supplierId: string;
  invoiceNumber?: string;
  purchaseDate: string;
  note?: string;
  chargeGst?: boolean;
  items: PurchaseItemInput[];
};

type UpdatePurchaseInput = {
  invoiceNumber?: string;
  purchaseDate?: string;
  note?: string;
};

type PriceSensitivePurchase = {
  attachment?: unknown;
  subtotal?: unknown;
  taxTotal?: unknown;
  amountPaid?: unknown;
  payments?: unknown;
  returnedTotal?: unknown;
  netTotal?: unknown;
  returns?: Array<Record<string, unknown> & { items: Array<Record<string, unknown>> }>;
  total: unknown;
  items: Array<{
    purchasePrice: unknown;
    lineTotal: unknown;
    taxAmount?: unknown;
  }>;
};

type RedactedPurchase<T extends PriceSensitivePurchase> = Omit<
  T,
  | 'total'
  | 'items'
  | 'subtotal'
  | 'taxTotal'
  | 'amountPaid'
  | 'payments'
  | 'attachment'
  | 'returnedTotal'
  | 'netTotal'
  | 'returns'
> & {
  total?: never;
  returns?: Array<Record<string, unknown>>;
  items: Array<
    Omit<T['items'][number], 'purchasePrice' | 'lineTotal' | 'taxAmount'>
  >;
};

function withoutPurchaseCost<
  T extends { purchasePrice: unknown; lineTotal: unknown; taxAmount?: unknown },
>(item: T): Omit<T, 'purchasePrice' | 'lineTotal' | 'taxAmount'> {
  const {
    purchasePrice: _purchasePrice,
    lineTotal: _lineTotal,
    taxAmount: _taxAmount,
    ...visibleItem
  } = item;
  return visibleItem;
}

// A purchase as returned after it is written: lines with what was returned of them, and its debit notes.
const purchaseInclude = { items: { include: { ...returnItemsSelect, ...sectionsInclude } }, payments: true, supplier: true, ...billReturnsInclude } satisfies Prisma.PurchaseInclude;

type PricedPurchaseLine = { productId: string; sections: PricedSection[]; bundles?: Prisma.InputJsonValue; quantity: Prisma.Decimal; purchasePrice: Prisma.Decimal; lineTotal: Prisma.Decimal; gstRate: Prisma.Decimal; taxAmount: Prisma.Decimal };
const purchaseItemData = (purchaseId: string, line: PricedPurchaseLine) => ({ purchaseId, productId: line.productId, quantity: line.quantity, ...(line.bundles ? { bundles: line.bundles } : {}), ...sectionRows(line.sections), purchasePrice: line.purchasePrice, lineTotal: line.lineTotal, gstRate: line.gstRate, taxAmount: line.taxAmount });

@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly files?: FilesService,
  ) {}

  async create(userId: string, businessId: string, input: CreatePurchaseInput) {
    const membership = await requireBusinessPermission(
      this.prisma,
      userId,
      businessId,
      'purchases.create',
    );
    if (input.requestId) {
      const existing = await this.prisma.purchase.findUnique({
        where: {
          businessId_requestId: { businessId, requestId: input.requestId },
        },
        include: purchaseInclude,
      });
      if (existing)
        return (
          await this.applyPriceVisibility(businessId, membership, [withReturns(existing)])
        )[0];
    }

    let attachment: StoredAttachment | undefined;
    if (input.attachment) {
      const file = input.attachment;
      if (file.base64)
        attachment = await this.files!.store(
          businessId,
          { name: file.name, mimeType: file.mimeType, base64: file.base64 },
          'purchase',
        );
      else if (file.url)
        attachment = await this.files!.reference(
          businessId,
          file.url,
          'purchase',
        );
      else
        throw new BadRequestException(
          'Upload the purchase attachment before saving.',
        );
    }
    const supplier = await this.prisma.supplier.findFirst({
      where: { id: input.supplierId, businessId },
    });
    if (!supplier) throw new NotFoundException('Supplier not found.');
    if (supplier.status !== SupplierStatus.ACTIVE)
      throw new ConflictException('Supplier is not active.');

    const chargeGst = chargesGst(input.chargeGst);
    const { lines, subtotal, taxTotal, total } = await this.pricePurchase(
      businessId,
      supplier,
      input,
      chargeGst,
    );
    const purchaseDate = new Date(input.purchaseDate);
    if (Number.isNaN(purchaseDate.getTime()))
      throw new BadRequestException('Invalid purchase date.');
    assertNotFutureDated(purchaseDate, 'Purchase');

    const amountPaid = input.payInFull ? total : paidAmount(input.amountPaid, total);
    const dueDate = dueDateFor(input.dueDate, purchaseDate);
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const purchase = await tx.purchase.create({
          data: {
            businessId,
            supplierId: input.supplierId,
            invoiceNumber: input.invoiceNumber,
            purchaseDate,
            total,
            subtotal,
            taxTotal,
            chargeGst,
            amountPaid,
            dueDate,
            requestId: input.requestId,
            note: input.note,
            attachment: attachment ? { ...attachment } : undefined,
            createdByUserId: userId,
          },
        });

        for (const line of lines) await tx.purchaseItem.create({ data: purchaseItemData(purchase.id, line) });

        // Every product a line or a section row moves, in id order (stock lock order).
        const movements = [
          ...lines.map((line) => ({ productId: line.productId, quantity: line.quantity })),
          ...sectionMovements(lines),
        ].sort((a, b) => a.productId.localeCompare(b.productId));
        for (const movement of movements)
          await this.inventory.applyMovement({ businessId, ...movement, type: InventoryTransactionType.PURCHASE, note: `Purchase ${purchase.id}`, userId }, tx);

        // Numbered last, after the stock locks (see SalesService.create).
        await tx.purchase.update({
          where: { id: purchase.id },
          data: await allocateDocumentNumber(tx, businessId, 'PURCHASE', purchaseDate),
        });

        if (amountPaid?.gt(0))
          await tx.transactionPayment.create({
            data: {
              businessId,
              purchaseId: purchase.id,
              requestId: `initial_${purchase.id}`,
              amount: amountPaid,
              method: input.paymentMethod ?? PaymentMethod.CASH,
              createdByUserId: userId,
            },
          });
        const saved = await tx.purchase.findUniqueOrThrow({
          where: { id: purchase.id },
          include: purchaseInclude,
        });
        await recordActivity(tx, () => ({ businessId, actorId: userId, action: 'PURCHASE_CREATED', entityType: 'purchase', entityId: purchase.id, summary: billSummary(saved, supplier.name) }));
        return saved;
      });
      return (
        await this.applyPriceVisibility(businessId, membership, [withReturns(created)])
      )[0];
    } catch (error) {
      if (
        input.requestId &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.purchase.findUnique({
          where: {
            businessId_requestId: { businessId, requestId: input.requestId },
          },
          include: purchaseInclude,
        });
        if (existing)
          return (
            await this.applyPriceVisibility(businessId, membership, [withReturns(existing)])
          )[0];
      }
      throw error;
    }
  }

  /**
   * Works out a purchase's lines and totals from the items and GST choice.
   * Creating a purchase and editing its items both use this, so an edited
   * bill is priced exactly like a new one.
   */
  private async pricePurchase(
    businessId: string,
    supplier: { categories: string[] | null; productIds: string[] | null },
    input: { items: PurchaseItemInput[]; expectedTotal?: string },
    chargeGst: boolean,
    keepProductIds?: Set<string>,
  ) {
    if (input.items.length === 0)
      throw new BadRequestException('At least one purchase item is required.');

    const seen = new Set<string>();
    const lines = input.items.map((item) => {
      if (seen.has(item.productId))
        throw new BadRequestException('Duplicate product in purchase items.');
      seen.add(item.productId);
      if (
        !/^\d{1,9}(?:\.\d{1,3})?$/.test(item.quantity) ||
        !/^\d{1,10}(?:\.\d{1,2})?$/.test(item.purchasePrice)
      ) {
        throw new BadRequestException(
          'Invalid purchase quantity or price precision.',
        );
      }

      const quantity = new Prisma.Decimal(item.quantity);
      const purchasePrice = new Prisma.Decimal(item.purchasePrice);
      if (quantity.lessThanOrEqualTo(0))
        throw new BadRequestException(
          'Purchase item quantity must be greater than zero.',
        );
      if (purchasePrice.lessThanOrEqualTo(0))
        throw new BadRequestException(
          'Purchase item price must be greater than zero.',
        );

      return {
        productId: item.productId,
        sections: [] as PricedSection[],
        quantity,
        purchasePrice,
        gstRate: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        lineTotal: quantity
          .times(purchasePrice)
          .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
      };
    });

    const products = await this.prisma.product.findMany({
      where: { businessId, id: { in: lines.map((line) => line.productId) } },
    });
    if (supplier.categories?.length || supplier.productIds?.length) {
      for (const product of products)
        if (
          !keepProductIds?.has(product.id) &&
          !supplier.productIds?.includes(product.id) &&
          !(product.category && supplier.categories?.includes(product.category)) &&
          // A supplier given some aluminium sections supplies their finish.
          !(product.finishId && input.items.some((item) => item.productId === product.id && requestedSections(item).some((row) => supplier.productIds?.includes(row.productId))))
        )
          throw new BadRequestException(
            "This product is not assigned to the selected supplier. Update the supplier's product list (People in the app, or Suppliers on the web).",
          );
    }
    const productsById = new Map(
      products.map((product) => [product.id, product]),
    );
    for (const line of lines) {
      const product = productsById.get(line.productId);
      if (!product)
        throw new NotFoundException(
          `Product ${line.productId} not found in this business.`,
        );
      // An edit may keep a product the shop has stopped buying since; it cannot add one.
      if (product.status !== ProductStatus.ACTIVE && !keepProductIds?.has(product.id))
        throw new ConflictException(`Product ${product.name} is not active.`);
      if (product.unit === 'PIECE' && !line.quantity.isInteger())
        throw new BadRequestException(
          `${product.name} must be purchased in whole pieces.`,
        );
    }

    const sections = await priceLineSections(this.prisma, businessId, input.items, productsById, keepProductIds);
    lines.forEach((line, index) => { Object.assign(line, sections[index]); });

    // Without GST from the supplier, no line carries tax.
    for (const line of lines)
      Object.assign(
        line,
        taxFor(
          line.lineTotal,
          lineGstRate(productsById.get(line.productId)!.gstRate?.toString(), chargeGst),
        ),
      );
    const subtotal = lines.reduce(
      (sum, line) => sum.plus(line.lineTotal),
      new Prisma.Decimal(0),
    );
    const taxTotal = lines.reduce(
      (sum, line) => sum.plus(line.taxAmount),
      new Prisma.Decimal(0),
    );
    const total = lines.reduce(
      (sum, line) => sum.plus(line.lineTotal).plus(line.taxAmount),
      new Prisma.Decimal(0),
    );
    if (
      input.expectedTotal !== undefined &&
      (!/^\d{1,12}(?:\.\d{1,2})?$/.test(input.expectedTotal) ||
        !total.equals(input.expectedTotal))
    )
      throw new ConflictException(
        'Item rates changed the bill total. Review this pending transaction before syncing.',
      );
    if (total.greaterThan('999999999999.99'))
      throw new BadRequestException(
        'Purchase total exceeds the supported amount.',
      );
    return { lines, productsById, subtotal, taxTotal, total };
  }

  /** Cancels a completed purchase: its stock goes out again (refused if already sold), money paid is refunded. */
  async cancel(userId: string, businessId: string, id: string, input: CancelTransactionDto) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'purchases.cancel');
    await cancelTransaction(this.prisma, this.inventory, 'purchase', businessId, userId, id, input);
    return this.get(userId, businessId, id);
  }

  /**
   * Edits the items, quantities, prices and GST choice of a completed purchase,
   * with a reason (owners and admins). The lines are priced exactly as a new
   * purchase's; the number, date and supplier stay. Stock moves by the
   * difference (refused when stock it added has already been sold), money
   * paid above the new total is refunded, and the revision goes up (see
   * applyBillEdit). Purchases with returns or cancelled ones cannot be edited.
   */
  async editItems(userId: string, businessId: string, id: string, input: EditPurchaseItemsDto) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'purchases.edit');
    await requireBusinessPermission(this.prisma, userId, businessId, 'pricing.view');
    const purchase = await this.prisma.purchase.findFirst({ where: { id, businessId }, include: { supplier: true, items: { select: { productId: true, sections: { select: { productId: true } } } }, _count: { select: { returns: true } } } });
    if (!purchase) throw new NotFoundException('Purchase not found.');
    // A retry of an edit that was saved.
    if (purchase.editRequestId === input.requestId) return this.get(userId, businessId, id);
    await assertNoSectionLines(this.prisma, 'purchase', id);
    const blocked = billEditBlockReason({ status: purchase.status, returnedTotal: purchase.returnedTotal.toFixed(), returnCount: purchase._count.returns });
    if (blocked) throw new ConflictException(blocked);
    if (input.revision !== undefined && input.revision !== purchase.revision) throw new ConflictException('This bill was changed while you were editing it. Reload it and try again.');

    const chargeGst = chargesGst(input.chargeGst);
    const { lines, productsById, subtotal, taxTotal, total } = await this.pricePurchase(businessId, purchase.supplier, { items: input.items }, chargeGst, new Set(purchase.items.flatMap((item) => [item.productId, ...item.sections.map((row) => row.productId)])));
    if (input.expectedTotal !== undefined && !total.equals(input.expectedTotal)) throw new ConflictException('Prices changed while you were editing. Review the new total and save again.');

    // A purchase line is bought in the product's unit; the ledger keeps grouped products in pieces.
    const stock = new Map(lines.map((line) => [line.productId, line.quantity.times(productsById.get(line.productId)!.piecesPerUnit ?? 1)]));
    for (const line of lines) addSectionStock(stock, line.sections);
    await applyBillEdit(this.prisma, this.inventory, 'purchase', businessId, userId, id, input, {
      revision: purchase.revision,
      total,
      stock,
      productNames: new Map([...productsById.values()].map((product) => [product.id, product.name])),
      write: async (tx, fields) => {
        await tx.purchaseItem.deleteMany({ where: { purchaseId: id } });
        for (const line of lines) await tx.purchaseItem.create({ data: purchaseItemData(id, line) });
        await tx.purchase.update({ where: { id }, data: { subtotal, taxTotal, total, chargeGst, ...fields } });
      },
    });
    return this.get(userId, businessId, id);
  }

  /** Records a purchase return (debit note): the stock goes back to the supplier (refused if it is no longer here); the value reduces what the shop owes and the rest is refunded. Owners and admins. */
  async createReturn(userId: string, businessId: string, id: string, input: CreateReturnDto) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'purchases.return');
    await recordReturn(this.prisma, this.inventory, 'purchase', businessId, userId, id, input);
    return this.get(userId, businessId, id);
  }

  async recordPayment(
    userId: string,
    businessId: string,
    id: string,
    input: RecordPaymentDto,
  ) {
    await requireBusinessPermission(
      this.prisma,
      userId,
      businessId,
      'purchases.payments',
    );
    await requireBusinessPermission(
      this.prisma,
      userId,
      businessId,
      'pricing.view',
    );
    await recordTransactionPayment(
      this.prisma,
      'purchase',
      businessId,
      userId,
      id,
      input,
    );
    return this.get(userId, businessId, id);
  }

  async list(
    userId: string,
    businessId: string,
    query: { supplierId?: string; search?: string; take?: number; before?: string },
  ) {
    const membership = await requireBusinessPermission(
      this.prisma,
      userId,
      businessId,
      'purchases.view',
    );
    const cursor = query.before
      ? await this.prisma.purchase.findFirst({ where: { id: query.before, businessId }, select: { id: true, purchaseDate: true } })
      : undefined;
    if (query.before && !cursor) return [];
    const purchases = await this.prisma.purchase.findMany({
      where: {
        businessId,
        ...pageAfter('purchaseDate', cursor),
        ...(query.supplierId ? { supplierId: query.supplierId } : {}),
        ...(query.search
          ? {
              OR: [
                { documentNumber: { contains: query.search, mode: 'insensitive' } },
                { invoiceNumber: { contains: query.search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        businessId: true,
        supplierId: true,
        invoiceNumber: true,
        documentNumber: true,
        financialYear: true,
        documentSeq: true,
        purchaseDate: true,
        subtotal: true,
        taxTotal: true,
        chargeGst: true,
        amountPaid: true,
        dueDate: true,
        requestId: true,
        total: true,
        returnedTotal: true,
        status: true,
        cancelledAt: true,
        cancelReason: true,
        revision: true,
        editedAt: true,
        editedByUserId: true,
        editReason: true,
        note: true,
        createdByUserId: true,
        createdAt: true,
        updatedAt: true,
        supplier: { select: { id: true, name: true } },
        items: { include: { ...returnItemsSelect, ...sectionsInclude } },
        // Credit and debit note numbers show in the lists.
        ...billReturnsInclude,
      },
      orderBy: [{ purchaseDate: 'desc' }, { id: 'desc' }],
      ...(query.take ? { take: Math.min(query.take, 200) } : {}),
    });
    return this.applyPriceVisibility(businessId, membership, purchases.map(withReturns));
  }

  async get(userId: string, businessId: string, purchaseId: string) {
    const membership = await requireBusinessPermission(
      this.prisma,
      userId,
      businessId,
      'purchases.view',
    );
    const purchase = await this.requirePurchase(businessId, purchaseId);
    return (
      await this.applyPriceVisibility(businessId, membership, [purchase])
    )[0];
  }

  /**
   * Updates purchase metadata only (invoice number, purchase date, note).
   * Items, prices and GST are changed with editItems, which moves stock and
   * settles money in the same transaction.
   */
  async update(
    userId: string,
    businessId: string,
    purchaseId: string,
    input: UpdatePurchaseInput,
  ) {
    const membership = await requireBusinessPermission(
      this.prisma,
      userId,
      businessId,
      'purchases.update',
    );
    const existing = await this.requirePurchase(businessId, purchaseId);
    if (existing.status === 'CANCELLED') throw new ConflictException('A cancelled purchase cannot be edited.');

    const purchaseDate = input.purchaseDate
      ? new Date(input.purchaseDate)
      : undefined;
    if (purchaseDate && Number.isNaN(purchaseDate.getTime()))
      throw new BadRequestException('Invalid purchase date.');
    if (purchaseDate) {
      assertNotFutureDated(purchaseDate, 'Purchase');
      assertSameFinancialYear(existing, purchaseDate);
    }

    const updated = await inTransaction(this.prisma, async (tx) => {
      const after = await tx.purchase.update({
        where: { id: purchaseId },
        data: {
          invoiceNumber: input.invoiceNumber,
          purchaseDate,
          note: input.note,
        },
        include: purchaseInclude,
      });
      await recordActivity(tx, () => {
        const changed = changedFields(existing, after, BILL_FIELDS);
        return changed.length ? { businessId, actorId: userId, action: 'PURCHASE_UPDATED', entityType: 'purchase', entityId: purchaseId, summary: `${billNumber(after)} · ${after.supplier.name} · ${changedText(changed)}` } : null;
      });
      return after;
    });
    return (
      await this.applyPriceVisibility(businessId, membership, [withReturns(updated)])
    )[0];
  }

  private async requirePurchase(businessId: string, purchaseId: string) {
    const purchase = await this.prisma.purchase.findFirst({
      where: { id: purchaseId, businessId },
      include: {
        payments: true,
        items: {
          include: {
            product: { select: { name: true, sku: true, unit: true } },
            ...returnItemsSelect, ...sectionsInclude,
          },
        },
        supplier: true,
        ...billReturnsInclude,
      },
    });
    if (!purchase) throw new NotFoundException('Purchase not found.');
    return withReturns(purchase);
  }

  async applyPriceVisibility<T extends PriceSensitivePurchase>(
    businessId: string,
    membership: { role: string; permissions?: readonly string[] },
    purchases: T[],
  ): Promise<Array<T | RedactedPurchase<T>>> {
    if (membership.permissions?.includes('pricing.view')) return purchases;
    return purchases.map(
      ({
        total: _total,
        subtotal: _subtotal,
        taxTotal: _taxTotal,
        amountPaid: _paid,
        payments: _payments,
        attachment: _attachment,
        returnedTotal: _returnedTotal,
        netTotal: _netTotal,
        returns,
        items,
        ...purchase
      }) => ({
        ...purchase,
        items: items.map(withoutPurchaseCost),
        // Debit notes show what went back, not what it cost.
        ...(returns ? { returns: returns.map(({ subtotal: _s, taxTotal: _t, total: _total, refundAmount: _r, refundMethod: _m, items: lines, ...note }) => ({ ...note, items: lines.map(({ lineTotal: _l, taxAmount: _x, ...line }) => line) })) } : {}),
      }),
    );
  }
}
