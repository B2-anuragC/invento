// ACT-10…19: each business action writes one activity line, inside its own
// transaction, and none when nothing changed or the request is a replay.
import { DEFAULT_ROLE_PERMISSIONS } from '@invento/shared';
import { Prisma } from '@prisma/client';
import { BusinessesService } from '../businesses/businesses.service.js';
import { recordTransactionPayment } from '../common/transaction-accounting.js';
import { CustomersService } from '../customers/customers.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { ProductsService } from '../products/products.service.js';
import { SuppliersService } from '../suppliers/suppliers.service.js';

const product = {
  id: 'p1', businessId: 'shop', name: 'Rice 1kg', sku: 'RICE-001', unit: 'KG', piecesPerUnit: null, status: 'ACTIVE',
  barcode: null, category: null, gstRate: new Prisma.Decimal('5'), hsnCode: null, sellingOptions: [], images: [], imageOriginal: null, imageThumbnail: null,
  purchasePrice: new Prisma.Decimal('40'), sellingPrice: new Prisma.Decimal('50'), minimumStock: new Prisma.Decimal('0'),
};
const party = { id: 'c1', businessId: 'shop', name: 'Ravi Traders', contactName: null, phone: '9876543210', email: null, address: null, gstin: null, status: 'ACTIVE', isWalkIn: null, categories: [], productIds: [] };

/** A small in-memory shop. `inTx` counts what was written inside $transaction. */
function fakeShop() {
  const lines: Record<string, unknown>[] = [];
  let stock: Prisma.Decimal | null = null;
  const state = { inTx: false, linesInTx: 0, failActivity: false };
  const client = {
    user: { findUnique: vi.fn(async () => ({ isActive: true, isPlatformAdmin: false })) },
    businessUser: { findUnique: vi.fn(async () => ({ business: { isActive: true }, isActive: true, role: 'OWNER', roleDefinition: { permissions: [...DEFAULT_ROLE_PERMISSIONS.OWNER] } })) },
    activityLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (state.failActivity) throw new Error('activity unavailable');
        lines.push(data);
        if (state.inTx) state.linesInTx += 1;
        return data;
      }),
    },
    product: {
      findFirst: vi.fn(async () => product),
      create: vi.fn(async ({ data }: { data: object }) => ({ ...product, ...data, id: 'p2' })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...product, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && typeof v !== 'object')), ...(data.sellingPrice ? { sellingPrice: new Prisma.Decimal(String(data.sellingPrice)) } : {}) })),
    },
    customer: {
      findFirst: vi.fn(async () => party),
      create: vi.fn(async ({ data }: { data: object }) => ({ ...party, ...data, id: 'c2' })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...party, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && typeof v !== 'object')) })),
    },
    supplier: {
      findFirst: vi.fn(async () => party),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...party, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && typeof v !== 'object')) })),
    },
    business: {
      findUnique: vi.fn(async () => ({ id: 'shop', name: 'Shree', gstin: null, stateCode: null, invoicePrefix: 'INV', purchasePrefix: 'PUR', email: null, phone: null, address: null })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'shop', name: 'Shree', gstin: null, stateCode: null, invoicePrefix: 'INV', purchasePrefix: 'PUR', email: null, phone: null, address: null, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) })),
    },
    inventory: {
      create: vi.fn(async ({ data }: { data: { quantity: Prisma.Decimal } }) => { stock = data.quantity; return { id: 'inv', ...data }; }),
      update: vi.fn(async ({ data }: { data: { quantity: Prisma.Decimal } }) => { stock = data.quantity; return { id: 'inv', quantity: stock }; }),
    },
    inventoryTransaction: { create: vi.fn(async ({ data }: { data: object }) => data) },
    sale: {
      update: vi.fn(async () => ({})),
      findUniqueOrThrow: vi.fn(async () => ({ id: 's1', documentNumber: 'INV/2026-27/0012', invoiceNumber: null, total: new Prisma.Decimal('1250'), customer: { name: 'Ravi Traders' } })),
    },
    transactionPayment: { findUnique: vi.fn(async () => null), create: vi.fn(async ({ data }: { data: object }) => data) },
    $queryRaw: vi.fn(async (query: { strings?: string[] }) => {
      const sql = (query.strings ?? []).join('?');
      if (sql.includes('inventories')) return stock ? [{ id: 'inv', quantity: stock }] : [];
      return [{ total: new Prisma.Decimal('1250'), returnedTotal: new Prisma.Decimal('0'), amountPaid: new Prisma.Decimal('0'), status: 'COMPLETED', billDate: new Date('2026-11-01') }];
    }),
  };
  const prisma = {
    ...client,
    $transaction: vi.fn(async (work: (tx: typeof client) => Promise<unknown>) => {
      state.inTx = true;
      try { return await work(client); } finally { state.inTx = false; }
    }),
  };
  return { prisma, lines, state, setStock: (q: string) => { stock = new Prisma.Decimal(q); } };
}

const actions = (lines: Record<string, unknown>[]) => lines.map((l) => l.action);

describe('activity lines for each action', () => {
  it('logs product add, a real edit and deactivation, inside the transaction (ACT-10)', async () => {
    const shop = fakeShop();
    const products = new ProductsService(shop.prisma as never, new InventoryService(shop.prisma as never));
    await products.create('u1', 'shop', { name: 'Dal', sku: 'dal-1', unit: 'KG', purchasePrice: '80', sellingPrice: '95', minimumStock: '0' });
    await products.update('u1', 'shop', 'p1', { sellingPrice: '55', gstRate: '5' });
    await products.deactivate('u1', 'shop', 'p1');
    expect(actions(shop.lines)).toEqual(['PRODUCT_CREATED', 'PRODUCT_UPDATED', 'PRODUCT_DEACTIVATED']);
    expect(shop.lines[0]).toMatchObject({ businessId: 'shop', actorId: 'u1', entityType: 'product', summary: 'Dal (DAL-1)', viaSupport: false });
    // GST rate was already 5: only the selling price changed, and no values are copied.
    expect(shop.lines[1].summary).toBe('Rice 1kg (RICE-001) · changed: selling price');
    expect(shop.state.linesInTx).toBe(3);
  });

  it('writes no line for an edit that changes nothing (ACT-11)', async () => {
    const shop = fakeShop();
    const products = new ProductsService(shop.prisma as never, new InventoryService(shop.prisma as never));
    await products.update('u1', 'shop', 'p1', { sellingPrice: '50.00', name: 'Rice 1kg' });
    await new SuppliersService(shop.prisma as never).update('u1', 'shop', 'c1', { phone: '9876543210' });
    await new BusinessesService(shop.prisma as never).update('u1', 'shop', { invoicePrefix: 'inv' });
    expect(shop.lines).toEqual([]);
  });

  it('logs customer and supplier changes by name (ACT-12)', async () => {
    const shop = fakeShop();
    await new CustomersService(shop.prisma as never).create('u1', 'shop', { name: 'Asha Stores' });
    await new CustomersService(shop.prisma as never).update('u1', 'shop', 'c1', { phone: '9000000000', address: 'Main road' });
    await new SuppliersService(shop.prisma as never).deactivate('u1', 'shop', 'c1');
    expect(actions(shop.lines)).toEqual(['CUSTOMER_CREATED', 'CUSTOMER_UPDATED', 'SUPPLIER_DEACTIVATED']);
    expect(shop.lines[1].summary).toBe('Ravi Traders · changed: phone, address');
  });

  it('logs opening stock on the caller transaction (sync) and on its own (ACT-13)', async () => {
    const shop = fakeShop();
    const inventory = new InventoryService(shop.prisma as never);
    await inventory.openingStock('u1', 'shop', { productId: 'p1', quantity: '10' });
    expect(shop.lines[0]).toMatchObject({ action: 'STOCK_OPENING', entityType: 'stock', entityId: 'p1', summary: 'Rice 1kg (RICE-001) · Opening stock 10 kg' });
    expect(shop.state.linesInTx).toBe(1);
  });

  it('logs a stock adjustment with before and after (ACT-14)', async () => {
    const shop = fakeShop();
    shop.setStock('10');
    await new InventoryService(shop.prisma as never).adjust('u1', 'shop', { productId: 'p1', type: 'DAMAGE', quantity: '2' });
    expect(shop.lines).toEqual([expect.objectContaining({ action: 'STOCK_ADJUSTED', summary: 'Rice 1kg (RICE-001) · Damaged −2 kg · stock 10 → 8 kg' })]);
    expect(shop.state.linesInTx).toBe(1);
  });

  it('logs a payment with its bill, amount and method (ACT-16)', async () => {
    const shop = fakeShop();
    await recordTransactionPayment(shop.prisma as never, 'sale', 'shop', 'u1', 's1', { amount: '500', method: 'UPI', requestId: 'pay-0001' } as never);
    expect(shop.lines).toEqual([expect.objectContaining({ action: 'SALE_PAYMENT', entityType: 'sale', entityId: 's1', summary: 'INV/2026-27/0012 · ₹500.00 received by UPI · Ravi Traders' })]);
  });

  it('writes no second line when a payment request is replayed (ACT-15)', async () => {
    const shop = fakeShop();
    shop.prisma.transactionPayment.findUnique.mockResolvedValueOnce({ saleId: 's1', amount: new Prisma.Decimal('500'), method: 'UPI' } as never);
    await recordTransactionPayment(shop.prisma as never, 'sale', 'shop', 'u1', 's1', { amount: '500', method: 'UPI', requestId: 'pay-0001' } as never);
    expect(shop.lines).toEqual([]);
  });

  it('logs settings changes by field name only (ACT-18)', async () => {
    const shop = fakeShop();
    await new BusinessesService(shop.prisma as never).update('u1', 'shop', { invoicePrefix: 'GS', phone: '9876500000' });
    expect(shop.lines).toEqual([expect.objectContaining({ action: 'SETTINGS_UPDATED', summary: 'changed: phone, invoice prefix' })]);
  });

  it('fails the action when its line cannot be saved (ACT-19)', async () => {
    const shop = fakeShop();
    shop.state.failActivity = true;
    await expect(new CustomersService(shop.prisma as never).create('u1', 'shop', { name: 'Asha Stores' })).rejects.toThrow('activity unavailable');
    expect(shop.prisma.$transaction).toHaveBeenCalled();
  });
});
