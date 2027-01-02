import { DEFAULT_ROLE_PERMISSIONS, type AluminiumAccount, type AluminiumFinishChange, type AluminiumFinishRecord } from '@invento/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppSession, PurchaseRecord, SaleRecord } from './api';
import { sectionShortWarning, upgradeLocalAluminium } from './aluminium';
import { applyAction, planAdjustment, planBillEdit, planBillReturn, planCancel, type PlannedAction } from './offline-actions';
import { projectOffline, type LocalRecord, type OfflineSnapshot, type OfflineState } from './offline-model';
import { buildOfflineTransaction } from './offline-transactions';

// The phone must give the same kg and feet as the server for the same steps:
// these repeat apps/api/test/aluminium.e2e-spec.ts for a shop kept only on the
// device (local-api) and for work queued on a server shop's phone.

const stores = vi.hoisted(() => ({ disk: new Map<string, string>(), rows: new Map<string, string>() }));
vi.mock('./offline-storage', async () => (await import('./test-support/memory-storage')).memoryStorage(stores.disk, {}, stores.rows));
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }));

const today = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);

describe('a shop kept only on this device', () => {
  let api: typeof import('./local-api');
  let session: AppSession;
  const KG = 'alu_silver';
  const call = <T>(method: string, path: string, body?: unknown) => api.localRequest<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) }, session);
  const push = (entity: string, entityId: string, payload: Record<string, unknown>, baseRevision?: number) => call<{ record: Record<string, unknown> & { revision: number } }>('POST', '/sync/push', { operationId: crypto.randomUUID(), entity, entityId, action: baseRevision ? 'update' : 'create', ...(baseRevision ? { baseRevision } : {}), payload });
  const requestId = () => `req_${crypto.randomUUID()}`;
  const section = (id: string, name: string, finishId: string, extra = {}) => push('products', id, { name: `${name} ${finishId}`, sku: id, unit: 'FOOT', purchasePrice: '0', sellingPrice: '0', minimumStock: '0', gstRate: '0', finishId, section: name, ...extra });
  const snapshot = () => call<OfflineSnapshot>('GET', '/sync/snapshot');
  const stock = async (id: string) => Number(Number((await snapshot()).inventory.find((entry) => entry.productId === id)?.quantity).toFixed(3));
  /** Kg of Silver, then the feet of its two sections. */
  const silverStock = async () => [await stock(KG), await stock('top-silver'), await stock('lock-silver')];
  type Row = { productId: string; pieces?: number; feet?: string; lengthFeet?: string };
  const buy = (quantity: string, sections: Row[]) => call<PurchaseRecord>('POST', '/purchases', { requestId: requestId(), supplierId: 'supplier', purchaseDate: new Date().toISOString(), chargeGst: false, items: [{ productId: KG, quantity, purchasePrice: '250', sections }] });
  const sell = (quantity: string, sections: Row[] | undefined, productId = KG) => call<SaleRecord>('POST', '/sales', { requestId: requestId(), customerId: 'customer', saleDate: new Date().toISOString(), paymentMethod: 'CASH', chargeGst: false, items: [{ productId, quantity, sellingPrice: '280', ...(sections ? { sections } : {}) }] });
  const giveBack = (sale: SaleRecord, quantity: string, sections?: Row[]) => call('POST', `/sales/${sale.id}/returns`, { requestId: requestId(), items: [{ itemId: sale.items[0].id, quantity, ...(sections ? { sections } : {}) }] });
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
    await section('lock-silver', 'Interlock', 'silver');
    await section('top-color', '3 Track Top', 'color');
    for (const id of ['top-silver', 'lock-silver', 'top-color']) await push('opening-stock', `open-${id}`, { productId: id, quantity: '0' });
  });

  it('weighs the finish and counts its sections in feet through buying, selling and returning', async () => {
    await buy('100', [{ productId: 'top-silver', pieces: 10 }, { productId: 'lock-silver', pieces: 5, lengthFeet: '14' }]);
    expect(await silverStock()).toEqual([100, 160, 70]);
    const sale = await sell('12.4', [{ productId: 'top-silver', pieces: 2, feet: '5' }, { productId: 'lock-silver', feet: '6' }]);
    // 2 pcs + 5 ft of 16 ft pieces leave 7 pcs + 11 ft.
    expect(await silverStock()).toEqual([87.6, 123, 64]);
    expect(sale.items[0]).toMatchObject({ lineTotal: '3472.00', sections: [{ name: '3 Track Top', pieces: 2, feet: '5' }, { name: 'Interlock', pieces: 0, feet: '6' }] });
    await expect(giveBack(sale, '4.1', [{ productId: 'top-silver', pieces: 3 }])).rejects.toThrow('3 Track Top');
    await giveBack(sale, '4.1', [{ productId: 'top-silver', pieces: 1 }]);
    expect(await silverStock()).toEqual([91.7, 139, 64]);
    const silver = (await account()).finishes.find((finish) => finish.finishId === 'silver');
    expect(silver).toMatchObject({ productId: KG, opening: '0.000', bought: '100.000', sold: '12.400', returnedIn: '4.100', closing: '91.700', purchaseAmount: '25000.00', saleAmount: '2324.00' });
    expect(silver!.sections.find((row) => row.productId === 'top-silver')).toMatchObject({ lengthFeet: '16' });
    // The rest of the line brings back every section that is left, even when none is typed.
    await giveBack(sale, '8.3');
    expect(await silverStock()).toEqual([100, 160, 70]);
  });

  it('moves kg and feet on an edit, and gives both back on cancelling', async () => {
    await buy('100', [{ productId: 'top-silver', pieces: 10 }]);
    const sale = await sell('10', [{ productId: 'top-silver', pieces: 4 }]);
    const edit = (quantity: string, sections: Row[]) => call<SaleRecord>('PUT', `/sales/${sale.id}/items`, { requestId: requestId(), reason: 'Weighed again', chargeGst: false, items: [{ productId: KG, sellingPrice: '280', quantity, sections }] });
    await edit('12', [{ productId: 'top-silver', pieces: 3, feet: '2.5' }, { productId: 'lock-silver', feet: '4' }]);
    expect(await silverStock()).toEqual([88, 109.5, -4]);
    await edit('12', [{ productId: 'lock-silver', feet: '4' }]);
    expect(await silverStock()).toEqual([88, 160, -4]);
    await call('POST', `/sales/${sale.id}/cancel`, { reason: 'Wrong customer' });
    expect(await silverStock()).toEqual([100, 160, 0]);
  });

  it('lets a section run short but never the kg, and refuses a line without sections or on a section', async () => {
    await buy('10', [{ productId: 'top-silver', pieces: 1 }]);
    await expect(sell('10.5', [{ productId: 'top-silver', pieces: 1 }])).rejects.toThrow(/stock|available/i);
    await expect(sell('5', undefined)).rejects.toThrow('name at least one section');
    await expect(sell('5', [{ productId: 'top-color', pieces: 1 }])).rejects.toThrow('not a section of');
    await expect(sell('5', [{ productId: 'top-silver', pieces: 1.5 }])).rejects.toThrow('whole number');
    await expect(sell('5', undefined, 'top-silver')).rejects.toThrow('billed by the weight of the finish');
    await sell('5', [{ productId: 'top-silver', pieces: 3 }]);
    expect(await silverStock()).toEqual([5, -32, 0]);
  });

  it('reprices the finish, not a saved bill', async () => {
    await buy('10', [{ productId: 'top-silver', pieces: 2 }]);
    const sale = await sell('1', [{ productId: 'top-silver', pieces: 1 }]);
    const changed = await call<AluminiumFinishChange>('PATCH', '/aluminium/finishes/silver', { sellingRate: '295.50' });
    expect(changed).toMatchObject({ sellingRate: '295.50', repriced: [{ id: KG, revision: 2 }] });
    expect((await snapshot()).products.find((entry) => entry.id === KG)).toMatchObject({ sellingPrice: '295.50', revision: 2 });
    expect((await snapshot()).products.find((entry) => entry.id === 'alu_color')).toMatchObject({ sellingPrice: '320.00' });
    expect((await call<SaleRecord>('GET', `/sales/${sale.id}`)).items[0].sellingPrice).toBe('280');
  });

  it('keeps one product per section and finish, in feet, and guards the KG product of a finish', async () => {
    await expect(section('again', ' 3 track  TOP ', 'silver')).rejects.toThrow('3 track TOP in Silver already exists.');
    await expect(section('pieces', 'Handle', 'silver', { unit: 'KG' })).rejects.toThrow('stocked in feet');
    await expect(section('nowhere', 'Handle', 'gone')).rejects.toThrow('Finish not found');
    await expect(call('POST', '/aluminium/finishes', { id: 'x', name: 'SILVER', sellingRate: '1' })).rejects.toThrow('already have a finish called Silver');
    await expect(call('PATCH', '/aluminium/finishes/silver', { status: 'INACTIVE' })).rejects.toThrow('still has active sections');
    await expect(push('products', KG, { name: 'My silver' }, 1)).rejects.toThrow('on the Aluminium screen');
    await push('products', KG, { gstRate: '18', hsnCode: '7604', purchasePrice: '240' }, 1);
    expect((await snapshot()).products.find((entry) => entry.id === KG)).toMatchObject({ gstRate: '18', hsnCode: '7604', purchasePrice: '240', sellingPrice: '280.00' });
    // Creating the same finish again after a lost answer adds nothing.
    await call('POST', '/aluminium/finishes', { id: 'silver', name: 'Silver', sellingRate: '280' });
    expect((await call<AluminiumFinishRecord[]>('GET', '/aluminium/finishes')).map((finish) => finish.name)).toEqual(['Silver', 'Color']);
    expect((await snapshot()).products.filter((entry) => String(entry.id).startsWith('alu_'))).toHaveLength(2);
  });

  it('moves to an account with the same finishes, prices, kg and feet', async () => {
    await buy('100', [{ productId: 'top-silver', pieces: 10 }]);
    await call('PATCH', '/aluminium/finishes/silver', { sellingRate: '300' });
    // A product change after the rate change must follow the account's own revision.
    await push('products', KG, { gstRate: '18' }, 2);
    const sale = await sell('12.4', [{ productId: 'top-silver', pieces: 2, feet: '5' }]);
    await giveBack(sale, '4.1', [{ productId: 'top-silver', pieces: 1 }]);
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
    expect(await silverStock()).toEqual([91.7, 139, 0]);
    expect(moved.products.find((entry) => entry.id === KG)).toMatchObject({ sellingPrice: '300.00', gstRate: '18', revision: 3 });
  });
});

describe('a device-only shop from before aluminium was weighed per finish', () => {
  it('adds up the kg of the sections, turns pieces into feet, and does so once', () => {
    const view = { aluminiumFinishes: [{ id: 'silver', name: 'Silver', sellingRate: '280.00', sortOrder: 0, status: 'ACTIVE', revision: 1 }], products: [
      { id: 'top', name: 'Top Silver', sku: 'T', unit: 'KG', finishId: 'silver', section: 'Top', purchasePrice: '250', gstRate: '18', hsnCode: '7604', sellingPrice: '280', usesFinishRate: true },
      { id: 'lock', name: 'Lock Silver', sku: 'L', unit: 'KG', finishId: 'silver', section: 'Lock', purchasePrice: '240', gstRate: '0', sellingPrice: '280', usesFinishRate: true },
      { id: 'glass', name: 'Glass', sku: 'G', unit: 'SQUARE_FOOT' },
    ], inventory: [{ productId: 'top', quantity: '10.1', pieceCount: 4 }, { productId: 'lock', quantity: '0.2', pieceCount: null }, { productId: 'glass', quantity: '50' }], inventoryActivity: [{ id: 'a', productId: 'top', quantity: '10.1', balanceAfter: '10.1', pieceCount: 4, pieceBalanceAfter: 4 }] } as unknown as OfflineSnapshot;
    expect(upgradeLocalAluminium(view, 'now')).toBe(true);
    expect(view.products.find((product) => product.id === 'alu_silver')).toMatchObject({ name: 'Aluminium Silver', unit: 'KG', section: null, purchasePrice: '250.00', gstRate: '18.00', hsnCode: '7604', sellingPrice: '280.00' });
    expect(view.products.find((product) => product.id === 'top')).toMatchObject({ unit: 'FOOT', pieceLengthFeet: '16' });
    expect(view.inventory.map((row) => [row.productId, Number(row.quantity)])).toEqual([['top', 64], ['lock', 0], ['glass', 50], ['alu_silver', 10.3]]);
    expect(view.inventoryActivity[0]).toMatchObject({ quantity: 64, balanceAfter: 64 });
    expect(upgradeLocalAluminium(view, 'later')).toBe(false);
    expect(view.products).toHaveLength(4);
  });
});

describe('work queued on a phone of a server shop', () => {
  const now = new Date('2026-10-20T10:00:00Z');
  const sections = [{ productId: 'top', name: '3 Track Top', pieces: 2, feet: '5', lengthFeet: '16', stockFeet: '37', returnedFeet: '0' }];
  const line = { id: 'line', productId: 'kg', quantity: '10', unit: 'KG', sellingPrice: '280.00', lineTotal: '2800.00', discountAmount: '0.00', gstRate: '0', taxAmount: '0.00', stockQuantity: '10.000', sections };
  // After a restore the KG product has another id, so it is found by its finish.
  const shop = (items: object[] = [line]): OfflineSnapshot => ({
    schemaVersion: 1, business: { id: 'shop', name: 'Shop' }, downloadedAt: now.toISOString(),
    access: { role: 'OWNER', permissions: [...DEFAULT_ROLE_PERMISSIONS.OWNER], membersCanViewPurchasePrice: true },
    aluminiumFinishes: [{ id: 'silver', name: 'Silver', sellingRate: '280.00', sortOrder: 0, status: 'ACTIVE', revision: 1 }],
    products: [
      { id: 'kg', name: 'Aluminium Silver', sku: 'ALU-KG-SILVER', unit: 'KG', sellingPrice: '280', purchasePrice: '250', gstRate: '0', status: 'ACTIVE', revision: 1, finishId: 'silver', section: null, usesFinishRate: true },
      { id: 'top', name: '3 Track Top Silver', sku: 'TOP', unit: 'FOOT', sellingPrice: '0', purchasePrice: '0', gstRate: '0', status: 'ACTIVE', revision: 1, finishId: 'silver', section: '3 Track Top', pieceLengthFeet: '16' },
    ] as unknown as LocalRecord[],
    customers: [{ id: 'customer', name: 'Customer', status: 'ACTIVE', revision: 1 } as LocalRecord], suppliers: [{ id: 'supplier', name: 'Supplier', status: 'ACTIVE', revision: 1 } as LocalRecord],
    inventory: [{ productId: 'kg', quantity: '90', createdAt: now.toISOString() }, { productId: 'top', quantity: '123', createdAt: now.toISOString() }], inventoryActivity: [],
    sales: [{ id: 'sale', requestId: 'req_sale', status: 'COMPLETED', revision: 1, saleDate: '2026-10-16T10:00:00Z', paymentMethod: 'CASH', customer: { id: 'customer', name: 'Customer' }, subtotal: '2800.00', total: '2800.00', amountPaid: '0.00', returnedTotal: '0.00', payments: [], chargeGst: false, items } as unknown as SaleRecord],
    purchases: [],
  });
  const applied = (action: PlannedAction, view = shop()) => { applyAction(view, action, 'op', now.toISOString()); return view; };
  const stockIn = (view: OfflineSnapshot) => view.inventory.map((row) => Number(row.quantity));
  const edit = (item: object, view = shop()) => planBillEdit(view, 'sale', 'sale', { requestId: 'req_edit_1', reason: 'Again', chargeGst: false, expectedTotal: undefined, expectedRefund: undefined, items: [{ productId: 'kg', unit: 'KG', sellingPrice: '280', ...item }] } as never, now);

  it('takes kg and feet off stock for a sale waiting to sync, and counts them for the next one', () => {
    const input = { requestId: 'req_new_sale', customerId: 'customer', saleDate: now.toISOString(), paymentMethod: 'CASH' as const, chargeGst: false, items: [{ productId: 'kg', quantity: '12.4', sellingPrice: '280', sections: [{ productId: 'top', pieces: 3, feet: '1.5' }] }] };
    const built = buildOfflineTransaction(shop(), 'sale', input);
    expect(built.movements).toEqual([expect.objectContaining({ productId: 'kg', quantity: -12.4 }), expect.objectContaining({ productId: 'top', quantity: -49.5 })]);
    const state = { version: 2, snapshot: shop(), commands: [{ operationId: 'op', entityId: 'e', entity: 'sale', action: 'create', payload: input, localRecord: built.record, movements: built.movements, state: 'pending', attempts: 0, retryAt: 0 }] } as unknown as OfflineState;
    const view = projectOffline(state);
    expect(stockIn(view)).toEqual([77.6, 73.5]);
    // The section may run short; the kg may not.
    expect(buildOfflineTransaction(view, 'sale', { ...input, items: [{ ...input.items[0], sections: [{ productId: 'top', pieces: 9 }] }] }).movements).toHaveLength(2);
    expect(() => buildOfflineTransaction(view, 'sale', { ...input, items: [{ ...input.items[0], quantity: '80' }] })).toThrow();
  });

  it('edits, returns and cancels both', () => {
    expect(stockIn(applied(edit({ quantity: '12', sections: [{ productId: 'top', pieces: 1 }] })))).toEqual([88, 144]);
    const back = planBillReturn(shop(), 'sale', 'sale', { requestId: 'req_ret_1', items: [{ itemId: 'line', quantity: '4.1', sections: [{ productId: 'top', pieces: 1 }] }] }, now);
    expect(back.request.body.items).toEqual([{ itemId: 'line', quantity: '4.1', sections: [{ productId: 'top', pieces: 1 }] }]);
    expect(Number(back.record!.items[0].sections![0].returnedFeet)).toBe(16);
    expect(stockIn(applied(back))).toEqual([94.1, 139]);
    expect(stockIn(applied(planBillReturn(shop(), 'sale', 'sale', { requestId: 'req_ret_3', items: [{ itemId: 'line', quantity: '10' }] }, now)))).toEqual([100, 160]);
    expect(() => planBillReturn(shop(), 'sale', 'sale', { requestId: 'req_ret_2', items: [{ itemId: 'line', quantity: '1', sections: [{ productId: 'top', pieces: 5 }] }] }, now)).toThrow('3 Track Top');
    expect(stockIn(applied(planCancel(shop(), 'sale', 'sale', { reason: 'Wrong' }, now)))).toEqual([100, 160]);
  });

  it('leaves a bill from before the change as it is', () => {
    const old = () => shop([{ ...line, productId: 'top', sections: undefined }]);
    expect(() => edit({ quantity: '9', sections: [{ productId: 'top', pieces: 1 }] }, old())).toThrow('the old way');
    expect(() => planBillReturn(old(), 'sale', 'sale', { requestId: 'r', items: [{ itemId: 'line', quantity: '1' }] }, now)).toThrow('the old way');
    expect(() => planCancel(old(), 'sale', 'sale', { reason: 'Wrong' }, now)).toThrow('the old way');
  });

  it('counts a section in pieces and feet, and the finish in kg', () => {
    const count = (productId: string, extra: object) => applied(planAdjustment(shop(), { productId, mode: 'count', quantity: '', reason: 'COUNT_CORRECTION', unit: 'KG', ...extra }).action);
    expect(stockIn(count('top', { unit: 'FOOT', section: { lengthFeet: '16', pieces: '7', feet: '4' } }))).toEqual([90, 116]);
    expect(stockIn(count('kg', { quantity: '85.5' }))).toEqual([85.5, 123]);
  });

  it('warns when a sale takes more of a section than there is', () => {
    const top = { id: 'top', name: 'Top', finishId: 'silver', section: 'Top', pieceLengthFeet: '16' } as never;
    expect(sectionShortWarning({ productId: 'top', pieces: '7', feet: '11' }, top, '123')).toBe('');
    expect(sectionShortWarning({ productId: 'top', pieces: '8', feet: '' }, top, '123')).toBe('Only 7 pcs + 11 ft in stock. You can still save.');
    expect(sectionShortWarning({ productId: 'top', pieces: '8', feet: '' }, top, '123', 37)).toBe('');
  });
});
