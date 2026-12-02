import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { requireBusinessPermission } from '../auth/business-access.js';
import { SupplierStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { inTransaction, recordActivity } from '../activity/activity-log.js';
import { changedFields, changedText, PARTY_FIELDS } from '../activity/activity-summary.js';
import { supplierStatuses } from './dto/supplier.dto.js';
import { storedGstin } from '../common/validators/is-gstin.js';

type SupplierInput = {
  categories?: string[];
  productIds?: string[];
  name?: string;
  contactName?: string;
  phone?: string;
  gstin?: string;
  email?: string;
  address?: string;
  status?: (typeof supplierStatuses)[number];
};

@Injectable()
export class SuppliersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, businessId: string, input: Required<Pick<SupplierInput, 'name'>> & Omit<SupplierInput, 'name' | 'status'>, clientId?: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'suppliers.create');
    await this.validateProducts(businessId, input.productIds);
    return inTransaction(this.prisma, async (tx) => {
        const created = await tx.supplier.create({
        data: {
          categories: input.categories,
          productIds: input.productIds,
          id: clientId,
          businessId,
          name: input.name.trim(),
          contactName: input.contactName?.trim() || null,
          phone: input.phone?.trim() || null,
          gstin: storedGstin(input.gstin) ?? null,
          email: input.email?.trim() || null,
          address: input.address?.trim() || null,
        },
      });
        await recordActivity(tx, () => ({ businessId, actorId: userId, action: 'SUPPLIER_CREATED', entityType: 'supplier', entityId: created.id, summary: created.name }));
        return created;
    });
  }

  async list(userId: string, businessId: string, query: { search?: string; status?: (typeof supplierStatuses)[number] }) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'suppliers.view');
    const search = query.search?.trim();
    return this.prisma.supplier.findMany({
      where: {
        businessId,
        status: query.status ? this.toStatus(query.status) : SupplierStatus.ACTIVE,
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { contactName: { contains: search, mode: 'insensitive' } },
                { phone: { contains: search, mode: 'insensitive' } },
                { email: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
    });
  }

  async get(userId: string, businessId: string, supplierId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'suppliers.view');
    return this.requireSupplier(businessId, supplierId);
  }

  async update(userId: string, businessId: string, supplierId: string, input: SupplierInput) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'suppliers.update');
    if (input.status === 'INACTIVE') await requireBusinessPermission(this.prisma, userId, businessId, 'suppliers.delete');
    const before = await this.requireSupplier(businessId, supplierId);
    await this.validateProducts(businessId, input.productIds);
    return inTransaction(this.prisma, async (tx) => {
        const after = await tx.supplier.update({
        where: { id: supplierId },
        data: {
          categories: input.categories,
          productIds: input.productIds,
          revision: { increment: 1 },
          name: input.name?.trim(),
          contactName: input.contactName === undefined ? undefined : input.contactName.trim() || null,
          phone: input.phone === undefined ? undefined : input.phone.trim() || null,
          gstin: storedGstin(input.gstin),
          email: input.email === undefined ? undefined : input.email.trim() || null,
          address: input.address === undefined ? undefined : input.address.trim() || null,
          status: input.status ? this.toStatus(input.status) : undefined,
        },
      });
        await recordActivity(tx, () => {
          const changed = changedFields(before, after, PARTY_FIELDS);
          const deactivated = before.status === SupplierStatus.ACTIVE && after.status === SupplierStatus.INACTIVE;
          return changed.length ? { businessId, actorId: userId, action: deactivated ? 'SUPPLIER_DEACTIVATED' : 'SUPPLIER_UPDATED', entityType: 'supplier', entityId: supplierId, summary: deactivated ? after.name : `${after.name} · ${changedText(changed)}` } : null;
        });
        return after;
    });
  }

  /** Deactivates a supplier without deleting it, preserving historical purchase records. */
  async deactivate(userId: string, businessId: string, supplierId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'suppliers.delete');
    const before = await this.requireSupplier(businessId, supplierId);
    return inTransaction(this.prisma, async (tx) => {
      const after = await tx.supplier.update({ where: { id: supplierId }, data: { revision: { increment: 1 }, status: SupplierStatus.INACTIVE } });
      await recordActivity(tx, () => (before.status !== SupplierStatus.INACTIVE ? { businessId, actorId: userId, action: 'SUPPLIER_DEACTIVATED', entityType: 'supplier', entityId: supplierId, summary: after.name } : null));
      return after;
    });
  }

  /**
   * Validates that a supplier belongs to the business and is active. Intended
   * for reuse by other services (e.g. PurchaseService) that need to validate
   * a supplier reference without duplicating the lookup/tenant-scoping logic.
   */
  async requireActiveSupplier(businessId: string, supplierId: string) {
    const supplier = await this.requireSupplier(businessId, supplierId);
    if (supplier.status !== SupplierStatus.ACTIVE) {
      throw new ConflictException('Supplier is not active.');
    }
    return supplier;
  }

  private async validateProducts(businessId: string, productIds?: string[]) {
    if (!productIds?.length) return;
    const count = await this.prisma.product.count({ where: { businessId, id: { in: productIds } } });
    if (count !== new Set(productIds).size) throw new BadRequestException('Selected products must belong to this business.');
  }

  private async requireSupplier(businessId: string, supplierId: string) {
    const supplier = await this.prisma.supplier.findFirst({ where: { id: supplierId, businessId } });
    if (!supplier) throw new NotFoundException('Supplier not found.');
    return supplier;
  }



  private toStatus(status: (typeof supplierStatuses)[number]) {
    return status === 'ACTIVE' ? SupplierStatus.ACTIVE : SupplierStatus.INACTIVE;
  }
}
