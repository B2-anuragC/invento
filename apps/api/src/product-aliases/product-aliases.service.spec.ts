import { DEFAULT_ROLE_PERMISSIONS } from '@invento/shared';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { operationPermission } from '../access/business-permission.guard.js';
import { ProductAliasesService } from './product-aliases.service.js';

type Row = { id: string; businessId: string; productId: string; sellingOptionId: string | null; alias: string; normalized: string; source: string; timesConfirmed: number; lastUsedAt: Date; createdById: string; createdAt: Date; updatedAt: Date };

function setup(role = 'OWNER') {
  const rows: Row[] = [];
  let next = 0;
  const products = [
    { id: 'alu-silver', businessId: 'shop-1', sellingOptions: [{ id: 'alu-box', unit: 'BOX' }] },
    { id: 'alu-black', businessId: 'shop-1', sellingOptions: [] },
    { id: 'potato', businessId: 'shop-2', sellingOptions: [] },
  ];
  const prisma = {
    businessUser: { findUnique: async () => ({ role, isActive: true, business: { isActive: true }, roleDefinition: { permissions: [...(DEFAULT_ROLE_PERMISSIONS[role] ?? [])] } }) },
    business: { findUnique: async () => ({ status: 'ACTIVE' }) },
    product: { findMany: async ({ where }: { where: { businessId: string; id: { in: string[] } } }) => products.filter((product) => product.businessId === where.businessId && where.id.in.includes(product.id)) },
    productAlias: {
      findMany: async ({ where }: { where: { businessId: string } }) => rows.filter((row) => row.businessId === where.businessId),
      findUnique: async ({ where }: { where: { businessId_normalized: { businessId: string; normalized: string } } }) => rows.find((row) => row.businessId === where.businessId_normalized.businessId && row.normalized === where.businessId_normalized.normalized) ?? null,
      create: async ({ data }: { data: Partial<Row> }) => { const row = { id: `alias-${++next}`, source: 'SCAN', timesConfirmed: 1, createdAt: new Date(), updatedAt: new Date(), ...data } as Row; rows.push(row); return row; },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = rows.find((entry) => entry.id === where.id)!;
        for (const [key, value] of Object.entries(data)) (row as Record<string, unknown>)[key] = value && typeof value === 'object' && 'increment' in value ? (row as unknown as Record<string, number>)[key] + (value as { increment: number }).increment : value;
        return row;
      },
      deleteMany: async ({ where }: { where: { id: string; businessId: string } }) => {
        const index = rows.findIndex((row) => row.id === where.id && row.businessId === where.businessId);
        if (index < 0) return { count: 0 };
        rows.splice(index, 1);
        return { count: 1 };
      },
    },
    $transaction: async <T>(work: (tx: unknown) => Promise<T>) => work(prisma),
  };
  return { service: new ProductAliasesService(prisma as never), rows };
}

describe('ProductAliasesService', () => {
  it('learns a corrected name, counts it again, and lets a later correction change its meaning', async () => {
    const { service, rows } = setup();
    const [first] = await service.learn('user-1', 'shop-1', [{ written: 'Alu Sada', productId: 'alu-silver' }]);
    expect(first).toMatchObject({ productId: 'alu-silver', alias: 'Alu Sada', normalized: 'alu sada', source: 'SCAN', timesConfirmed: 1, sellingOptionId: null });
    await service.learn('user-1', 'shop-1', [{ written: 'ALU-SADA', productId: 'alu-silver' }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ alias: 'Alu Sada', timesConfirmed: 2 });
    await service.learn('user-1', 'shop-1', [{ written: 'alu sada', productId: 'alu-black' }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ productId: 'alu-black', alias: 'alu sada', timesConfirmed: 1 });
  });

  it('does not let someone without product edit rights repoint a name the shop already uses', async () => {
    const { service, rows } = setup('SALESPERSON');
    rows.push({ id: 'alias-0', businessId: 'shop-1', productId: 'alu-silver', sellingOptionId: null, alias: 'Alu Sada', normalized: 'alu sada', source: 'MANUAL', timesConfirmed: 4, lastUsedAt: new Date(0), createdById: 'owner', createdAt: new Date(0), updatedAt: new Date(0) });
    const [kept] = await service.learn('user-2', 'shop-1', [{ written: 'alu sada', productId: 'alu-black' }]);
    expect(kept).toMatchObject({ id: 'alias-0', productId: 'alu-silver', alias: 'Alu Sada', timesConfirmed: 4 });
    expect(rows[0]).toMatchObject({ productId: 'alu-silver', timesConfirmed: 4 });
    // Confirming the same meaning and adding a new name still work.
    await service.learn('user-2', 'shop-1', [{ written: 'Alu Sada', productId: 'alu-silver' }, { written: 'Alu Kala', productId: 'alu-black' }]);
    expect(rows).toHaveLength(2);
    expect(rows[0].timesConfirmed).toBe(5);
  });

  it('skips names for products of another shop, unknown options and unusable names', async () => {
    const { service, rows } = setup();
    const saved = await service.learn('user-1', 'shop-1', [
      { written: 'Alu', productId: 'potato' },
      { written: 'Alu Sada Peti', productId: 'alu-silver', sellingOptionId: 'no-such-option' },
      { written: '.', productId: 'alu-silver' },
      { written: 'Alu Sada Peti', productId: 'alu-silver', sellingOptionId: 'alu-box' },
    ]);
    expect(saved).toEqual([expect.objectContaining({ normalized: 'alu sada peti', sellingOptionId: 'alu-box' })]);
    expect(rows).toHaveLength(1);
  });

  it('keeps each shop to its own names', async () => {
    const { service } = setup();
    await service.learn('user-1', 'shop-1', [{ written: 'Alu Sada', productId: 'alu-silver' }]);
    expect(await service.list('user-1', 'shop-2')).toEqual([]);
    expect(await service.list('user-1', 'shop-1')).toHaveLength(1);
  });

  it('deletes a name only in its own shop', async () => {
    const { service, rows } = setup();
    const [alias] = await service.learn('user-1', 'shop-1', [{ written: 'Alu Sada', productId: 'alu-silver' }]);
    await expect(service.remove('user-1', 'shop-2', alias.id)).rejects.toBeInstanceOf(NotFoundException);
    await service.remove('user-1', 'shop-1', alias.id);
    expect(rows).toHaveLength(0);
  });

  it('needs product edit rights to delete a name', async () => {
    const { service } = setup('SALESPERSON');
    await expect(service.remove('user-1', 'shop-1', 'alias-1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('maps each endpoint to its permission', () => {
    expect(operationPermission('ProductAliasesController', 'list')).toBe('products.view');
    expect(operationPermission('ProductAliasesController', 'learn')).toBe('sales.create');
    expect(operationPermission('ProductAliasesController', 'remove')).toBe('products.update');
    expect(operationPermission('ProductAliasesController', 'other')).toBeNull();
  });
});
