// Activity lines have their own tests (src/activity); here they are not the subject.
vi.mock('../activity/activity-log.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../activity/activity-log.js')>()), recordActivity: vi.fn() }));
import { DEFAULT_ROLE_PERMISSIONS } from '@invento/shared';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { InventoryService } from '../inventory/inventory.service.js';
import { PurchasesService } from './purchases.service.js';

type InventoryRow = { id: string; businessId: string; productId: string; quantity: Prisma.Decimal };

function createFakeEnvironment(
  options: {
    role?: string;
    isActive?: boolean;
    supplier?: { id: string; businessId: string; status: string; categories?: string[]; productIds?: string[] } | null;
    products?: { id: string; businessId: string; status: string; name: string; unit?: string; piecesPerUnit?: number; gstRate?: string }[];
    openingStock?: Record<string, string>;
    failInventoryOnProductId?: string;
  } = {},
) {
  const role = options.role ?? 'OWNER';
  const isActive = options.isActive ?? true;
  const supplier = options.supplier === undefined ? { id: 'supplier-a', businessId: 'business-a', status: 'ACTIVE' } : options.supplier;
  const products = options.products ?? [{ id: 'product-a', businessId: 'business-a', status: 'ACTIVE', name: 'Rice', unit: 'KG' }];

  const store: {
    purchases: Record<string, unknown>;
    purchaseItems: unknown[];
    inventory: Record<string, InventoryRow>;
    inventoryTransactions: unknown[];
    counters: Record<string, number>;
  } = { purchases: {}, purchaseItems: [], inventory: {}, inventoryTransactions: [], counters: {} };

  for (const [productId, quantity] of Object.entries(options.openingStock ?? { 'product-a': '100.000' })) {
    store.inventory[productId] = { id: `inventory-${productId}`, businessId: 'business-a', productId, quantity: new Prisma.Decimal(quantity) };
  }

  function buildTxClient() {
    return {
      $queryRaw: vi.fn(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        // Invoice counter: INSERT ... ON CONFLICT DO UPDATE ... RETURNING "lastNumber".
        if (query?.strings?.join('').includes('document_counters')) {
          const key = (query.values ?? []).slice(0, 3).join('|');
          store.counters[key] = (store.counters[key] ?? 0) + 1;
          return [{ lastNumber: store.counters[key] }];
        }
        const productId = query?.values?.[0] as string | undefined;
        if (options.failInventoryOnProductId && options.failInventoryOnProductId === productId) throw new Error('Simulated inventory failure');
        const row = productId ? store.inventory[productId] : undefined;
        return row ? [{ id: row.id, quantity: row.quantity }] : [];
      }),
      inventory: {
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: { quantity: Prisma.Decimal } }) => {
          const row = Object.values(store.inventory).find((r) => r.id === where.id);
          if (row) row.quantity = data.quantity;
          return row;
        }),
      },
      inventoryTransaction: {
        create: vi.fn(async ({ data }: { data: unknown }) => {
          store.inventoryTransactions.push(data);
          return data;
        }),
      },
      business: { findUniqueOrThrow: vi.fn(async () => ({ invoicePrefix: 'INV', purchasePrefix: 'PUR' })) },
      purchase: {
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          Object.assign(store.purchases[where.id] as Record<string, unknown>, data);
          return store.purchases[where.id];
        }),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const purchase = { id: 'purchase-a', returnedTotal: new Prisma.Decimal(0), ...data };
          store.purchases[purchase.id] = purchase;
          return purchase;
        }),
        findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
          const purchase = store.purchases[where.id];
          if (!purchase) throw new Error('not found');
          return { ...purchase, items: store.purchaseItems, supplier };
        }),
      },
      purchaseItem: {
        createMany: vi.fn(async ({ data }: { data: unknown[] }) => {
          store.purchaseItems.push(...data);
          return { count: data.length };
        }),
      },
    };
  }

  const txClient = buildTxClient();

  const prisma = {
    businessUser: { findUnique: vi.fn(async () => (isActive ? { business: { isActive: true }, isActive, role, roleDefinition: { permissions: [...(DEFAULT_ROLE_PERMISSIONS[role] ?? [])] } } : { isActive: false, role })) },
    supplier: { findFirst: vi.fn(async () => supplier) },
    product: { findFirst: vi.fn(async ({ where }: { where: { id: string } }) => products.find((p) => p.id === where.id)), findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => products.filter((p) => where.id.in.includes(p.id))) },
    purchase: { findFirst: vi.fn(async () => null) },
    // Simulates real Postgres transaction semantics: writes made during the
    // callback are staged into a snapshot and only merged into the
    // persistent `store` if the callback resolves. If it throws, the
    // snapshot is discarded and `store` is left exactly as it was before.
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      // JSON copy: decimals in stored purchases cannot be structured-cloned.
      const snapshotBefore = JSON.parse(JSON.stringify({
        purchases: store.purchases,
        purchaseItems: store.purchaseItems,
        inventory: Object.fromEntries(Object.entries(store.inventory).map(([id, row]) => [id, { ...row, quantity: row.quantity.toString() }])),
        inventoryTransactions: store.inventoryTransactions,
        counters: store.counters,
      }));
      try {
        return await callback(txClient);
      } catch (error) {
        store.purchases = snapshotBefore.purchases;
        store.purchaseItems = snapshotBefore.purchaseItems;
        store.inventory = Object.fromEntries(
          Object.entries(snapshotBefore.inventory as Record<string, InventoryRow>).map(([id, row]) => [id, { ...row, quantity: new Prisma.Decimal(row.quantity) }]),
        );
        store.inventoryTransactions = snapshotBefore.inventoryTransactions;
        store.counters = snapshotBefore.counters;
        throw error;
      }
    }),
  };
  // Stock movements read the product on the bill's own transaction.
  Object.assign(txClient, { product: prisma.product });

  const inventory = new InventoryService(prisma as never);
  const service = new PurchasesService(prisma as never, inventory);

  return { prisma, store, service };
}

const purchaseInput = {
  supplierId: 'supplier-a',
  invoiceNumber: 'INV-001',
  purchaseDate: '2026-01-15',
  items: [{ productId: 'product-a', quantity: '50.000', purchasePrice: '40.00' }],
};

describe('PurchasesService', () => {
  it('numbers purchases in their own PUR series and keeps the supplier invoice number', async () => {
    const { service, store } = createFakeEnvironment();
    const first = await service.create('user-a', 'business-a', purchaseInput);
    const second = await service.create('user-a', 'business-a', { ...purchaseInput, purchaseDate: '2026-04-01T00:00:00+05:30' });
    expect(first).toMatchObject({ documentNumber: 'PUR/2025-26/0001', invoiceNumber: purchaseInput.invoiceNumber });
    expect(second).toMatchObject({ documentNumber: 'PUR/2026-27/0001' });
    expect(Object.keys(store.counters).sort()).toEqual(['business-a|PURCHASE|2025-26', 'business-a|PURCHASE|2026-27']);
  });

  it('rejects a purchase dated more than a day in the future without using a number', async () => {
    const { service, store } = createFakeEnvironment();
    await expect(service.create('user-a', 'business-a', { ...purchaseInput, purchaseDate: new Date(Date.now() + 3 * 86400000).toISOString() })).rejects.toThrow('in the future');
    expect(store.counters).toEqual({});
  });

  it('hides purchase totals, unit costs and debit note amounts from members when access is disabled', async () => {
    const purchase = {
      id: 'purchase-a',
      total: new Prisma.Decimal('120'),
      returnedTotal: new Prisma.Decimal('24'),
      items: [{ id: 'item-a', purchasePrice: new Prisma.Decimal('12'), lineTotal: new Prisma.Decimal('120'), quantity: new Prisma.Decimal('10'), returnItems: [{ quantity: new Prisma.Decimal('2') }] }],
      returns: [{ id: 'return-a', documentNumber: 'DN/2026-27/0001', subtotal: new Prisma.Decimal('24'), taxTotal: new Prisma.Decimal('0'), total: new Prisma.Decimal('24'), refundAmount: new Prisma.Decimal('24'), refundMethod: 'CASH', items: [{ id: 'line-a', quantity: new Prisma.Decimal('2'), lineTotal: new Prisma.Decimal('24'), taxAmount: new Prisma.Decimal('0') }] }],
    };
    const prisma = {
      businessUser: { findUnique: vi.fn().mockResolvedValue({ business: { isActive: true }, isActive: true, role: 'MEMBER', roleDefinition: { permissions: DEFAULT_ROLE_PERMISSIONS.MEMBER.filter(p => p !== 'pricing.view') } }) },
      business: { findUnique: vi.fn().mockResolvedValue({ membersCanViewPurchasePrice: false }) },
      purchase: { findMany: vi.fn().mockResolvedValue([purchase]) },
    };
    const result = await new PurchasesService(prisma as never, {} as never).list('user-a', 'business-a', {});
    expect(result).toEqual([{
      id: 'purchase-a',
      items: [{ id: 'item-a', quantity: new Prisma.Decimal('10'), returnedQuantity: new Prisma.Decimal('2') }],
      returns: [{ id: 'return-a', documentNumber: 'DN/2026-27/0001', items: [{ id: 'line-a', quantity: new Prisma.Decimal('2') }] }],
    }]);
  });

  it('charges GST at product rates unless the supplier charged none', async () => {
    const products = [{ id: 'product-a', businessId: 'business-a', status: 'ACTIVE', name: 'Glass', unit: 'KG', gstRate: '18' }];
    const items = [{ productId: 'product-a', quantity: '1.000', purchasePrice: '100.00' }];
    const { service, store } = createFakeEnvironment({ products });
    // Missing (an older app's queued bill): charged as before.
    const amounts = (purchase: Record<string, unknown>) => [purchase.chargeGst, String(purchase.taxTotal), String(purchase.total)];
    expect(amounts(await service.create('user-a', 'business-a', { ...purchaseInput, items }) as Record<string, unknown>)).toEqual([true, '18', '118']);
    expect(amounts(await service.create('user-a', 'business-a', { ...purchaseInput, items, chargeGst: false, expectedTotal: '100.00' }) as Record<string, unknown>)).toEqual([false, '0', '100']);
    expect(store.purchaseItems.slice(-1)).toEqual([expect.objectContaining({ gstRate: new Prisma.Decimal(0), taxAmount: new Prisma.Decimal(0) })]);
  });

  it('creates a purchase, purchase items, and increases inventory via a PURCHASE transaction', async () => {
    const { store, service } = createFakeEnvironment();

    const result = await service.create('user-a', 'business-a', purchaseInput);

    expect(result.total?.toString()).toBe('2000');
    expect(store.purchaseItems).toHaveLength(1);
    expect(store.inventory['product-a'].quantity.toString()).toBe('150');
    expect(store.inventoryTransactions).toHaveLength(1);
    expect((store.inventoryTransactions[0] as { type: string }).type).toBe('PURCHASE');
  });

  it('supports multiple purchase items and computes the correct purchase total', async () => {
    const { store, service } = createFakeEnvironment({
      products: [
        { id: 'product-a', businessId: 'business-a', status: 'ACTIVE', name: 'Rice' },
        { id: 'product-b', businessId: 'business-a', status: 'ACTIVE', name: 'Sugar' },
      ],
      openingStock: { 'product-a': '100.000', 'product-b': '20.000' },
    });

    const result = await service.create('user-a', 'business-a', {
      ...purchaseInput,
      items: [
        { productId: 'product-a', quantity: '50.000', purchasePrice: '40.00' },
        { productId: 'product-b', quantity: '10.000', purchasePrice: '30.00' },
      ],
    });

    expect(result.total?.toString()).toBe('2300');
    expect(store.purchaseItems).toHaveLength(2);
    expect(store.inventory['product-a'].quantity.toString()).toBe('150');
    expect(store.inventory['product-b'].quantity.toString()).toBe('30');
    expect(store.inventoryTransactions).toHaveLength(2);
  });

  it('rejects a purchase for a supplier outside the business (tenant isolation)', async () => {
    const { service } = createFakeEnvironment({ supplier: null });

    await expect(service.create('user-a', 'business-a', purchaseInput)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a purchase for an inactive supplier', async () => {
    const { service } = createFakeEnvironment({ supplier: { id: 'supplier-a', businessId: 'business-a', status: 'INACTIVE' } });

    await expect(service.create('user-a', 'business-a', purchaseInput)).rejects.toBeInstanceOf(ConflictException);
  });

  it("refuses a product off the supplier's list and says where to update it", async () => {
    const { service } = createFakeEnvironment({ supplier: { id: 'supplier-a', businessId: 'business-a', status: 'ACTIVE', productIds: ['product-z'] } });

    await expect(service.create('user-a', 'business-a', purchaseInput)).rejects.toThrow(
      "This product is not assigned to the selected supplier. Update the supplier's product list (People in the app, or Suppliers on the web).",
    );
  });

  it('rejects a purchase referencing a product outside the business', async () => {
    const { service } = createFakeEnvironment({ products: [] });

    await expect(service.create('user-a', 'business-a', purchaseInput)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a purchase referencing an inactive product', async () => {
    const { service } = createFakeEnvironment({ products: [{ id: 'product-a', businessId: 'business-a', status: 'INACTIVE', name: 'Rice' }] });

    await expect(service.create('user-a', 'business-a', purchaseInput)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects fractional quantity for piece-based products', async () => {
    const { service, prisma } = createFakeEnvironment({
      products: [{ id: 'product-a', businessId: 'business-a', status: 'ACTIVE', name: 'Handle', unit: 'PIECE' }],
    });
    await expect(service.create('user-a', 'business-a', {
      ...purchaseInput,
      items: [{ ...purchaseInput.items[0], quantity: '1.5' }],
    })).rejects.toThrow('whole pieces');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an invalid (non-positive) quantity', async () => {
    const { service } = createFakeEnvironment();

    await expect(
      service.create('user-a', 'business-a', { ...purchaseInput, items: [{ productId: 'product-a', quantity: '0.000', purchasePrice: '40.00' }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an invalid (non-positive) purchase price', async () => {
    const { service } = createFakeEnvironment();

    await expect(
      service.create('user-a', 'business-a', { ...purchaseInput, items: [{ productId: 'product-a', quantity: '10.000', purchasePrice: '0.00' }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate products within the same purchase', async () => {
    const { service } = createFakeEnvironment();

    await expect(
      service.create('user-a', 'business-a', {
        ...purchaseInput,
        items: [
          { productId: 'product-a', quantity: '10.000', purchasePrice: '40.00' },
          { productId: 'product-a', quantity: '5.000', purchasePrice: '40.00' },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a member without manager permissions from creating a purchase', async () => {
    const { service } = createFakeEnvironment({ role: 'MEMBER' });

    await expect(service.create('user-a', 'business-a', purchaseInput)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rolls back the entire purchase (purchase, items, inventory transactions, inventory projection) when an inventory operation fails mid-transaction', async () => {
    const { store, service } = createFakeEnvironment({
      products: [
        { id: 'product-a', businessId: 'business-a', status: 'ACTIVE', name: 'Rice' },
        { id: 'product-b', businessId: 'business-a', status: 'ACTIVE', name: 'Sugar' },
      ],
      openingStock: { 'product-a': '100.000', 'product-b': '20.000' },
      failInventoryOnProductId: 'product-b',
    });

    await expect(
      service.create('user-a', 'business-a', {
        ...purchaseInput,
        items: [
          { productId: 'product-a', quantity: '50.000', purchasePrice: '40.00' },
          { productId: 'product-b', quantity: '10.000', purchasePrice: '30.00' },
        ],
      }),
    ).rejects.toThrow();

    // The failure occurs on the second item (product-b), after the Purchase
    // record, PurchaseItems, and the first item's inventory movement
    // (product-a) have already been written inside the transaction. A real
    // Postgres transaction rolls back ALL of these together — verify none of
    // them persisted, not just the failed item.
    expect(Object.keys(store.purchases)).toHaveLength(0);
    expect(store.purchaseItems).toHaveLength(0);
    expect(store.inventory['product-a'].quantity.toString()).toBe('100');
    expect(store.inventory['product-b'].quantity.toString()).toBe('20');
    expect(store.inventoryTransactions).toHaveLength(0);
  });
});


describe('Offline total confirmation', () => {
  it('rejects a changed total before creating any transaction or stock movement', async () => {
    const { service, store } = createFakeEnvironment();
    await expect(service.create('user-a', 'business-a', { ...purchaseInput, expectedTotal: '0.01' })).rejects.toBeInstanceOf(ConflictException);
    expect(Object.keys(store.purchases)).toHaveLength(0);
    expect(store.inventoryTransactions).toHaveLength(0);
  });
});
