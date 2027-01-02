import { DEFAULT_ROLE_PERMISSIONS } from '@invento/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSession, CreateSaleInput, PurchaseRecord, SaleRecord } from './api';
import type { LocalRecord, OfflineSnapshot } from './offline-model';
import { applyAction, planAdjustment, planBillEdit, planBillReturn, planBusinessDetails, planCancel, planPayment } from './offline-actions';
import { buildOfflineTransaction } from './offline-transactions';

const disk = vi.hoisted(() => new Map<string, string>());
const rows = vi.hoisted(() => new Map<string, string>());
vi.mock('./offline-storage', async () => (await import('./test-support/memory-storage')).memoryStorage(disk, {}, rows));
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }));

const now = new Date('2026-10-20T10:00:00Z');
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A synced sale of 2 pieces at ₹10 + 18% GST (₹23.60), ₹10 paid, and a synced purchase of 4 at ₹5. */
function business(): OfflineSnapshot {
  const sale: SaleRecord = {
    id: 'sale_1', requestId: 'req_sale_1', status: 'COMPLETED', revision: 1, saleDate: '2026-10-16T10:00:00Z', paymentMethod: 'CASH',
    customer: { id: 'customer', name: 'Customer' }, subtotal: '20.00', discountTotal: '0.00', taxTotal: '3.60', total: '23.60', amountPaid: '10.00', returnedTotal: '0.00',
    payments: [{ id: 'pay_1', amount: '10.00', method: 'UPI', kind: 'PAYMENT', paidAt: '2026-10-16T10:00:00Z' }],
    items: [{ id: 'line_1', productId: 'product', quantity: '2', unit: 'PIECE', sellingPrice: '10.00', lineTotal: '20.00', discountAmount: '0.00', gstRate: '18', taxAmount: '3.60', stockQuantity: '2.000' } as SaleRecord['items'][number]],
  };
  const purchase: PurchaseRecord = {
    id: 'purchase_1', requestId: 'req_purchase_1', status: 'COMPLETED', revision: 1, purchaseDate: '2026-10-15T10:00:00Z',
    supplier: { id: 'supplier', name: 'Supplier' }, subtotal: '20.00', taxTotal: '3.60', total: '23.60', amountPaid: '0.00', returnedTotal: '0.00', payments: [],
    items: [{ id: 'pline_1', productId: 'product', quantity: '4', purchasePrice: '5.00', lineTotal: '20.00', gstRate: '18', taxAmount: '3.60' }],
  };
  return {
    schemaVersion: 1,
    business: { id: 'shop', name: 'Shop', gstin: '29ABCDE1234F1Z5', stateCode: '29' },
    access: { role: 'OWNER', permissions: [...DEFAULT_ROLE_PERMISSIONS.OWNER], membersCanViewPurchasePrice: true },
    downloadedAt: '2026-10-16T00:00:00Z',
    products: [{ id: 'product', name: 'Product', sku: 'SKU', unit: 'PIECE', sellingPrice: '10.00', purchasePrice: '5.00', gstRate: '18', status: 'ACTIVE', revision: 1 } as LocalRecord],
    customers: [{ id: 'customer', name: 'Customer', status: 'ACTIVE', revision: 1 } as LocalRecord],
    suppliers: [{ id: 'supplier', name: 'Supplier', status: 'ACTIVE', revision: 1 } as LocalRecord],
    inventory: [{ productId: 'product', quantity: '10', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' }],
    inventoryActivity: [],
    sales: [sale],
    purchases: [purchase],
  };
}
const applied = (view: OfflineSnapshot, plan: ReturnType<typeof planPayment>) => { const next = copy(view); applyAction(next, plan, 'op', now.toISOString()); return next; };

describe('payments on the phone', () => {
  it('adds the payment to the bill and queues the same request for the server', () => {
    const plan = planPayment(business(), 'sale', 'sale_1', { amount: '13.60', method: 'CASH', requestId: 'req_pay_2' }, now);
    expect(plan.request).toEqual({ method: 'POST', path: '/sales/{bill}/payments', body: { amount: '13.60', method: 'CASH', requestId: 'req_pay_2' } });
    expect(plan.record).toMatchObject({ amountPaid: '23.60' });
    expect(plan.record?.payments).toHaveLength(2);
    expect(applied(business(), plan).sales[0]).toMatchObject({ amountPaid: '23.60', id: 'sale_1' });
  });

  it('refuses more than what is left to pay, and a future date', () => {
    expect(() => planPayment(business(), 'sale', 'sale_1', { amount: '13.61', method: 'CASH', requestId: 'r' }, now)).toThrow('Payment exceeds the remaining balance.');
    expect(() => planPayment(business(), 'sale', 'sale_1', { amount: '1', method: 'CASH', requestId: 'r', paidAt: '2026-10-25T10:00:00Z' }, now)).toThrow('future');
  });
});

describe('cancelling on the phone', () => {
  it('puts a sale’s stock back and refunds what was paid by the last payment’s method', () => {
    const plan = planCancel(business(), 'sale', 'sale_1', { reason: 'Wrong customer' }, now);
    expect(plan.movements).toEqual([expect.objectContaining({ productId: 'product', quantity: 2, type: 'RETURN_IN' })]);
    expect(plan.record).toMatchObject({ status: 'CANCELLED', cancelReason: 'Wrong customer', amountPaid: '0.00' });
    expect(plan.record?.payments?.at(-1)).toMatchObject({ kind: 'REFUND', amount: '10.00', method: 'UPI' });
    const view = applied(business(), plan);
    expect(view.inventory[0].quantity).toBe(12);
    expect(view.inventoryActivity[0]).toMatchObject({ type: 'RETURN_IN', balanceAfter: 12 });
  });

  it('refuses a purchase whose stock was already sold', () => {
    const view = business();
    view.inventory[0].quantity = '3';
    expect(() => planCancel(view, 'purchase', 'purchase_1', { reason: 'Duplicate' }, now)).toThrow('already been sold or used');
  });
});

describe('returns on the phone', () => {
  it('reverses one piece in proportion, takes it off what is owed first, and brings stock back', () => {
    const plan = planBillReturn(business(), 'sale', 'sale_1', { requestId: 'req_return_1', items: [{ itemId: 'line_1', quantity: '1' }] }, now);
    // One of two pieces: ₹11.80 back. ₹13.60 was still owed, so nothing is refunded.
    expect(plan.record).toMatchObject({ returnedTotal: '11.80', netTotal: '11.80', amountPaid: '10.00' });
    expect(plan.record?.returns?.[0]).toMatchObject({ documentNumber: 'Pending sync', total: '11.80', refundAmount: '0.00' });
    expect(plan.record?.items[0]).toMatchObject({ returnedQuantity: '1' });
    expect(plan.movements).toEqual([expect.objectContaining({ quantity: 1, type: 'RETURN_IN' })]);
  });

  it('refuses more than what is left, and a bill that has not synced', () => {
    expect(() => planBillReturn(business(), 'sale', 'sale_1', { requestId: 'r', items: [{ itemId: 'line_1', quantity: '3' }] }, now)).toThrow('Product:');
    const view = business();
    view.sales[0] = { ...view.sales[0], id: 'local_req', syncState: 'pending' };
    expect(() => planBillReturn(view, 'sale', 'local_req', { requestId: 'r', items: [{ itemId: 'line_1', quantity: '1' }] }, now)).toThrow('Wait for this bill to sync');
  });
});

describe('item edits on the phone', () => {
  it('prices the new lines like a new sale, moves only the stock difference and refunds money paid above the new total', () => {
    const view = business();
    view.sales[0].amountPaid = '23.60';
    const plan = planBillEdit(view, 'sale', 'sale_1', { requestId: 'req_edit_1', revision: 1, reason: 'Customer took one', chargeGst: true, expectedTotal: '11.80', expectedRefund: '11.80', items: [{ productId: 'product', quantity: '1', sellingPrice: '10.00' }] }, now);
    // The server sends the bill with its old net total; the edited copy must not keep it.
    expect((planBillEdit({ ...view, sales: view.sales.map((sale) => ({ ...sale, netTotal: sale.total })) } as typeof view, 'sale', 'sale_1', { requestId: 'req_edit_1', revision: 1, reason: 'Customer took one', chargeGst: true, expectedTotal: '11.80', expectedRefund: '11.80', items: [{ productId: 'product', quantity: '1', sellingPrice: '10.00' }] }, now)).record).toMatchObject({ total: '11.80', netTotal: '11.80', amountPaid: '11.80' });
    expect(plan.record).toMatchObject({ id: 'sale_1', total: '11.80', amountPaid: '11.80', revision: 2, editReason: 'Customer took one' });
    expect(plan.record?.payments?.at(-1)).toMatchObject({ kind: 'REFUND', amount: '11.80' });
    expect(plan.movements).toEqual([expect.objectContaining({ productId: 'product', quantity: 1, type: 'RETURN_IN' })]);
  });

  it('may sell more than the free stock by what the bill already holds, but no further', () => {
    const view = business();
    view.inventory[0].quantity = '0';
    const edit = (quantity: string, total: string) => planBillEdit(view, 'sale', 'sale_1', { requestId: 'req_edit', reason: 'r', chargeGst: true, expectedTotal: total, expectedRefund: '0.00', items: [{ productId: 'product', quantity, sellingPrice: '10.00' }] }, now);
    expect(edit('2', '23.60').movements).toEqual([]);
    expect(() => edit('3', '35.40')).toThrow(/^Not enough stock of /);
  });

  it('refuses an edit opened at an older revision', () => {
    expect(() => planBillEdit(business(), 'sale', 'sale_1', { requestId: 'r', revision: 0, reason: 'r', chargeGst: true, expectedTotal: '23.60', expectedRefund: '0.00', items: [{ productId: 'product', quantity: '2', sellingPrice: '10.00' }] }, now)).toThrow('changed while you were editing');
  });
});

describe('actions keep the time they were done on the phone', () => {
  it('sends when a cancellation, return or edit happened, so a later sync does not redate it', () => {
    const at = now.toISOString();
    const cancel = planCancel(business(), 'sale', 'sale_1', { reason: 'Wrong customer' }, now);
    expect(cancel.request.body.cancelledAt).toBe(at);
    expect((cancel.record as SaleRecord).cancelledAt).toBe(at);
    expect(planBillReturn(business(), 'sale', 'sale_1', { requestId: 'req_return_t', items: [{ itemId: 'line_1', quantity: '1' }] }, now).request.body.returnDate).toBe(at);
    const edit = planBillEdit(business(), 'sale', 'sale_1', { requestId: 'req_edit_t', revision: 1, reason: 'r', chargeGst: true, expectedTotal: '23.60', expectedRefund: '0.00', items: [{ productId: 'product', quantity: '2', sellingPrice: '10.00' }] }, now);
    expect(edit.request.body.editedAt).toBe(at);
  });
});

describe('stock adjustments and shop details on the phone', () => {
  it('works a count out from the phone’s stock and keeps the server’s out-of-date check', () => {
    const { action, plan } = planAdjustment(business(), { productId: 'product', mode: 'count', quantity: '7', reason: 'COUNT_CORRECTION', unit: 'PIECE' });
    expect(plan.change).toBe(-3);
    expect(action.request).toEqual({ method: 'POST', path: '/inventory/adjustments', body: expect.objectContaining({ type: 'ADJUSTMENT_OUT', quantity: '3', expectedQuantity: '10' }) });
    const view = copy(business());
    applyAction(view, action, 'op', now.toISOString());
    expect(view.inventory[0].quantity).toBe(7);
  });

  it('saves shop details on the phone', () => {
    const view = copy(business());
    applyAction(view, planBusinessDetails(view, { name: 'New name', phone: '98765' }), 'op', now.toISOString());
    expect(view.business).toMatchObject({ id: 'shop', name: 'New name', phone: '98765' });
  });
});

describe('queued actions and the sync', () => {
  const session = { user: { id: 'owner' }, businessId: 'shop' } as AppSession;
  let api: typeof import('./offline-catalog');
  let server: OfflineSnapshot;
  let online: boolean;
  let sent: { path: string; body: Record<string, unknown> }[];
  const transport = async <T>(path: string, options: RequestInit): Promise<T> => {
    if (!online) throw new TypeError('Offline');
    if (path === '/sync/snapshot') return copy({ ...server, downloadedAt: new Date().toISOString() }) as T;
    const body = JSON.parse(String(options.body)) as Record<string, unknown>;
    sent.push({ path, body });
    if (path === '/sales') {
      const built = buildOfflineTransaction(server, 'sale', body as unknown as CreateSaleInput);
      server.sales.push({ ...built.record, id: `server_${body.requestId}`, syncState: undefined } as SaleRecord);
      return {} as T;
    }
    const paid = /^\/sales\/([^/]+)\/payments$/.exec(path);
    if (paid) {
      const bill = server.sales.find((entry) => entry.id === decodeURIComponent(paid[1]))!;
      bill.amountPaid = (Number(bill.amountPaid ?? 0) + Number(body.amount)).toFixed(2);
      return {} as T;
    }
    return {} as T;
  };
  beforeEach(async () => {
    vi.resetModules();
    disk.clear(); rows.clear();
    server = business();
    online = true;
    sent = [];
    api = await import('./offline-catalog');
    api.configureOffline(transport, () => session);
    await api.offlineView(session);
    online = false;
  });

  it('shows a payment at once, and sends it with the sync to the bill’s server id after the bill itself', async () => {
    const created = await api.saveOfflineTransaction(session, 'sale', { requestId: 'req_new_sale', customerId: 'customer', saleDate: '2026-10-20T09:00:00Z', paymentMethod: 'CASH', amountPaid: '0', items: [{ productId: 'product', quantity: '1', sellingPrice: '10.00' }] });
    await api.saveOfflineAction(session, 'sales.payments', (view) => planPayment(view, 'sale', created.id, { amount: '5.00', method: 'CASH', requestId: 'req_pay_new' }, now));
    expect((await api.offlineView(session)).sales.find((entry) => entry.id === created.id)).toMatchObject({ amountPaid: '5.00' });
    expect(sent).toEqual([]);

    online = true;
    await api.syncOffline(session, true);
    expect(sent.map((entry) => entry.path)).toEqual(['/sales', '/sales/server_req_new_sale/payments']);
    expect(await api.offlineCommands(session)).toEqual([]);
    expect((await api.offlineView(session)).sales.find((entry) => entry.requestId === 'req_new_sale')).toMatchObject({ id: 'server_req_new_sale', amountPaid: '5.00' });
  });

  it('queues the same request only once when it is saved twice', async () => {
    const pay = () => api.saveOfflineAction(session, 'sales.payments', (view) => planPayment(view, 'sale', 'sale_1', { amount: '1.00', method: 'CASH', requestId: 'req_same' }, now));
    await pay();
    await pay();
    expect(await api.offlineCommands(session)).toHaveLength(1);
    expect((await api.offlineView(session)).sales[0]).toMatchObject({ amountPaid: '11.00' });
  });

  it('marks an action the server refuses as needing attention and stops showing its effect', async () => {
    await api.saveOfflineAction(session, 'sales.cancel', (view) => planCancel(view, 'sale', 'sale_1', { reason: 'Mistake' }, now));
    expect((await api.offlineView(session)).inventory[0].quantity).toBe(12);
    online = true;
    const refuse = transport;
    api.configureOffline(async <T>(path: string, options: RequestInit) => {
      if (path.endsWith('/cancel')) throw Object.assign(new Error('This bill has returns, so it cannot be cancelled.'), { status: 409 });
      return refuse<T>(path, options);
    }, () => session);
    await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toEqual([expect.objectContaining({ state: 'conflict', error: 'This bill has returns, so it cannot be cancelled.' })]);
    const view = await api.offlineView(session);
    expect(view.sales[0].status).toBe('COMPLETED');
    expect(Number(view.inventory[0].quantity)).toBe(10);
  });
});
