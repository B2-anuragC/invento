vi.mock('../activity/activity-log.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../activity/activity-log.js')>()), recordActivity: vi.fn() }));
import { DEFAULT_ROLE_PERMISSIONS, type BillImportRecord } from '@invento/shared';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { recordActivity } from '../activity/activity-log.js';
import { ImportsService, importRequestId } from './imports.service.js';

const decimal = (value: string) => new Prisma.Decimal(value);

function setup(options: { role?: string; customers?: { id: string; name: string; phone: string | null; status: string }[]; importedRequestIds?: string[]; products?: Record<string, unknown>[]; existingProducts?: { id: string; sku: string; barcode: string | null }[] } = {}) {
  const role = options.role ?? 'OWNER';
  const products = options.products ?? [
    { id: 'p-rice', sku: 'RICE-1', name: 'Rice', status: 'ACTIVE', sellingPrice: decimal('50'), purchasePrice: decimal('40'), piecesPerUnit: null, inventory: { quantity: decimal('5') } },
    { id: 'p-oil', sku: 'OIL-1', name: 'Oil', status: 'ACTIVE', sellingPrice: decimal('120'), purchasePrice: decimal('100'), piecesPerUnit: null, inventory: null },
  ];
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ isActive: true, isPlatformAdmin: false })) },
    businessUser: { findUnique: vi.fn(async () => ({ role, isActive: true, business: { isActive: true }, roleDefinition: { permissions: [...(DEFAULT_ROLE_PERMISSIONS[role] ?? [])] } })) },
    business: { findUniqueOrThrow: vi.fn(async () => ({ gstin: null })), findUnique: vi.fn(async () => ({ status: 'ACTIVE' })) },
    product: {
      findMany: vi.fn(async (args: { select: Record<string, unknown> }) => ('inventory' in args.select ? products : options.existingProducts ?? [])),
    },
    customer: {
      findMany: vi.fn(async () => options.customers ?? []),
      findFirst: vi.fn(async () => ({ id: 'walk-in', status: 'ACTIVE' })),
    },
    supplier: { findMany: vi.fn(async () => []) },
    sale: { findMany: vi.fn(async () => (options.importedRequestIds ?? []).map((requestId) => ({ id: `sale-${requestId}`, requestId }))) },
    purchase: { findMany: vi.fn(async () => []) },
  };
  const sales = { create: vi.fn(async (_u: string, _b: string, input: { requestId: string }) => ({ id: `sale-${input.requestId}` })) };
  const purchases = { create: vi.fn(async () => ({ id: 'purchase-1' })) };
  const customers = { create: vi.fn(async (_u: string, _b: string, input: { name: string }) => ({ id: `customer-${input.name}` })) };
  const suppliers = { create: vi.fn(async () => ({ id: 'supplier-1' })) };
  const service = new ImportsService(prisma as never, {} as never, sales as never, purchases as never, customers as never, suppliers as never);
  return { service, prisma, sales, purchases, customers };
}

const bill = (extra: Partial<BillImportRecord> = {}): BillImportRecord => ({ rows: [2], billRef: 'INV-1', date: '2026-01-15', party: 'Ravi', lines: [{ row: 2, sku: 'RICE-1', quantity: '2' }], ...extra });

describe('ImportsService bills', () => {
  beforeEach(() => vi.mocked(recordActivity).mockClear());

  it("checks without saving and says a new customer will be added (IMP-02)", async () => {
    const { service, sales, customers } = setup();
    const { results } = await service.importBills('sale', 'user', 'business-a', true, [bill()]);
    expect(results).toEqual([{ rows: [2], status: 'ok', label: 'INV-1', message: 'Customer Ravi will be added.' }]);
    expect(sales.create).not.toHaveBeenCalled();
    expect(customers.create).not.toHaveBeenCalled();
  });

  it('reports unknown SKUs and products without stock set up (IMP-03)', async () => {
    const { service } = setup();
    const { results } = await service.importBills('sale', 'user', 'business-a', true, [bill({ lines: [{ row: 2, sku: 'NOPE', quantity: '1' }, { row: 3, sku: 'oil-1', quantity: '1' }] })]);
    expect(results[0].status).toBe('error');
    expect(results[0].message).toBe('Row 2: no product with SKU NOPE. Row 3: Oil has no opening stock yet. Record its opening stock first: on the product\'s page in the app, or Inventory › Stock action › Opening stock on the web.');
  });

  it('runs stock down across the file in date order on a dry run (IMP-04)', async () => {
    const { service } = setup();
    const { results } = await service.importBills('sale', 'user', 'business-a', true, [
      bill({ billRef: 'B', date: '2026-01-20', lines: [{ row: 3, sku: 'RICE-1', quantity: '2' }] }),
      bill({ billRef: 'A', date: '2026-01-10', lines: [{ row: 2, sku: 'RICE-1', quantity: '4' }] }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['error', 'ok']);
    expect(results[0].message).toContain('not enough stock of Rice (1 left');
  });

  it('skips bills imported before and creates the rest once, adding the customer once (IMP-05)', async () => {
    const first = bill();
    const { service, sales, customers } = setup({ importedRequestIds: [importRequestId('sale', first)] });
    const second = bill({ billRef: 'INV-2', rows: [3], amountPaid: '10', lines: [{ row: 3, sku: 'RICE-1', quantity: '1', price: '55' }] });
    const third = bill({ billRef: 'INV-3', rows: [4], lines: [{ row: 4, sku: 'RICE-1', quantity: '1' }] });
    const { results } = await service.importBills('sale', 'user', 'business-a', false, [first, second, third]);
    expect(results.map((r) => r.status)).toEqual(['exists', 'created', 'created']);
    expect(customers.create).toHaveBeenCalledTimes(1);
    expect(sales.create.mock.calls[0][2]).toMatchObject({ customerId: 'customer-Ravi', invoiceNumber: 'INV-2', amountPaid: '10', paymentMethod: 'CASH', chargeGst: false, items: [{ productId: 'p-rice', quantity: '1', sellingPrice: '55' }] });
    expect(sales.create.mock.calls[1][2]).toMatchObject({ payInFull: true, items: [{ sellingPrice: '50.00' }] });
    expect(recordActivity).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'SALES_IMPORTED', summary: '2 sales imported, 1 already there' }));
  });

  it('needs a phone to pick between customers of the same name (IMP-06)', async () => {
    const customers = [
      { id: 'c1', name: 'Ravi', phone: '98765 43210', status: 'ACTIVE' },
      { id: 'c2', name: 'ravi', phone: null, status: 'ACTIVE' },
    ];
    const { service, sales } = setup({ customers });
    const { results } = await service.importBills('sale', 'user', 'business-a', false, [bill(), bill({ billRef: 'INV-2', partyPhone: '+91 9876543210' })]);
    expect(results[0]).toMatchObject({ status: 'error', message: 'More than one customer has this name: add their phone to pick one.' });
    expect(results[1].status).toBe('created');
    expect(sales.create.mock.calls[0][2]).toMatchObject({ customerId: 'c1' });
  });

  it("refuses new customers when the user can't add them, and walk-in sales on credit (IMP-07)", async () => {
    const role = Object.entries(DEFAULT_ROLE_PERMISSIONS).find(([, p]) => p.includes('sales.create') && !p.includes('customers.create'))?.[0];
    if (role) {
      const { service } = setup({ role });
      const { results } = await service.importBills('sale', 'user', 'business-a', true, [bill()]);
      expect(results[0].message).toBe("Customer Ravi is not in your records, and you can't add customers.");
    }
    const { service } = setup();
    const { results } = await service.importBills('sale', 'user', 'business-a', true, [bill({ party: undefined, amountPaid: '0' })]);
    expect(results[0].message).toContain('walk-in sale must be paid in full');
  });

  it('turns a refused bill into a row error and keeps going (IMP-08)', async () => {
    const { service, sales } = setup({ customers: [{ id: 'c1', name: 'Ravi', phone: null, status: 'ACTIVE' }] });
    sales.create.mockRejectedValueOnce(new BadRequestException('Not enough stock of Rice: 1 left.'));
    const { results } = await service.importBills('sale', 'user', 'business-a', false, [bill(), bill({ billRef: 'INV-2' })]);
    expect(results.map((r) => [r.status, r.message])).toEqual([
      ['error', 'Not enough stock of Rice: 1 left.'],
      ['created', undefined],
    ]);
  });
});

describe('ImportsService products', () => {
  it('marks SKUs already in the shop as existing and taken barcodes as errors (IMP-09)', async () => {
    const { service } = setup({ existingProducts: [{ id: 'p1', sku: 'RICE-1', barcode: '890' }] });
    const base = { name: 'Rice', unit: 'KG', purchasePrice: '40', sellingPrice: '50', minimumStock: '0' };
    const { results } = await service.importProducts('user', 'business-a', true, [
      { ...base, row: 2, sku: 'rice-1' },
      { ...base, row: 3, sku: 'DAL-1', barcode: '890' },
      { ...base, row: 4, sku: 'SUGAR-1', openingStock: '5' },
    ]);
    expect(results.map((r) => [r.rows[0], r.status])).toEqual([
      [2, 'exists'],
      [3, 'error'],
      [4, 'ok'],
    ]);
  });
});
