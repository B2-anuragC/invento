// The shop's other names for its products ("Alu Sada" for Aluminium Silver).
// Learned from scanned bills the person corrected; used to match the next scan.
import { Injectable, NotFoundException } from '@nestjs/common';
import { cleanLearnedAliases, type LearnedAlias, type ProductAliasRecord } from '@invento/shared';
import type { ProductAlias } from '@prisma/client';
import { requireBusinessPermission } from '../auth/business-access.js';
import { PrismaService } from '../prisma/prisma.service.js';

export function toAliasRecord(row: ProductAlias): ProductAliasRecord {
  return {
    id: row.id,
    productId: row.productId,
    sellingOptionId: row.sellingOptionId,
    alias: row.alias,
    normalized: row.normalized,
    source: row.source === 'MANUAL' ? 'MANUAL' : 'SCAN',
    timesConfirmed: row.timesConfirmed,
    lastUsedAt: row.lastUsedAt.toISOString(),
  };
}

const optionIds = (value: unknown): string[] => (Array.isArray(value) ? value : [])
  .map((option) => (option && typeof option === 'object' ? (option as { id?: unknown }).id : undefined))
  .filter((id): id is string => typeof id === 'string');

@Injectable()
export class ProductAliasesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, businessId: string): Promise<ProductAliasRecord[]> {
    await requireBusinessPermission(this.prisma, userId, businessId, 'products.view');
    return (await this.forBusiness(businessId)).map(toAliasRecord);
  }

  /** Every alias of the shop, for matching scans and the phone's offline copy. */
  forBusiness(businessId: string) {
    return this.prisma.productAlias.findMany({ where: { businessId }, orderBy: [{ productId: 'asc' }, { timesConfirmed: 'desc' }, { id: 'asc' }] });
  }

  /**
   * Records names confirmed on a bill: a new name is added, the same product
   * again counts one more confirmation, another product replaces the meaning.
   * Only people who may edit products can repoint a name the shop already
   * uses; for anyone else the saved meaning stays and is returned unchanged.
   * Names for products not in this shop, or options the product does not have,
   * are skipped. Never blocks anything: the bill itself is already saved.
   */
  async learn(userId: string, businessId: string, learned: LearnedAlias[]): Promise<ProductAliasRecord[]> {
    const access = await requireBusinessPermission(this.prisma, userId, businessId, 'sales.create');
    const mayRepoint = access.permissions.includes('products.update');
    const entries = cleanLearnedAliases(learned);
    if (!entries.length) return [];
    const products = await this.prisma.product.findMany({
      where: { businessId, id: { in: [...new Set(entries.map((entry) => entry.productId))] } },
      select: { id: true, sellingOptions: true },
    });
    const options = new Map(products.map((product) => [product.id, new Set(optionIds(product.sellingOptions))]));
    const valid = entries.filter((entry) => options.has(entry.productId) && (!entry.sellingOptionId || options.get(entry.productId)!.has(entry.sellingOptionId)));
    if (!valid.length) return [];
    const now = new Date();
    const rows = await this.prisma.$transaction(async (tx) => {
      const saved: ProductAlias[] = [];
      for (const entry of valid) {
        const sellingOptionId = entry.sellingOptionId ?? null;
        const current = await tx.productAlias.findUnique({ where: { businessId_normalized: { businessId, normalized: entry.normalized } } });
        if (!current) {
          saved.push(await tx.productAlias.create({ data: { businessId, productId: entry.productId, sellingOptionId, alias: entry.written, normalized: entry.normalized, source: 'SCAN', lastUsedAt: now, createdById: userId } }));
        } else if (current.productId === entry.productId && current.sellingOptionId === sellingOptionId) {
          saved.push(await tx.productAlias.update({ where: { id: current.id }, data: { timesConfirmed: { increment: 1 }, lastUsedAt: now } }));
        } else if (!mayRepoint) {
          saved.push(current);
        } else {
          saved.push(await tx.productAlias.update({ where: { id: current.id }, data: { productId: entry.productId, sellingOptionId, alias: entry.written, source: 'SCAN', timesConfirmed: 1, lastUsedAt: now } }));
        }
      }
      return saved;
    });
    return rows.map(toAliasRecord);
  }

  async remove(userId: string, businessId: string, id: string): Promise<void> {
    await requireBusinessPermission(this.prisma, userId, businessId, 'products.update');
    const { count } = await this.prisma.productAlias.deleteMany({ where: { id, businessId } });
    if (!count) throw new NotFoundException('This name is not saved for this shop.');
  }
}
