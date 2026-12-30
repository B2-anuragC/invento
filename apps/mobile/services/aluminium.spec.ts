import { DEFAULT_ROLE_PERMISSIONS, type AluminiumAccount, type AluminiumFinishChange, type AluminiumFinishRecord } from '@invento/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppSession, PurchaseRecord, SaleRecord } from './api';
import { applyAction, planAdjustment, planBillEdit, planBillReturn, planCancel, type PlannedAction } from './offline-actions';
import { projectOffline, type LocalRecord, type OfflineSnapshot, type OfflineState } from './offline-model';
import { buildOfflineTransaction } from './offline-transactions';

// The phone must give the same kg and pieces as the server for the same steps:
// these repeat apps/api/test/aluminium.e2e-spec.ts for a shop kept only on the
// device (local-api) and for work queued on a server shop's phone.

const stores = vi.hoisted(() => ({ disk: new Map<string, string>(), rows: new Map<string, string>() }));
vi.mock('./offline-storage', async () => (await import('./test-support/memory-storage')).memoryStorage(stores.disk, {}, stores.rows));
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }));

const today = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);

describe('a shop kept only on this device', () => {
  let api: typeof import('./local-api');
  let session: AppSession;
  const call = <T>(method: string, path: string, body?: unknown) => api.localRequest<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) }, session);
  const push = (entity: string, entityId: string, payload: Record<string, unknown>, baseRevision?: number) => call<{ record: Record<string, unknown> & { revision: number } }>('POST', '/sync/push', { operationId: crypto.randomUUID(), entity, entityId, action: baseRevision ? 'update' : 'create', ...(baseRevision ? { baseRevision } : {}), payload });
  const requestId = () => `req_${crypto.randomUUID()}`;
  const section = (id: string, name: string, finishId: string, extra = {}) => push('products', id, { name: `${name} ${finishId}`, sku: id, unit: 'KG', purchasePrice: '250', sellingPrice: '1', minimumStock: '0', gstRate: '0', finishId, section: name, usesFinishRate: true, ...extra });
  const snapshot = () => call<OfflineSnapshot>('GET', '/sync/snapshot');
  const stock = async (id = 'top-silver') => { const row = (await snapshot()).inventory.find((entry) => entry.productId === id); return [Number(Number(row?.quantity).toFixed(3)), row?.pieceCount]; };
  const buy = (quantity: string, pieceCount?: number) => call<PurchaseRecord>('POST', '/purchases', { requestId: requestId(), supplierId: 'supplier', purchaseDate: new Date().toISOString(), chargeGst: false, items: [{ productId: 'top-silver', quantity, pieceCount, purchasePrice: '250' }] });
  const sell = (quantity: string, pieceCount?: number) => call<SaleRecord>('POST', '/sales', { requestId: requestId(), customerId: 'customer', saleDate: new Date().toISOString(), paymentMethod: 'CASH', chargeGst: false, items: [{ productId: 'top-silver', quantity, pieceCount, sellingPrice: '280' }] });
  const account = () => call<AluminiumAccount>('GET', `/aluminium/account?from=${today()}&to=${today()}`);

  beforeEach(async () => {
    vi.resetModules();
    stores.disk.clear();
    stores.rows.clear();
    api = await import('./local-api');
    session = { ...(await api.localSession()), mode: 'guest' };
    session.businessId = (await call<{ id: string }>('POST', '/businesses', { name: 'Alu', slug: 'alu' })).id;
    await call('POST', '/aluminium/finishes', { id: 'silver', name: 'Silver', sellingRate: '280' });
    await call('POST', '/aluminium/finishes', { id: 'color', name: 'Color', sellingRate: '320' });
    await push('customers', 'customer', { name: 'Fabricator' });
    await push('suppliers', 'supplier', { name: 'Extruder' });
    await section('top-silver', '3 Track Top', 'silver');
    await section('top-color', '3 Track Top', 'color');
    for (const id of ['top-silver', 'top-color']) await push('opening-stock', `open-${id}`, { productId: id, quantity: '0', pieceCount: 0 });
  });

  it('keeps kg and pieces per finish through buying, selling and returning, and accounts for them', async () => {
    await buy('100', 25);
    const sale = await sell('12.4', 3);
    const itemId = sale.items[0].id;
    await expect(call('POST', `/sales/${sale.id}/returns`, { requestId: requestId(), items: [{ itemId, quantity: '4.1', pieceCount: 4 }] })).rejects.toThrow('only 3 pcs can still be returned.');
    await call('POST', `/sales/${sale.id}/returns`, { requestId: requestId(), items: [{ itemId, quantity: '4.1', pieceCount: 1 }] });
    expect(await stock()).toEqual([91.7, 23]);
    expect(await stock('top-color')).toEqual([0, 0]);
    const silver = (await account()).finishes.find((finish) => finish.finishId === 'silver');
    expect(silver).toMatchObject({ opening: { kg: '0.000', pieces: 0 }, bought: { kg: '100.000', pieces: 25 }, sold: { kg: '12.400', pieces: 3 }, returnedIn: { kg: '4.100', pieces: 1 }, closing: { kg: '91.700', pieces: 23 }, purchaseAmount: '25000.00', saleAmount: '2324.00', valueAtCost: '22925.00', valueAtSelling: '25676.00' });
    // The rest comes back with its pieces even when they are not sent.
    await call('POST', `/sales/${sale.id}/returns`, { requestId: requestId(), items: [{ itemId, quantity: '8.3' }] });
    expect(await stock()).toEqual([100, 25]);
  });

  it('moves kg and pieces apart on an edit, keeps pieces an older app does not send, and gives both back on cancelling', async () => {
    await buy('100', 25);
    const sale = await sell('10', 4);
    const edit = (items: object[], extra = {}) => call<SaleRecord>('PUT', `/sales/${sale.id}/items`, { requestId: requestId(), reason: 'Weighed again', chargeGst: false, items: items.map((item) => ({ productId: 'top-silver', sellingPrice: '280', ...item })), ...extra });
    await edit([{ quantity: '12', pieceCount: 3 }]);
    expect(await stock()).toEqual([88, 22]);
    await edit([{ quantity: '12', pieceCount: 5 }]);
    expect(await stock()).toEqual([88, 20]);
    expect((await edit([{ quantity: '11' }])).items[0].pieceCount).toBe(5);
    expect(await stock()).toEqual([89, 20]);
    await call('POST', `/sales/${sale.id}/cancel`, { reason: 'Wrong customer' });
    expect(await stock()).toEqual([100, 25]);
  });

  it('refuses more pieces than are in stock, and takes a bill without pieces', async () => {
    await buy('100', 2);
    await expect(sell('5', 3)).rejects.toThrow('2 pieces left');
    await sell('5');
    expect(await stock()).toEqual([95, 2]);
    await expect(sell('5', 1.5)).rejects.toThrow('whole number');
  });

  it('counts kg and pieces, and refuses pieces on a plain product', async () => {
    await buy('100', 25);
    await call('POST', '/inventory/adjustments', { productId: 'top-silver', type: 'ADJUSTMENT_OUT', quantity: '0', pieceDelta: -2, expectedPieceCount: 25 });
    expect(await stock()).toEqual([100, 23]);
    await expect(call('POST', '/inventory/adjustments', { productId: 'top-silver', type: 'ADJUSTMENT_OUT', quantity: '0', pieceDelta: -2, expectedPieceCount: 25 })).rejects.toThrow('it is now 23 pieces');
    await push('products', 'glass', { name: 'Glass', sku: 'GLASS', unit: 'SQUARE_FOOT', purchasePrice: '50', sellingPrice: '80', minimumStock: '0' });
    await expect(push('opening-stock', 'open-glass', { productId: 'glass', quantity: '10', pieceCount: 1 })).rejects.toThrow('only for aluminium sections');
  });

  it('reprices only the sections that follow a finish, and no saved bill', async () => {
    const special = await section('handle', 'Handle', 'silver', { usesFinishRate: false, sellingPrice: '305' });
    await buy('10', 2);
    const sale = await sell('1', 1);
    const changed = await call<AluminiumFinishChange>('PATCH', '/aluminium/finishes/silver', { sellingRate: '295.50' });
    expect(changed).toMatchObject({ sellingRate: '295.50', repriced: [{ id: 'top-silver', revision: 2 }] });
    const price = async (id: string) => (await snapshot()).products.find((entry) => entry.id === id);
    expect(await price('top-silver')).toMatchObject({ sellingPrice: '295.50', revision: 2 });
    expect(await price('handle')).toMatchObject({ sellingPrice: '305', revision: special.record.revision });
    expect(await price('top-color')).toMatchObject({ sellingPrice: '320.00' });
    expect((await call<SaleRecord>('GET', `/sales/${sale.id}`)).items[0].sellingPrice).toBe('280');
  });

  it('keeps one product per section and finish, in kg', async () => {
    await expect(section('again', ' 3 track  TOP ', 'silver')).rejects.toThrow('3 track TOP in Silver already exists.');
    await expect(section('pieces', 'Handle', 'silver', { unit: 'PIECE' })).rejects.toThrow('stocked in kg');
    await expect(section('nowhere', 'Handle', 'gone')).rejects.toThrow('Finish not found');
    await expect(call('POST', '/aluminium/finishes', { id: 'x', name: 'SILVER', sellingRate: '1' })).rejects.toThrow('already have a finish called Silver');
    await expect(call('PATCH', '/aluminium/finishes/silver', { status: 'INACTIVE' })).rejects.toThrow('still has active sections');
    // Creating the same finish again after a lost answer adds nothing.
    await call('POST', '/aluminium/finishes', { id: 'silver', name: 'Silver', sellingRate: '280' });
    expect((await call<AluminiumFinishRecord[]>('GET', '/aluminium/finishes')).map((finish) => finish.name)).toEqual(['Silver', 'Color']);
  });

  it('returns the stock of a bill older than the recent stock history when it is cancelled', async () => {
    await buy('5000', 1000);
    const old = await sell('10', 2);
    for (let index = 0; index < 205; index += 1) await sell('1', 1);
    await call('POST', `/sales/${old.id}/cancel`, { reason: 'Mistake' });
    expect(await stock()).toEqual([4795, 795]);
  });

  it('moves to an account with the same finishes, prices, kg and pieces', async () => {
    await buy('100', 25);
    await call('PATCH', '/aluminium/finishes/silver', { sellingRate: '300' });
    // A product change after the rate change must follow the account's own revision.
    await push('products', 'top-silver', { minimumStock: '5' }, 2);
    const sale = await sell('12.4', 3);
    await call('POST', `/sales/${sale.id}/returns`, { requestId: requestId(), items: [{ itemId: sale.items[0].id, quantity: '4.1', pieceCount: 1 }] });
    await call('POST', '/inventory/adjustments', { productId: 'top-silver', type: 'ADJUSTMENT_OUT', quantity: '0', pieceDelta: -1, expectedPieceCount: 23 });
    const { uploadGuestJournal, newUploadState } = await import('./guest-upload');
    const entries = await api.guestJournal(session.businessId);
    const guest = { ...session };
    const original = await snapshot();
    const state = await uploadGuestJournal({
      entries, state: newUploadState(guest.businessId), save: async () => undefined,
      send: (request, businessId) => { session.businessId = businessId ?? ''; return call(request.method, request.path, request.path === '/businesses' && request.method === 'POST' ? { ...request.body, slug: `${String(request.body?.slug)}-account` } : request.body); },
    });
    session.businessId = state.businessId!;
    const moved = await snapshot();
    expect(moved.aluminiumFinishes).toEqual(original.aluminiumFinishes);
    expect(await stock()).toEqual([91.7, 22]);
    expect(moved.products.find((entry) => entry.id === 'top-silver')).toMatchObject({ sellingPrice: '300.00', minimumStock: '5', revision: 3 });
  });
});

describe('work queued on a phone of a server shop', () => {
  const now = new Date('2026-10-20T10:00:00Z');
  const line = { id: 'line', productId: 'top', quantity: '10', unit: 'KG', sellingPrice: '280.00', lineTotal: '2800.00', discountAmount: '0.00', gstRate: '0', taxAmount: '0.00', stockQuantity: '10.000', pieceCount: 4, returnedPieceCount: 0 };
  const shop = (): OfflineSnapshot => ({
    schemaVersion: 1, business: { id: 'shop', name: 'Shop' }, downloadedAt: now.toISOString(),
    access: { role: 'OWNER', permissions: [...DEFAULT_ROLE_PERMISSIONS.OWNER], membersCanViewPurchasePrice: true },
    aluminiumFinishes: [{ id: 'silver', name: 'Silver', sellingRate: '280.00', sortOrder: 0, status: 'ACTIVE', revision: 1 }],
    products: [{ id: 'top', name: '3 Track Top Silver', sku: 'TOP', unit: 'KG', sellingPrice: '280', purchasePrice: '250', gstRate: '0', status: 'ACTIVE', revision: 1, finishId: 'silver', section: '3 Track Top', usesFinishRate: true } as LocalRecord],
    customers: [{ id: 'customer', name: 'Customer', status: 'ACTIVE', revision: 1 } as LocalRecord], suppliers: [{ id: 'supplier', name: 'Supplier', status: 'ACTIVE', revision: 1 } as LocalRecord],
    inventory: [{ productId: 'top', quantity: '90', pieceCount: 21, createdAt: now.toISOString() }], inventoryActivity: [],
    sales: [{ id: 'sale', requestId: 'req_sale', status: 'COMPLETED', revision: 1, saleDate: '2026-10-16T10:00:00Z', paymentMethod: 'CASH', customer: { id: 'customer', name: 'Customer' }, subtotal: '2800.00', total: '2800.00', amountPaid: '0.00', returnedTotal: '0.00', payments: [], chargeGst: false, items: [line] } as SaleRecord],
    purchases: [],
  });
  const applied = (action: PlannedAction, view = shop()) => { applyAction(view, action, 'op', now.toISOString()); return view; };
  const stockIn = (view: OfflineSnapshot) => [Number(view.inventory[0].quantity), view.inventory[0].pieceCount];
  const edit = (item: object) => planBillEdit(shop(), 'sale', 'sale', { requestId: 'req_edit_1', reason: 'Again', chargeGst: false, expectedTotal: undefined, expectedRefund: undefined, items: [{ productId: 'top', unit: 'KG', sellingPrice: '280', ...item }] } as never, now);

  it('takes kg and pieces off stock for a sale waiting to sync, and counts them for the next one', () => {
    const input = { requestId: 'req_new_sale', customerId: 'customer', saleDate: now.toISOString(), paymentMethod: 'CASH' as const, chargeGst: false, items: [{ productId: 'top', quantity: '12.4', pieceCount: 3, sellingPrice: '280' }] };
    const built = buildOfflineTransaction(shop(), 'sale', input);
    expect(built.movements).toEqual([{ productId: 'top', quantity: -12.4, pieces: -3 }]);
    const state = { version: 2, snapshot: shop(), commands: [{ operationId: 'op', entityId: 'e', entity: 'sale', action: 'create', payload: input, localRecord: built.record, movements: built.movements, state: 'pending', attempts: 0, retryAt: 0 }] } as unknown as OfflineState;
    const view = projectOffline(state);
    expect(stockIn(view)).toEqual([77.6, 18]);
    expect(view.inventoryActivity[0]).toMatchObject({ pieceCount: -3, pieceBalanceAfter: 18 });
    expect(() => buildOfflineTransaction(view, 'sale', { ...input, items: [{ ...input.items[0], pieceCount: 19 }] })).toThrow('18 pieces left');
  });

  it('asks for a count before pieces are sold from stock that was never counted', () => {
    const view = shop();
    view.inventory[0].pieceCount = null;
    const sale = (pieceCount: number) => buildOfflineTransaction(view, 'sale', { requestId: 'req_new_sale', customerId: 'customer', saleDate: now.toISOString(), paymentMethod: 'CASH', chargeGst: false, items: [{ productId: 'top', quantity: '1', pieceCount, sellingPrice: '280' }] });
    expect(() => sale(1)).toThrow('has no piece count yet');
    expect(sale(0).movements[0]).toMatchObject({ pieces: 0 });
  });

  it('edits, returns and cancels both numbers', () => {
    expect(stockIn(applied(edit({ quantity: '12', pieceCount: 3 })))).toEqual([88, 22]);
    expect(stockIn(applied(edit({ quantity: '10', pieceCount: 5 })))).toEqual([90, 20]);
    const kept = edit({ quantity: '9' });
    expect(kept.record!.items[0].pieceCount).toBe(4);
    expect(stockIn(applied(kept))).toEqual([91, 21]);
    const back = planBillReturn(shop(), 'sale', 'sale', { requestId: 'req_ret_1', items: [{ itemId: 'line', quantity: '4.1', pieceCount: 1 }] }, now);
    expect(back.request.body.items).toEqual([{ itemId: 'line', quantity: '4.1', pieceCount: 1 }]);
    expect(back.record!.items[0].returnedPieceCount).toBe(1);
    expect(stockIn(applied(back))).toEqual([94.1, 22]);
    expect(() => planBillReturn(shop(), 'sale', 'sale', { requestId: 'req_ret_2', items: [{ itemId: 'line', quantity: '1', pieceCount: 5 }] }, now)).toThrow('only 4 pcs');
    expect(stockIn(applied(planCancel(shop(), 'sale', 'sale', { reason: 'Wrong' }, now)))).toEqual([100, 25]);
  });

  it('counts pieces on their own, and records a first count of zero', () => {
    const counted = planAdjustment(shop(), { productId: 'top', mode: 'count', quantity: '', pieces: '19', reason: 'COUNT_CORRECTION', unit: 'KG' }).action;
    expect(counted.request.body).toMatchObject({ quantity: '0', pieceDelta: -2, expectedPieceCount: 21 });
    expect(stockIn(applied(counted))).toEqual([90, 19]);
    const never = shop();
    never.inventory[0].pieceCount = null;
    expect(stockIn(applied(planAdjustment(never, { productId: 'top', mode: 'count', quantity: '', pieces: '0', reason: 'COUNT_CORRECTION', unit: 'KG' }).action, never))).toEqual([90, 0]);
  });
});
