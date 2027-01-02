import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InventoryTransactionType, Prisma, ProductStatus, type AluminiumFinish } from '@prisma/client';
import { aluminiumAccount, aluminiumNameKey, billAccountMovements, cleanAluminiumName, finishNameError, finishRateError, finishStockId, finishStockName, finishStockSku, indiaDayOf, isManualStockMovement, type AluminiumAccount, type AluminiumFinishChange, type AluminiumFinishRecord } from '@invento/shared';
import { inTransaction, recordActivity } from '../activity/activity-log.js';
import { money } from '../activity/activity-summary.js';
import { requireBusinessPermission } from '../auth/business-access.js';
import { PrismaService } from '../prisma/prisma.service.js';

export function toFinishRecord(finish: AluminiumFinish): AluminiumFinishRecord {
  return { id: finish.id, name: finish.name, sellingRate: finish.sellingRate.toFixed(2), sortOrder: finish.sortOrder, status: finish.status, revision: finish.revision };
}

const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value);

@Injectable()
export class AluminiumService {
  constructor(private readonly prisma: PrismaService) {}

  async finishes(userId: string, businessId: string): Promise<AluminiumFinishRecord[]> {
    await requireBusinessPermission(this.prisma, userId, businessId, 'products.view');
    return (await this.prisma.aluminiumFinish.findMany({ where: { businessId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] })).map(toFinishRecord);
  }

  async createFinish(userId: string, businessId: string, input: { id?: string; name: string; sellingRate: string; sortOrder?: number }): Promise<AluminiumFinishRecord> {
    await requireBusinessPermission(this.prisma, userId, businessId, 'pricing.manage');
    const invalid = finishNameError(input.name) || finishRateError(input.sellingRate);
    if (invalid) throw new BadRequestException(invalid);
    const name = cleanAluminiumName(input.name);
    const created = await inTransaction(this.prisma, async (tx) => {
      // One at a time per shop, so two requests cannot add the same finish.
      await tx.$queryRaw(Prisma.sql`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`finishes:${businessId}`}, 0))`);
      const existing = await tx.aluminiumFinish.findMany({ where: { businessId } });
      // A retry of a request whose answer was lost.
      const repeated = input.id ? existing.find((finish) => finish.id === input.id) : undefined;
      if (repeated) return repeated;
      this.assertNameFree(existing, name);
      const finish = await tx.aluminiumFinish.create({ data: { id: input.id, businessId, name, sellingRate: input.sellingRate, sortOrder: input.sortOrder ?? existing.reduce((last, entry) => Math.max(last, entry.sortOrder + 1), 0) } });
      await this.createStockProduct(tx, businessId, finish);
      await recordActivity(tx, () => ({ businessId, actorId: userId, action: 'FINISH_CREATED', entityType: 'product', entityId: finish.id, summary: `${name} · ${money(finish.sellingRate)} per kg` }));
      return finish;
    });
    return toFinishRecord(created);
  }

  /**
   * The finish's own KG product, with a stock row so it can be billed straight away: it holds the finish's
   * weighed stock, rate, cost, GST and HSN. Its id follows from the finish (finishStockId).
   */
  private async createStockProduct(tx: Prisma.TransactionClient, businessId: string, finish: AluminiumFinish) {
    const id = finishStockId(finish.id);
    if (await tx.product.findUnique({ where: { id }, select: { id: true } })) return;
    const taken = new Set((await tx.product.findMany({ where: { businessId, sku: { startsWith: 'ALU-KG-' } }, select: { sku: true } })).map((product) => product.sku));
    await tx.product.create({ data: { id, businessId, name: finishStockName(finish.name), sku: finishStockSku(finish.name, taken), category: 'Aluminium', unit: 'KG', purchasePrice: 0, sellingPrice: finish.sellingRate, minimumStock: 0, finishId: finish.id, usesFinishRate: true, status: finish.status } });
    await tx.inventory.create({ data: { businessId, productId: id, quantity: 0 } });
  }

  /** Changes a finish. A new rate becomes the price of its KG product; bills already made keep theirs. */
  async updateFinish(userId: string, businessId: string, id: string, input: { name?: string; sellingRate?: string; status?: 'ACTIVE' | 'INACTIVE' }): Promise<AluminiumFinishChange> {
    await requireBusinessPermission(this.prisma, userId, businessId, 'pricing.manage');
    const invalid = (input.name === undefined ? '' : finishNameError(input.name)) || (input.sellingRate === undefined ? '' : finishRateError(input.sellingRate));
    if (invalid) throw new BadRequestException(invalid);
    return inTransaction(this.prisma, async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`finishes:${businessId}`}, 0))`);
      // Waits for products being saved with the old rate (they hold a share lock on the finish).
      const locked = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "aluminium_finishes" WHERE id = ${id} AND "businessId" = ${businessId} FOR UPDATE`);
      if (!locked[0]) throw new NotFoundException('Finish not found.');
      const existing = await tx.aluminiumFinish.findMany({ where: { businessId } });
      const before = existing.find((finish) => finish.id === id)!;
      const name = input.name === undefined ? before.name : cleanAluminiumName(input.name);
      this.assertNameFree(existing.filter((finish) => finish.id !== id), name);
      if (input.status === 'INACTIVE' && (await tx.product.count({ where: { businessId, finishId: id, section: { not: null }, status: ProductStatus.ACTIVE } })) > 0) {
        throw new ConflictException(`${before.name} still has active sections. Deactivate them first.`);
      }
      const after = await tx.aluminiumFinish.update({ where: { id }, data: { name, sellingRate: input.sellingRate, status: input.status, revision: { increment: 1 } } });
      // Its KG product carries the same name and status.
      const own = await tx.product.findFirst({ where: { businessId, finishId: id, section: null }, select: { id: true, name: true, status: true } });
      if (own && (own.name !== finishStockName(after.name) || own.status !== after.status)) await tx.product.update({ where: { id: own.id }, data: { name: finishStockName(after.name), status: after.status, revision: { increment: 1 } } });
      const following = input.sellingRate === undefined
        ? []
        : (await tx.product.findMany({ where: { businessId, finishId: id, usesFinishRate: true, sellingPrice: { not: after.sellingRate } }, select: { id: true } })).map((product) => product.id);
      if (following.length) await tx.product.updateMany({ where: { businessId, id: { in: following } }, data: { sellingPrice: after.sellingRate, revision: { increment: 1 } } });
      // A phone moving its shop to an account needs the new revisions for its later product changes.
      const repriced = following.length ? await tx.product.findMany({ where: { id: { in: following } }, select: { id: true, revision: true } }) : [];
      const changes = [
        before.name !== after.name ? `renamed to ${after.name}` : '',
        before.sellingRate.equals(after.sellingRate) ? '' : `${money(before.sellingRate)} → ${money(after.sellingRate)} per kg`,
        before.status !== after.status ? (after.status === 'ACTIVE' ? 'reactivated' : 'deactivated') : '',
      ].filter(Boolean);
      await recordActivity(tx, () => (changes.length ? { businessId, actorId: userId, action: 'FINISH_UPDATED', entityType: 'product', entityId: id, summary: [before.name, ...changes].join(' · ') } : null));
      return { ...toFinishRecord(after), repriced };
    });
  }

  /** The account per finish (see aluminiumAccount in @invento/shared), read at one moment so it agrees with stock. */
  async account(userId: string, businessId: string, range: { from: string; to: string }): Promise<AluminiumAccount> {
    const { permissions } = await requireBusinessPermission(this.prisma, userId, businessId, 'inventory.view');
    if (!isDay(range.from) || !isDay(range.to)) throw new BadRequestException('Choose valid dates.');
    if (range.from > range.to) throw new BadRequestException('The first date cannot be after the last date.');
    const since = new Date(`${range.from}T00:00:00.000+05:30`);
    return this.prisma.$transaction(async (tx) => {
      const products = await tx.product.findMany({ where: { businessId, finishId: { not: null } }, include: { inventory: true } });
      const productId = { in: products.map((product) => product.id) };
      // Bills are made on a finish's KG product; its lines carry the sections.
      const finishProductId = { in: products.filter((product) => !product.section).map((product) => product.id) };
      const line = { productId: true, quantity: true, lineTotal: true, sections: { select: { productId: true, stockFeet: true } } } as const;
      const recent = (date: 'saleDate' | 'purchaseDate') => ({ OR: [{ [date]: { gte: since } }, { returns: { some: { returnDate: { gte: since } } } }] });
      const finishes = await tx.aluminiumFinish.findMany({ where: { businessId } });
      const sales = products.length ? await tx.sale.findMany({ where: { businessId, status: 'COMPLETED', items: { some: { productId: finishProductId } }, ...recent('saleDate') }, select: { status: true, saleDate: true, items: { where: { productId: finishProductId }, select: { ...line, id: true, unitsPerOption: true, stockQuantity: true, discountAmount: true } }, returns: { select: { returnDate: true, items: { where: { productId: finishProductId }, select: { ...line, stockQuantity: true, discountAmount: true } } } } } }) : [];
      const purchases = products.length ? await tx.purchase.findMany({ where: { businessId, status: 'COMPLETED', items: { some: { productId: finishProductId } }, ...recent('purchaseDate') }, select: { status: true, purchaseDate: true, items: { where: { productId: finishProductId }, select: { ...line, id: true } }, returns: { select: { returnDate: true, items: { where: { productId: finishProductId }, select: line } } } } }) : [];
      const manual = await tx.inventoryTransaction.findMany({
        where: { businessId, productId, createdAt: { gte: since }, type: { notIn: [InventoryTransactionType.SALE, InventoryTransactionType.PURCHASE] } },
        select: { productId: true, type: true, note: true, quantity: true, createdAt: true },
      });
      return aluminiumAccount({
        ...range,
        finishes: finishes.map(toFinishRecord),
        products: products.map((product) => ({ id: product.id, name: product.name, section: product.section, finishId: product.finishId, status: product.status, sellingPrice: product.sellingPrice.toFixed(2), purchasePrice: product.purchasePrice.toFixed(2), pieceLengthFeet: product.pieceLengthFeet?.toString() ?? null })),
        stock: products.flatMap(({ inventory }) => (inventory ? [{ productId: inventory.productId, quantity: inventory.quantity.toFixed(3) }] : [])),
        movements: [
          ...sales.flatMap(({ saleDate, ...bill }) => billAccountMovements('sale', { ...bill, date: saleDate })),
          ...purchases.flatMap(({ purchaseDate, ...bill }) => billAccountMovements('purchase', { ...bill, date: purchaseDate })),
          ...manual.filter((row) => isManualStockMovement(row.type, row.note)).map((row) => ({ productId: row.productId, day: indiaDayOf(row.createdAt), kind: 'adjusted' as const, quantity: row.quantity.toFixed(3) })),
        ],
        access: { cost: permissions.includes('pricing.view'), sales: permissions.includes('sales.view') },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private assertNameFree(finishes: { name: string; status: string }[], name: string) {
    const same = finishes.find((finish) => aluminiumNameKey(finish.name) === aluminiumNameKey(name));
    if (same) throw new ConflictException(`You already have a finish called ${same.name}${same.status === 'INACTIVE' ? '. It is inactive; reactivate it instead' : ''}.`);
  }
}
