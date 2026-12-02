import { FilesService } from '../files/files.service.js';
import { BadRequestException } from '@nestjs/common';
import { requireBusinessPermission } from '../auth/business-access.js';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { CustomerStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { inTransaction, recordActivity } from '../activity/activity-log.js';
import { changedFields, changedText, PARTY_FIELDS } from '../activity/activity-summary.js';
import { customerStatuses } from './dto/customer.dto.js';
import { storedGstin } from '../common/validators/is-gstin.js';
import { WALK_IN_LOCKED_MESSAGE } from '@invento/shared';

type CustomerInput = {
  imageOriginal?: string | null;
  imageThumbnail?: string | null;
  name?: string;
  contactName?: string;
  phone?: string;
  gstin?: string;
  email?: string;
  address?: string;
  status?: (typeof customerStatuses)[number];
};

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService, private readonly files?: FilesService) {}

  async create(userId: string, businessId: string, input: Required<Pick<CustomerInput, 'name'>> & Omit<CustomerInput, 'name' | 'status'>, clientId?: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'customers.create');
    const images = await this.images(businessId, input);
    return inTransaction(this.prisma, async (tx) => {
        const created = await tx.customer.create({
        data: {
          ...images,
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
        await recordActivity(tx, () => ({ businessId, actorId: userId, action: 'CUSTOMER_CREATED', entityType: 'customer', entityId: created.id, summary: created.name }));
        return created;
    });
  }

  async list(userId: string, businessId: string, query: { search?: string; status?: (typeof customerStatuses)[number] }) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'customers.view');
    const search = query.search?.trim();
    return this.prisma.customer.findMany({
      where: {
        businessId,
        status: query.status ? this.toStatus(query.status) : CustomerStatus.ACTIVE,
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

  async get(userId: string, businessId: string, customerId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'customers.view');
    return this.requireCustomer(businessId, customerId);
  }

  async update(userId: string, businessId: string, customerId: string, input: CustomerInput) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'customers.update');
    if (input.status === 'INACTIVE') await requireBusinessPermission(this.prisma, userId, businessId, 'customers.delete');
    const before = await this.requireChangeableCustomer(businessId, customerId);
    const images = await this.images(businessId, input);
    return inTransaction(this.prisma, async (tx) => {
        const after = await tx.customer.update({
        where: { id: customerId },
        data: {
          ...images,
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
          const deactivated = before.status === CustomerStatus.ACTIVE && after.status === CustomerStatus.INACTIVE;
          return changed.length ? { businessId, actorId: userId, action: deactivated ? 'CUSTOMER_DEACTIVATED' : 'CUSTOMER_UPDATED', entityType: 'customer', entityId: customerId, summary: deactivated ? after.name : `${after.name} · ${changedText(changed)}` } : null;
        });
        return after;
    });
  }

  /** Deactivates a customer without deleting it, preserving historical sale records. */
  async deactivate(userId: string, businessId: string, customerId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'customers.delete');
    const before = await this.requireChangeableCustomer(businessId, customerId);
    return inTransaction(this.prisma, async (tx) => {
      const after = await tx.customer.update({ where: { id: customerId }, data: { revision: { increment: 1 }, status: CustomerStatus.INACTIVE } });
      await recordActivity(tx, () => (before.status !== CustomerStatus.INACTIVE ? { businessId, actorId: userId, action: 'CUSTOMER_DEACTIVATED', entityType: 'customer', entityId: customerId, summary: after.name } : null));
      return after;
    });
  }

  /**
   * Validates that a customer belongs to the business and is active. Intended
   * for reuse by other services (e.g. SaleService) that need to validate
   * a customer reference without duplicating the lookup/tenant-scoping logic.
   */
  async requireActiveCustomer(businessId: string, customerId: string) {
    const customer = await this.requireCustomer(businessId, customerId);
    if (customer.status !== CustomerStatus.ACTIVE) {
      throw new ConflictException('Customer is not active.');
    }
    return customer;
  }

  private async images(businessId: string, input: CustomerInput) {
    if (input.imageOriginal === undefined && input.imageThumbnail === undefined) return {};
    if (input.imageOriginal === null && input.imageThumbnail === null) return { imageOriginal: null, imageThumbnail: null };
    if (!input.imageOriginal || !this.files) throw new BadRequestException('Upload a customer photo or remove both versions.');
    const file = await this.files.reference(businessId, input.imageOriginal, 'customer');
    return { imageOriginal: file.url, imageThumbnail: file.thumbnailUrl };
  }

  private async requireCustomer(businessId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({ where: { id: customerId, businessId } });
    if (!customer) throw new NotFoundException('Customer not found.');
    return customer;
  }



  /** Every customer but the built-in walk-in one can be edited or deactivated. */
  private async requireChangeableCustomer(businessId: string, customerId: string) {
    const customer = await this.requireCustomer(businessId, customerId);
    if (customer.isWalkIn) throw new ConflictException(WALK_IN_LOCKED_MESSAGE);
    return customer;
  }

  private toStatus(status: (typeof customerStatuses)[number]) {
    return status === 'ACTIVE' ? CustomerStatus.ACTIVE : CustomerStatus.INACTIVE;
  }
}
