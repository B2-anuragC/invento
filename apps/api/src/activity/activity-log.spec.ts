import { Prisma } from '@prisma/client';
import { supportAccess } from '../auth/business-access.js';
import { inTransaction, recordActivity, SUMMARY_MAX } from './activity-log.js';
import { billSummary, changedFields, money, stockSummary } from './activity-summary.js';

const entry = { businessId: 'shop-a', actorId: 'user-a', action: 'PRODUCT_CREATED', entityType: 'product', entityId: 'p1', summary: 'Rice (R-1)' };

describe('recordActivity', () => {
  it('stores the line, not marked as support (ACT-01)', async () => {
    const create = vi.fn().mockResolvedValue({});
    await recordActivity({ activityLog: { create } } as never, entry);
    expect(create).toHaveBeenCalledWith({ data: { ...entry, viaSupport: false } });
  });

  it('marks changes made through platform support for that user and shop only (ACT-02)', async () => {
    const create = vi.fn().mockResolvedValue({});
    const client = { activityLog: { create } } as never;
    await supportAccess.run({ userId: 'user-a', businessId: 'shop-a' }, () => recordActivity(client, entry));
    await supportAccess.run({ userId: 'user-b', businessId: 'shop-a' }, () => recordActivity(client, entry));
    await supportAccess.run({ userId: 'user-a', businessId: 'shop-b' }, () => recordActivity(client, entry));
    expect(create.mock.calls.map(([arg]) => arg.data.viaSupport)).toEqual([true, false, false]);
  });

  it('cuts long summaries to 300 characters (ACT-03)', async () => {
    const create = vi.fn().mockResolvedValue({});
    await recordActivity({ activityLog: { create } } as never, { ...entry, summary: 'x'.repeat(400) });
    const { summary } = create.mock.calls[0][0].data;
    expect(SUMMARY_MAX).toBe(300);
    expect(summary).toHaveLength(300);
    expect(summary.endsWith('…')).toBe(true);
  });
});

describe('inTransaction (ACT-04)', () => {
  it('runs directly on a transaction client (mobile sync)', async () => {
    const tx = { product: {} };
    await expect(inTransaction(tx as never, async (client) => client)).resolves.toBe(tx);
  });

  it('opens a transaction on a normal client', async () => {
    const tx = { inner: true };
    const prisma = { $transaction: vi.fn((fn: (c: unknown) => unknown) => fn(tx)) };
    await expect(inTransaction(prisma as never, async (client) => client)).resolves.toBe(tx);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });
});

describe('summaries', () => {
  it('names only the fields whose value changed (ACT-05)', () => {
    const labels = { sellingPrice: 'selling price', name: 'name', gstRate: 'GST rate' };
    expect(changedFields({ sellingPrice: '10', name: 'A', gstRate: '5' }, { sellingPrice: '12.00', name: 'A' }, labels)).toEqual(['selling price']);
    expect(changedFields({ sellingPrice: '10.00', gstRate: null }, { sellingPrice: '10', gstRate: undefined }, labels)).toEqual([]);
    expect(changedFields({ name: 'A' }, { name: 'A', unknownField: 'x' }, labels)).toEqual([]);
    // A stored Decimal and the same value sent as text are equal.
    expect(changedFields({ gstRate: new Prisma.Decimal('5') }, { gstRate: '5.00' }, labels)).toEqual([]);
  });

  it('formats rupees with Indian grouping (ACT-06)', () => {
    expect(money('1250')).toBe('₹1,250.00');
    expect(money('1250000')).toBe('₹12,50,000.00');
  });

  it('summarises a bill, falling back to its reference (ACT-07)', () => {
    expect(billSummary({ documentNumber: 'INV/2026-27/0012', invoiceNumber: null, total: '1250' }, 'Walk-in customer')).toBe('INV/2026-27/0012 · ₹1,250.00 · Walk-in customer');
    expect(billSummary({ documentNumber: null, invoiceNumber: 'A-7', total: '10' }, 'Ravi')).toBe('A-7 · ₹10.00 · Ravi');
  });

  it('summarises a stock change with before and after (ACT-08)', () => {
    expect(stockSummary({ name: 'Rice', sku: 'R-1', unit: 'KG' }, 'DAMAGE', '-2', '10', '8')).toBe('Rice (R-1) · Damaged −2 kg · stock 10 → 8 kg');
    expect(stockSummary({ name: 'Pen', sku: 'P', unit: 'PIECE' }, 'OPENING_STOCK', '25', null, '25')).toBe('Pen (P) · Opening stock 25 pieces');
  });
});
