import {
  requireBusinessMembership,
  requireBusinessPermission,
} from '../auth/business-access.js';
import { FilesService } from '../files/files.service.js';
import { toFinishRecord } from '../aluminium/aluminium.service.js';
import { toAliasRecord } from '../product-aliases/product-aliases.service.js';
import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProductsService } from '../products/products.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { SuppliersService } from '../suppliers/suppliers.service.js';
import { PurchasesService } from '../purchases/purchases.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import {
  CreateProductDto,
  UpdateProductDto,
} from '../products/dto/product.dto.js';
import {
  CreateCustomerDto,
  UpdateCustomerDto,
} from '../customers/dto/customer.dto.js';
import {
  CreateSupplierDto,
  UpdateSupplierDto,
} from '../suppliers/dto/supplier.dto.js';
import { OpeningStockDto } from '../inventory/dto/inventory.dto.js';
import { globalValidationPipe } from '../common/pipes/validation.pipe.js';
import { SyncCommandDto } from './sync.dto.js';
import { billReturnsInclude, withReturns, returnItemsSelect } from '../common/returns.js';
import { sectionsInclude } from '../common/bill-sections.js';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** How far a change-only download reaches back before the last one's start (longer than any write transaction). */
export const SYNC_CURSOR_OVERLAP_MS = 2 * 60_000;
/** A cursor older than this gets a full download instead (the phone was away a long time). */
const MAX_CURSOR_AGE_MS = 30 * 24 * 60 * 60_000;
/** What an invoice prints for the other party, for roles that cannot open contacts. */
const invoiceContactFields = { id: true, name: true, gstin: true } as const;
function parseCursor(since?: string): Date | null {
  if (!since) return null;
  const time = Date.parse(since);
  if (!Number.isFinite(time)) throw new BadRequestException('since must be a cursor from an earlier snapshot.');
  if (time > Date.now() || Date.now() - time > MAX_CURSOR_AGE_MS) return null;
  return new Date(time);
}

@Injectable()
export class SyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files?: FilesService,
  ) {}

  /**
   * The business as the phone keeps it. With `since` (the cursor of the
   * phone's last download) only records changed after it are sent, so a sync
   * moves what changed instead of every bill ever made; the phone merges them
   * by id. Records are never hard-deleted (only deactivated or cancelled), so
   * a change list is complete; shop details, permissions, aliases and recent
   * stock activity are small and always sent whole.
   */
  async snapshot(userId: string, businessId: string, since?: string) {
    const changedSince = parseCursor(since);
    // Taken before reading, and moved back by the overlap, so a write that
    // committed while this snapshot was being read is sent again next time.
    const cursor = new Date(Date.now() - SYNC_CURSOR_OVERLAP_MS).toISOString();
    const changed = changedSince ? { updatedAt: { gt: changedSince } } : {};
    return this.prisma.$transaction(
      async (tx) => {
        const membership = await this.membership(tx, userId, businessId);
        const business = await tx.business.findUniqueOrThrow({
          where: { id: businessId },
        });
        const products = await tx.product.findMany({ where: { businessId, ...changed } });
        const visibleProducts = !membership.permissions.includes('pricing.view')
          ? products.map(({ purchasePrice: _price, ...product }) => product)
          : products;
        const inventory = new InventoryService(tx as PrismaService);
        // A role that cannot see customers gets only what an invoice prints for the buyer.
        const customer = membership.permissions.includes('customers.view') ? true : { select: invoiceContactFields };
        const supplier = membership.permissions.includes('suppliers.view') ? true : { select: invoiceContactFields };
        const sales = await tx.sale.findMany({
          where: { businessId, ...changed },
          include: {
            payments: true,
            customer,
            items: {
              include: {
                product: { select: { name: true, sku: true, unit: true } },
                ...returnItemsSelect,
                ...sectionsInclude,
              },
            },
            ...billReturnsInclude,
          },
          orderBy: { saleDate: 'desc' },
        });
        const purchases = await tx.purchase.findMany({
          where: { businessId, ...changed },
          include: {
            payments: true,
            supplier,
            items: {
              include: {
                product: { select: { name: true, sku: true, unit: true } },
                ...returnItemsSelect,
                ...sectionsInclude,
              },
            },
            ...billReturnsInclude,
          },
          orderBy: { purchaseDate: 'desc' },
        });
        return {
          // Bills carry their credit and debit notes, returned quantities and net amounts.
          sales: membership.permissions.includes('sales.view') ? sales.map(withReturns) : [],
          purchases: membership.permissions.includes('purchases.view')
            ? await new PurchasesService(
                tx as PrismaService,
                inventory,
              ).applyPriceVisibility(businessId, membership, purchases.map(withReturns))
            : [],
          schemaVersion: 1,
          // Shop details for receipts and invoices printed from the device.
          business: {
            id: business.id,
            name: business.name,
            email: business.email,
            phone: business.phone,
            address: business.address,
            gstin: business.gstin,
            stateCode: business.stateCode,
            invoicePrefix: business.invoicePrefix,
            purchasePrefix: business.purchasePrefix,
          },
          access: {
            role: membership.role,
            membersCanViewPurchasePrice:
              membership.permissions.includes('pricing.view'),
            permissions: membership.permissions,
          },
          products: membership.permissions.includes('products.view')
            ? visibleProducts
            : [],
          // The shop's other names for its products, so the phone matches scans offline.
          // The aluminium finishes and their rates: few, so always sent whole.
          aluminiumFinishes: membership.permissions.includes('products.view')
            ? (await tx.aluminiumFinish.findMany({ where: { businessId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] })).map(toFinishRecord)
            : [],
          productAliases: membership.permissions.includes('products.view')
            ? (await tx.productAlias.findMany({ where: { businessId } })).map(toAliasRecord)
            : [],
          customers: membership.permissions.includes('customers.view')
            ? await tx.customer.findMany({ where: { businessId, ...changed } })
            : [],
          suppliers: membership.permissions.includes('suppliers.view')
            ? await tx.supplier.findMany({ where: { businessId, ...changed } })
            : [],
          inventory: membership.permissions.includes('inventory.view')
            ? changedSince
              ? (await inventory.list(userId, businessId)).filter((row) => row.updatedAt && new Date(row.updatedAt) > changedSince)
              : await inventory.list(userId, businessId)
            : [],
          inventoryActivity: membership.permissions.includes('inventory.view')
            ? await inventory.activity(userId, businessId)
            : [],
          downloadedAt: new Date().toISOString(),
          /** Records above are only those changed since the cursor sent (merge them by id). */
          delta: !!changedSince,
          /** Send this back as `since` for the next download. */
          cursor,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async push(userId: string, businessId: string, command: SyncCommandDto) {
    if (command.entity === 'opening-stock' && command.action !== 'create')
      throw new BadRequestException('Opening stock can only be created.');
    const dto =
      command.entity === 'products'
        ? command.action === 'create'
          ? CreateProductDto
          : UpdateProductDto
        : command.entity === 'customers'
          ? command.action === 'create'
            ? CreateCustomerDto
            : UpdateCustomerDto
          : command.entity === 'suppliers'
            ? command.action === 'create'
              ? CreateSupplierDto
              : UpdateSupplierDto
            : OpeningStockDto;
    const payload = await globalValidationPipe.transform(command.payload, {
      type: 'body',
      metatype: dto,
    });
    const hash = createHash('sha256').update(canonical(command)).digest('hex');
    return this.prisma.$transaction(async (tx) => {
      const membership = await this.membership(tx, userId, businessId);
      const visibleResult = (value: Prisma.JsonValue) => {
        if (
          command.entity !== 'products' ||
          membership.permissions.includes('pricing.view') ||
          !value ||
          typeof value !== 'object' ||
          Array.isArray(value)
        )
          return value;
        const result = JSON.parse(
          JSON.stringify(value),
        ) as Prisma.InputJsonObject;
        if (
          result.record &&
          typeof result.record === 'object' &&
          !Array.isArray(result.record)
        )
          delete (result.record as Record<string, unknown>).purchasePrice;
        return result;
      };
      await requireBusinessPermission(
        tx as PrismaService,
        userId,
        businessId,
        command.entity === 'opening-stock'
          ? 'inventory.adjust'
          : `${command.entity}.${command.action}`,
      );
      // Serializes duplicate operation IDs even before their deduplication row exists.
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`${businessId}:${command.operationId}`}, 0))`,
      );
      const existing = await tx.syncOperation.findUnique({
        where: {
          businessId_operationId: {
            businessId,
            operationId: command.operationId,
          },
        },
      });
      if (existing) {
        if (existing.payloadHash !== hash || existing.userId !== userId)
          throw new ConflictException(
            'Operation identifier has already been used for different content.',
          );
        return visibleResult(existing.result);
      }
      if (command.action === 'update') {
        if (!command.baseRevision)
          throw new BadRequestException('Updates require a base revision.');
        const rows = await tx.$queryRaw<{ revision: number }[]>(
          Prisma.sql`SELECT revision FROM ${Prisma.raw(command.entity)} WHERE id = ${command.entityId} AND "businessId" = ${businessId} FOR UPDATE`,
        );
        if (!rows[0])
          throw new NotFoundException('Record not found in this business.');
        if (rows[0].revision !== command.baseRevision)
          throw new ConflictException(
            'This record changed on another device. Review your changes before syncing.',
          );
      }
      const scoped = tx as PrismaService;
      const inventory = new InventoryService(scoped);
      let record: unknown;
      if (command.entity === 'products') {
        const service = new ProductsService(scoped, inventory, this.files);
        record =
          command.action === 'create'
            ? await service.create(
                userId,
                businessId,
                payload,
                command.entityId,
              )
            : await service.update(
                userId,
                businessId,
                command.entityId,
                payload,
              );
      } else if (command.entity === 'customers') {
        const service = new CustomersService(scoped, this.files);
        record =
          command.action === 'create'
            ? await service.create(
                userId,
                businessId,
                payload,
                command.entityId,
              )
            : await service.update(
                userId,
                businessId,
                command.entityId,
                payload,
              );
      } else if (command.entity === 'suppliers') {
        const service = new SuppliersService(scoped);
        record =
          command.action === 'create'
            ? await service.create(
                userId,
                businessId,
                payload,
                command.entityId,
              )
            : await service.update(
                userId,
                businessId,
                command.entityId,
                payload,
              );
      } else {
        const product = await tx.product.findFirst({
          where: { id: payload.productId, businessId },
          select: { id: true },
        });
        if (!product)
          throw new NotFoundException('Product not found in this business.');
        record = await inventory.recordOpeningStock(
          { businessId, userId, ...payload },
          tx,
        );
      }
      const result = JSON.parse(
        JSON.stringify({
          operationId: command.operationId,
          entity: command.entity,
          entityId: command.entityId,
          record,
        }),
      ) as Prisma.InputJsonObject;
      await tx.syncOperation.create({
        data: {
          businessId,
          operationId: command.operationId,
          userId,
          payloadHash: hash,
          result,
        },
      });
      return visibleResult(result as Prisma.JsonValue);
    });
  }

  private async membership(
    tx: Prisma.TransactionClient,
    userId: string,
    businessId: string,
  ) {
    return requireBusinessMembership(tx as PrismaService, userId, businessId);
  }
}
