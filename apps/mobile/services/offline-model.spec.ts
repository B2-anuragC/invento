import { describe, expect, it } from 'vitest';
import { accessChanged, commandsToDiscard, mergeSnapshot, needsFullDownload, nextReadyCommand, projectOffline, type OfflineCommand, type OfflineSnapshot, type OfflineState } from './offline-model';

const sale = (id: string, product: string, state: OfflineCommand['state'] = 'pending', customerId?: string): OfflineCommand => ({
  operationId: id, entityId: `local_${id}`, entity: 'sale', action: 'create', payload: customerId ? { customerId } : {},
  localRecord: {} as OfflineCommand['localRecord'], movements: [{ productId: product, quantity: -1 } as never], state, attempts: 0, retryAt: 0,
});
const product = (id: string, entityId: string, action: OfflineCommand['action'], state: OfflineCommand['state'] = 'pending'): OfflineCommand => ({
  operationId: id, entityId, entity: 'products', action, ...(action === 'update' ? { baseRevision: 1 } : {}), payload: {},
  localRecord: { revision: 2 } as OfflineCommand['localRecord'], state, attempts: 0, retryAt: 0,
});
const returnOn = (id: string, billId: string): OfflineCommand => ({
  operationId: id, entityId: billId, entity: 'action', action: 'update', payload: {}, localRecord: {} as OfflineCommand['localRecord'],
  planned: { movements: [] } as never, state: 'pending', attempts: 0, retryAt: 0,
});
const state = (commands: OfflineCommand[]) => ({ version: 2, snapshot: {}, commands } as unknown as OfflineState);

describe('sync queue order', () => {
  it('keeps pending items that share a product in the order they happened', () => {
    expect(nextReadyCommand(state([sale('a', 'p1'), sale('b', 'p1')]), 0)?.operationId).toBe('a');
    expect(nextReadyCommand(state([{ ...sale('a', 'p1'), retryAt: 10 }, sale('b', 'p1')]), 0)).toBeUndefined();
  });
  it('does not let a refused walk-in bill hold back later walk-in bills of the same product', () => {
    expect(nextReadyCommand(state([sale('a', 'p1', 'conflict'), sale('b', 'p1')]), 0)?.operationId).toBe('b');
  });
  it('does not let a refused product edit hold back bills that sell the product', () => {
    expect(nextReadyCommand(state([product('e', 'p1', 'update', 'conflict'), sale('b', 'p1')]), 0)?.operationId).toBe('b');
  });
  it('holds back what cannot work without a refused item', () => {
    // A bill using a product the phone created, and a later edit of the same product.
    expect(nextReadyCommand(state([product('c', 'p_new', 'create', 'conflict'), sale('b', 'p_new')]), 0)).toBeUndefined();
    expect(nextReadyCommand(state([product('e', 'p1', 'update', 'conflict'), product('f', 'p1', 'update')]), 0)).toBeUndefined();
    // A return on a refused bill made on this phone.
    expect(nextReadyCommand(state([sale('a', 'p1', 'conflict'), returnOn('r', 'local_a')]), 0)).toBeUndefined();
  });
});

describe('discarding a refused item', () => {
  it('removes it with the later items that depend on it, and nothing else', () => {
    const queue = [sale('x', 'p9'), product('c', 'p_new', 'create', 'conflict'), sale('b', 'p_new'), returnOn('r', 'local_b'), sale('d', 'p1'), product('f', 'p_new', 'update')];
    expect(commandsToDiscard(state(queue), 'c').map((command) => command.operationId)).toEqual(['c', 'b', 'r', 'f']);
  });
  it('removes only the item when nothing depends on it', () => {
    expect(commandsToDiscard(state([sale('a', 'p1', 'conflict'), sale('b', 'p1')]), 'a').map((command) => command.operationId)).toEqual(['a']);
    expect(commandsToDiscard(state([sale('a', 'p1')]), 'missing')).toEqual([]);
  });
});

describe('change-only downloads', () => {
  const base = () => ({
    schemaVersion: 1, business: { id: 'shop', name: 'Shop' }, access: { role: 'OWNER', permissions: ['sales.view'], membersCanViewPurchasePrice: true },
    sales: [{ id: 's1', total: '10' }, { id: 's2', total: '20' }], purchases: [], products: [{ id: 'p1', name: 'Tea' }], customers: [], suppliers: [],
    inventory: [{ productId: 'p1', quantity: '5' }], inventoryActivity: [], downloadedAt: '2026-12-25T00:00:00Z', cursor: 'c1', fullAt: '2026-12-25T00:00:00Z',
  }) as unknown as OfflineSnapshot;
  it('replaces changed records, adds new ones and keeps the others as the same objects', () => {
    const previous = base();
    const merged = mergeSnapshot(previous, { ...base(), sales: [{ id: 's2', total: '25' }, { id: 's3', total: '5' }], products: [], inventory: [{ productId: 'p1', quantity: '4' }], delta: true, cursor: 'c2' } as unknown as OfflineSnapshot);
    expect(merged.sales.map((sale) => [sale.id, sale.total])).toEqual([['s1', '10'], ['s2', '25'], ['s3', '5']]);
    expect(merged.sales[0]).toBe(previous.sales[0]);
    expect(merged.products).toBe(previous.products);
    expect(merged.inventory[0].quantity).toBe('4');
    expect(merged).toMatchObject({ cursor: 'c2', fullAt: previous.fullAt });
    expect('delta' in merged).toBe(false);
  });
  it('replaces everything with a whole download and remembers when', () => {
    const merged = mergeSnapshot(base(), { ...base(), sales: [], delta: false } as unknown as OfflineSnapshot, new Date('2026-12-26T00:00:00Z'));
    expect(merged.sales).toEqual([]);
    expect(merged.fullAt).toBe('2026-12-26T00:00:00.000Z');
  });
  it('downloads everything first, without a cursor, a day after the last whole download, and when permissions change', () => {
    const snapshot = base();
    expect(needsFullDownload(snapshot, Date.parse('2026-12-25T12:00:00Z'))).toBe(false);
    expect(needsFullDownload(snapshot, Date.parse('2026-12-26T01:00:00Z'))).toBe(true);
    expect(needsFullDownload({ ...snapshot, cursor: undefined })).toBe(true);
    expect(accessChanged(snapshot.access, { ...snapshot.access })).toBe(false);
    expect(accessChanged(snapshot.access, { ...snapshot.access, permissions: ['sales.view', 'customers.view'] } as never)).toBe(true);
  });
  it('downloads everything again when the copy still holds aluminium sections in kg', () => {
    const section = { id: 's1', finishId: 'f1', section: '3 Track Top', unit: 'KG' };
    const at = Date.parse('2026-12-25T12:00:00Z');
    expect(needsFullDownload({ ...base(), products: [section] } as unknown as OfflineSnapshot, at)).toBe(true);
    expect(needsFullDownload({ ...base(), products: [{ ...section, unit: 'FOOT' }] } as unknown as OfflineSnapshot, at)).toBe(false);
  });
  it('builds the view without copying records, and never changes the saved copy', () => {
    const snapshot = base();
    const state = { version: 2, snapshot, commands: [{ ...sale('a', 'p1'), localRecord: { id: 'local_a', requestId: 'ra', saleDate: '2026-12-25' } as never, payload: { requestId: 'ra' } }] } as unknown as OfflineState;
    const view = projectOffline(state);
    expect(view.sales[0]).toBe(snapshot.sales[0]);
    expect(view.sales).toHaveLength(3);
    expect(view.inventory[0].quantity).toBe(4);
    expect(snapshot.inventory[0].quantity).toBe('5');
    expect(snapshot.sales).toHaveLength(2);
  });
});
