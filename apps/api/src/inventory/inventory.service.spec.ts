// Activity lines have their own tests (src/activity); here they are not the subject.
vi.mock('../activity/activity-log.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../activity/activity-log.js')>()), recordActivity: vi.fn() }));
import { DEFAULT_ROLE_PERMISSIONS } from '@invento/shared';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { InventoryTransactionType, Prisma } from '@prisma/client';
import { InventoryService } from './inventory.service.js';

type InventoryRow = { id: string; businessId: string; productId: string; quantity: Prisma.Decimal };

function createFakePrisma(options: { role?: string; isActive?: boolean; product?: { id: string; businessId: string; unit?: string; piecesPerUnit?: number } | null; failOpeningStockConflict?: boolean } = {}) {
  const role = options.role ?? 'OWNER';
  const isActive = options.isActive ?? true;
  const product = options.product === undefined ? { id: 'product-a', businessId: 'business-a' } : options.product;

  const store: { inventory: InventoryRow | null; transactions: unknown[] } = {
    inventory: null,
    transactions: [],
  };

  function buildClient() {
    return {
      $queryRaw: vi.fn(async () => (store.inventory ? [{ id: store.inventory.id, quantity: store.inventory.quantity }] : [])),
      inventory: {
        create: vi.fn(async ({ data }: { data: { businessId: string; productId: string; quantity: Prisma.Decimal } }) => {
          if (options.failOpeningStockConflict) {
            throw new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: '5.0.0' });
          }
          store.inventory = { id: 'inventory-a', ...data };
          return store.inventory;
        }),
        update: vi.fn(async ({ data }: { data: { quantity: Prisma.Decimal } }) => {
          if (store.inventory) store.inventory.quantity = data.quantity;
          return store.inventory;
        }),
        findMany: vi.fn(async () => (store.inventory ? [store.inventory] : [])),
        findUnique: vi.fn(async () => store.inventory),
      },
      inventoryTransaction: {
        create: vi.fn(async ({ data }: { data: unknown }) => {
          store.transactions.push(data);
          return data;
        }),
        findMany: vi.fn(async () => store.transactions),
        findUnique: vi.fn(async ({ where }: { where: { businessId_requestId: { businessId: string; requestId: string } } }) =>
          (store.transactions as { businessId: string; requestId?: string }[]).find((row) => row.businessId === where.businessId_requestId.businessId && row.requestId === where.businessId_requestId.requestId) ?? null),
      },
    };
  }

  const productReader = () => ({ findFirst: vi.fn(async () => product) });
  const txClient = { ...buildClient(), product: productReader() };

  const prisma = {
    businessUser: { findUnique: vi.fn(async () => (isActive ? { business: { isActive: true }, isActive, role, roleDefinition: { permissions: [...(DEFAULT_ROLE_PERMISSIONS[role] ?? [])] } } : { isActive: false, role })) },
    product: productReader(),
    inventory: txClient.inventory,
    inventoryTransaction: txClient.inventoryTransaction,
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(txClient)),
  };

  return { prisma, store, txClient };
}

describe('InventoryService', () => {
  it.each(['-1', '0', 'NaN', 'Infinity', 'invalid', '0.0001', '1000000000'])('rejects invalid internal movement quantity %s before writes', async (quantity) => {
    const { prisma, store, txClient } = createFakePrisma();
    const service = new InventoryService(prisma as never);
    const input = { businessId: 'business-a', productId: 'product-a', userId: 'user-a', type: InventoryTransactionType.SALE, quantity };
    await expect(service.applyMovement(input)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.applyMovement(input, txClient as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(txClient.$queryRaw).not.toHaveBeenCalled();
    expect(store.transactions).toEqual([]);
  });

  it('allows zero opening stock but rejects invalid Decimal quantities', async () => {
    const { prisma, txClient } = createFakePrisma();
    const service = new InventoryService(prisma as never);
    const input = { businessId: 'business-a', productId: 'product-a', userId: 'user-a' };
    for (const quantity of ['-1', 'NaN', 'Infinity', '0.0001', '1000000000']) {
      await expect(service.recordOpeningStock({ ...input, quantity: new Prisma.Decimal(quantity) }, txClient as never)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(txClient.inventory.create).not.toHaveBeenCalled();
    const result = await service.recordOpeningStock({ ...input, quantity: '0' }, txClient as never);
    expect(result.quantity.toString()).toBe('0');
  });

  it('records opening stock and creates the projection plus ledger entry', async () => {
    const { prisma, store } = createFakePrisma();
    const service = new InventoryService(prisma as never);

    const result = await service.openingStock('user-a', 'business-a', { productId: 'product-a', quantity: '100.000' });

    expect(result.quantity.toString()).toBe('100');
    expect(store.transactions).toHaveLength(1);
    expect((store.transactions[0] as { type: string }).type).toBe('OPENING_STOCK');
  });

  it('rejects opening stock when it has already been recorded', async () => {
    const { prisma } = createFakePrisma({ failOpeningStockConflict: true });
    const service = new InventoryService(prisma as never);

    await expect(service.openingStock('user-a', 'business-a', { productId: 'product-a', quantity: '100.000' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('applies the mandatory verification sequence: 100 + 50 - 20 - 5 = 125', async () => {
    const { prisma } = createFakePrisma();
    const service = new InventoryService(prisma as never);

    await service.openingStock('user-a', 'business-a', { productId: 'product-a', quantity: '100.000' });
    await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '50.000' });
    await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_OUT', quantity: '20.000' });
    const last = await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'DAMAGE', quantity: '5.000' });

    expect(last.balanceAfter.toString()).toBe('125');

    const current = await service.get('user-a', 'business-a', 'product-a');
    expect(current.quantity.toString()).toBe('125');
  });

  it('applies an adjustment sent again with the same requestId only once (a retry after a lost response)', async () => {
    const { prisma, store } = createFakePrisma();
    const service = new InventoryService(prisma as never);
    await service.openingStock('user-a', 'business-a', { productId: 'product-a', quantity: '10.000' });
    const first = await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'DAMAGE', quantity: '5', requestId: 'adjust-1' });
    const again = await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'DAMAGE', quantity: '5', requestId: 'adjust-1' });
    expect(first.balanceAfter.toString()).toBe('5');
    expect(again.balanceAfter.toString()).toBe('5');
    expect(store.inventory?.quantity.toString()).toBe('5');
    // A retried stock count is answered with the count already made, not refused as out of date.
    await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '1', expectedQuantity: '5', requestId: 'count-1' });
    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '1', expectedQuantity: '5', requestId: 'count-1' })).resolves.toBeTruthy();
    expect(store.inventory?.quantity.toString()).toBe('6');
  });

  it('rejects an adjustment that would make stock negative and leaves stock unchanged', async () => {
    const { prisma, store } = createFakePrisma();
    const service = new InventoryService(prisma as never);

    await service.openingStock('user-a', 'business-a', { productId: 'product-a', quantity: '10.000' });
    const transactionCountBefore = store.transactions.length;

    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_OUT', quantity: '20.000' })).rejects.toBeInstanceOf(BadRequestException);
    // The refusal names the product and what is left, so the person knows what to change.
    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_OUT', quantity: '20.000' })).rejects.toThrow(/^Not enough stock of .+: 10 left\.$/);

    expect(store.inventory?.quantity.toString()).toBe('10');
    expect(store.transactions).toHaveLength(transactionCountBefore);
  });

  it('applies a stock count only while the stock is still what the count was based on', async () => {
    const { prisma, store } = createFakePrisma({ product: { id: 'product-a', businessId: 'business-a', unit: 'DOZEN', piecesPerUnit: 12 } });
    const service = new InventoryService(prisma as never);

    await service.openingStock('user-a', 'business-a', { productId: 'product-a', quantity: '2' });
    const counted = await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'DAMAGE', quantity: '0.5', note: 'Counted 1.5', expectedQuantity: '2.000' });
    expect(counted.balanceAfter.toString()).toBe('1.5');
    expect(store.inventory?.quantity.toString()).toBe('18');

    const before = store.transactions.length;
    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '1', expectedQuantity: '2' })).rejects.toThrow('Stock changed while you were counting: it is now 1.5');
    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '1', expectedQuantity: '2' })).rejects.toBeInstanceOf(ConflictException);
    expect(store.transactions).toHaveLength(before);
    expect(store.inventory?.quantity.toString()).toBe('18');
  });

  it('counts a grouped product in whole pieces once a single piece has gone', async () => {
    const { prisma, store } = createFakePrisma({ product: { id: 'product-a', businessId: 'business-a', unit: 'DOZEN', piecesPerUnit: 12 } });
    const service = new InventoryService(prisma as never);

    await service.openingStock('user-a', 'business-a', { productId: 'product-a', quantity: '2' });
    const sold = await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_OUT', quantity: '1', unit: 'PIECE' });
    // 23 pieces show as 1.91666… dozen, which no three-decimal count can match.
    expect(sold.balanceAfter.toString()).toBe('1.9166666666666666667');
    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '1', expectedQuantity: '1.917' })).rejects.toBeInstanceOf(ConflictException);

    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '1', unit: 'PIECE', expectedQuantity: '24' })).rejects.toThrow('Stock changed while you were counting: it is now 23 pieces.');
    const counted = await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '1', unit: 'PIECE', note: 'Counted 2', expectedQuantity: '23' });
    expect(counted.balanceAfter.toString()).toBe('2');
    expect(store.inventory?.quantity.toString()).toBe('24');

    await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_OUT', quantity: '1', unit: 'PIECE' });
    await service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'DAMAGE', quantity: '23', unit: 'PIECE', note: 'Counted 0', expectedQuantity: '23' });
    expect(store.inventory?.quantity.toString()).toBe('0');
  });

  it('rejects adjustments before opening stock has been recorded', async () => {
    const { prisma } = createFakePrisma();
    const service = new InventoryService(prisma as never);

    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '5.000' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '5.000' })).rejects.toThrow(/ has no opening stock yet\. Record its opening stock first: on the product's page in the app, or Inventory › Stock action › Opening stock on the web\.$/);
  });

  it('enforces tenant isolation by rejecting products outside the business', async () => {
    const { prisma } = createFakePrisma({ product: null });
    const service = new InventoryService(prisma as never);

    await expect(service.openingStock('user-a', 'business-a', { productId: 'product-b', quantity: '10.000' })).rejects.toThrow();
  });

  it('rejects adjustments from members without manager permissions', async () => {
    const { prisma } = createFakePrisma({ role: 'MEMBER' });
    const service = new InventoryService(prisma as never);

    await expect(service.adjust('user-a', 'business-a', { productId: 'product-a', type: 'ADJUSTMENT_IN', quantity: '5.000' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows any active member to read current stock', async () => {
    const { prisma } = createFakePrisma({ role: 'MEMBER' });
    const service = new InventoryService(prisma as never);

    await expect(service.get('user-a', 'business-a', 'product-a')).resolves.toBeDefined();
  });

  describe('transaction composability', () => {
    it('applyMovement starts its own transaction when no tx client is provided (standalone behavior preserved)', async () => {
      const { prisma, store } = createFakePrisma();
      const service = new InventoryService(prisma as never);

      await service.recordOpeningStock({ businessId: 'business-a', productId: 'product-a', quantity: '100.000', userId: 'user-a' });
      await service.applyMovement({ businessId: 'business-a', productId: 'product-a', type: InventoryTransactionType.ADJUSTMENT_IN, quantity: '10.000', userId: 'user-a' });

      expect((prisma as { $transaction: ReturnType<typeof vi.fn> }).$transaction).toHaveBeenCalledTimes(2);
      expect(store.inventory?.quantity.toString()).toBe('110');
    });

    it('applyMovement joins an existing transaction client without starting a nested transaction', async () => {
      const { prisma, store, txClient } = createFakePrisma();
      const service = new InventoryService(prisma as never);

      await service.recordOpeningStock({ businessId: 'business-a', productId: 'product-a', quantity: '100.000', userId: 'user-a' });

      const transactionSpy = (prisma as { $transaction: ReturnType<typeof vi.fn> }).$transaction;
      transactionSpy.mockClear();

      const result = await service.applyMovement(
        { businessId: 'business-a', productId: 'product-a', type: InventoryTransactionType.PURCHASE, quantity: '25.000', userId: 'user-a' },
        txClient as never,
      );

      expect(transactionSpy).not.toHaveBeenCalled();
      expect(result.balanceAfter.toString()).toBe('125');
      expect(store.inventory?.quantity.toString()).toBe('125');
    });

    it('recordOpeningStock joins an existing transaction client without starting a nested transaction', async () => {
      const { prisma, txClient } = createFakePrisma();
      const service = new InventoryService(prisma as never);

      const transactionSpy = (prisma as { $transaction: ReturnType<typeof vi.fn> }).$transaction;

      const result = await service.recordOpeningStock({ businessId: 'business-a', productId: 'product-a', quantity: '100.000', userId: 'user-a' }, txClient as never);

      expect(transactionSpy).not.toHaveBeenCalled();
      expect(result.quantity.toString()).toBe('100');
    });

    it('reads the product on the caller transaction, never on a second connection', async () => {
      const { prisma, txClient } = createFakePrisma();
      const service = new InventoryService(prisma as never);
      const input = { businessId: 'business-a', productId: 'product-a', userId: 'user-a' };

      await service.recordOpeningStock({ ...input, quantity: '10.000' }, txClient as never);
      await service.applyMovement({ ...input, type: InventoryTransactionType.SALE, quantity: '1.000' }, txClient as never);

      expect(txClient.product.findFirst).toHaveBeenCalledTimes(2);
      expect(prisma.product.findFirst).not.toHaveBeenCalled();
    });

    it('propagates insufficient-stock rejection when composed inside a caller-provided transaction, without writing anything', async () => {
      const { prisma, store, txClient } = createFakePrisma();
      const service = new InventoryService(prisma as never);

      await service.recordOpeningStock({ businessId: 'business-a', productId: 'product-a', quantity: '10.000', userId: 'user-a' });
      const transactionsBefore = store.transactions.length;

      await expect(
        service.applyMovement({ businessId: 'business-a', productId: 'product-a', type: InventoryTransactionType.SALE, quantity: '20.000', userId: 'user-a' }, txClient as never),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(store.inventory?.quantity.toString()).toBe('10');
      expect(store.transactions).toHaveLength(transactionsBefore);
    });

    it('shares the same inflow/outflow determination for PURCHASE and SALE as ADJUSTMENT_IN/OUT', async () => {
      const { prisma, store } = createFakePrisma();
      const service = new InventoryService(prisma as never);

      await service.recordOpeningStock({ businessId: 'business-a', productId: 'product-a', quantity: '100.000', userId: 'user-a' });
      const purchase = await service.applyMovement({ businessId: 'business-a', productId: 'product-a', type: InventoryTransactionType.PURCHASE, quantity: '50.000', userId: 'user-a' });
      expect(purchase.balanceAfter.toString()).toBe('150');

      const sale = await service.applyMovement({ businessId: 'business-a', productId: 'product-a', type: InventoryTransactionType.SALE, quantity: '20.000', userId: 'user-a' });
      expect(sale.balanceAfter.toString()).toBe('130');
      expect(store.inventory?.quantity.toString()).toBe('130');
    });
  });
});


describe('Grouped inventory storage and presentation', () => {
  it('stores dozen stock in pieces and exposes stock and ledger in dozens', async () => {
    const { prisma, store } = createFakePrisma({ product: { id: 'product-a', businessId: 'business-a', unit: 'DOZEN', piecesPerUnit: 12 } });
    const service = new InventoryService(prisma as never);
    const input = { businessId: 'business-a', productId: 'product-a', userId: 'user-a' };
    const opening = await service.recordOpeningStock({ ...input, quantity: '2' });
    expect(opening.quantity.toString()).toBe('2');
    expect(store.inventory?.quantity.toString()).toBe('24');
    await service.applyMovement({ ...input, type: InventoryTransactionType.SALE, unit: 'PIECE', quantity: '3' });
    expect(store.inventory?.quantity.toString()).toBe('21');
    expect((await service.get('user-a', 'business-a', 'product-a')).quantity.toString()).toBe('1.75');
    const history = await service.history('user-a', 'business-a', 'product-a');
    expect(history[1].quantity.toString()).toBe('-0.25');
    expect(history[1].balanceAfter.toString()).toBe('1.75');
    await service.applyMovement({ ...input, type: InventoryTransactionType.PURCHASE, quantity: '1' });
    expect(store.inventory?.quantity.toString()).toBe('33');
  });

  it('rejects a grouped quantity representing a fractional piece', async () => {
    const { prisma, store } = createFakePrisma({ product: { id: 'product-a', businessId: 'business-a', unit: 'DOZEN', piecesPerUnit: 12 } });
    const service = new InventoryService(prisma as never);
    await expect(service.recordOpeningStock({ businessId: 'business-a', productId: 'product-a', userId: 'user-a', quantity: '0.1' })).rejects.toThrow('whole number of pieces');
    expect(store.inventory).toBeNull();
  });
});
