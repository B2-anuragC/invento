import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type SaleScanLine } from '@invento/shared';
import { aliasesStillOnBill, learnedAliasesFrom, type ReviewLine } from './bill-scan';
import { learnLocalAliases } from './local-aliases';
import { projectOffline, type OfflineSnapshot, type OfflineState } from './offline-model';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));

const scanned = (name: string, match: SaleScanLine['match'], unit: string | null = null): SaleScanLine => ({
  id: name, text: name, name, quantity: '2', unit, rate: '10', amount: '20', box: null, readConfidence: 0.9, confidence: 0.9, match, candidates: [],
});
const line = (scan: SaleScanLine, productId: string | null, extra: Partial<ReviewLine> = {}): ReviewLine => ({ id: scan.id, scanned: scan, included: true, productId, quantity: '2', price: '10', confirmed: true, ...extra });

const shop = (): OfflineSnapshot => ({
  schemaVersion: 1, business: { id: 'shop-1', name: 'Shop' } as never, access: { role: 'OWNER', permissions: [...DEFAULT_ROLE_PERMISSIONS.OWNER], membersCanViewPurchasePrice: true } as never,
  downloadedAt: '2026-12-20T10:00:00.000Z', customers: [], suppliers: [], inventory: [], inventoryActivity: [], sales: [], purchases: [],
  products: [
    { id: 'alu-silver', name: 'Aluminium Silver', sku: 'ALU-S', unit: 'PIECE', sellingPrice: '120.00', status: 'ACTIVE', revision: 1, updatedAt: '', sellingOptions: [{ id: 'alu-box', name: 'Box', unit: 'BOX', quantity: '10', sellingPrice: '1100.00' }] },
    { id: 'alu-black', name: 'Aluminium Black', sku: 'ALU-B', unit: 'PIECE', sellingPrice: '130.00', status: 'ACTIVE', revision: 1, updatedAt: '' },
  ] as never,
});

describe('learnedAliasesFrom', () => {
  it('learns lines the person picked or changed, and lines matched by spelling, AI or an alias', () => {
    const learned = learnedAliasesFrom([
      line(scanned('Alu Sada', null), 'alu-silver'),
      line(scanned('Alu Kala', { productId: 'alu-silver', source: 'fuzzy' }), 'alu-black'),
      line(scanned('Chandi', { productId: 'alu-silver', source: 'ai' }), 'alu-silver'),
      line(scanned('Sada', { productId: 'alu-silver', source: 'alias' }), 'alu-silver'),
    ]);
    expect(learned).toEqual([
      { written: 'Alu Sada', productId: 'alu-silver', sellingOptionId: null },
      { written: 'Alu Kala', productId: 'alu-black', sellingOptionId: null },
      { written: 'Chandi', productId: 'alu-silver', sellingOptionId: null },
      { written: 'Sada', productId: 'alu-silver', sellingOptionId: null },
    ]);
  });

  it('skips exact names kept as they were, removed lines and lines without a product', () => {
    expect(learnedAliasesFrom([
      line(scanned('Aluminium Silver', { productId: 'alu-silver', source: 'exact' }), 'alu-silver'),
      line(scanned('ALU-S', { productId: 'alu-silver', source: 'name' }), 'alu-silver'),
      line(scanned('Alu Sada', null), 'alu-silver', { included: false }),
      line(scanned('Something', null), null),
    ])).toEqual([]);
  });

  it('remembers a box only when the bill wrote no unit, so the name itself meant the box', () => {
    expect(learnedAliasesFrom([line(scanned('Alu Sada Peti', null), 'alu-silver', { optionId: 'alu-box' })])[0].sellingOptionId).toBe('alu-box');
    expect(learnedAliasesFrom([line(scanned('Alu Sada', null, 'BOX'), 'alu-silver', { optionId: 'alu-box' })])[0].sellingOptionId).toBeNull();
  });

  it('keeps only names whose product, and box, are still on the bill being saved', () => {
    const learned = [{ written: 'Alu Sada', productId: 'alu-silver' }, { written: 'Alu Sada Peti', productId: 'alu-silver', sellingOptionId: 'alu-box' }, { written: 'Alu Kala', productId: 'alu-black' }];
    expect(aliasesStillOnBill(learned, [{ productId: 'alu-silver' }]).map((alias) => alias.written)).toEqual(['Alu Sada']);
  });
});

describe('aliases on the phone', () => {
  it('learns into a guest shop with the server’s rules', () => {
    const snapshot = shop();
    let next = 0;
    const changed = learnLocalAliases(snapshot, [
      { written: 'Alu Sada', productId: 'alu-silver' },
      { written: 'Alu', productId: 'potato' },
      { written: 'Alu Peti', productId: 'alu-silver', sellingOptionId: 'no-box' },
    ], '2026-12-20T11:00:00.000Z', () => `a${++next}`);
    expect(changed).toEqual([expect.objectContaining({ id: 'a1', normalized: 'alu sada', productId: 'alu-silver', timesConfirmed: 1 })]);
    learnLocalAliases(snapshot, [{ written: 'alu sada', productId: 'alu-silver' }], '2026-12-21T11:00:00.000Z', () => 'unused');
    expect(snapshot.productAliases).toEqual([expect.objectContaining({ id: 'a1', timesConfirmed: 2 })]);
    expect(learnLocalAliases(snapshot, 'not a list' as never, '', () => 'x')).toEqual([]);
  });

  it('uses a name learned on a bill still waiting to sync', () => {
    const state: OfflineState = {
      version: 2,
      snapshot: shop(),
      commands: [{
        operationId: 'op-1', entityId: 'local-sale', entity: 'sale', action: 'create', payload: {}, state: 'pending', attempts: 0, retryAt: 0,
        localRecord: { id: 'local-sale', requestId: 'r1', saleDate: '2026-12-20', items: [], customer: { id: 'c', name: 'Walk-in' } } as never,
        learnedAliases: [{ written: 'Alu Sada', productId: 'alu-silver' }],
      }],
    };
    expect(projectOffline(state).productAliases).toEqual([expect.objectContaining({ id: 'local_op-1_1', normalized: 'alu sada', productId: 'alu-silver' })]);
    expect(state.snapshot.productAliases).toBeUndefined();
  });
});
