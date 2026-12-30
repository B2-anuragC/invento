import { describe, expect, it } from 'vitest';
import { aluminiumAccount, billAccountMovements, isManualStockMovement, pieceCountError, returnPieces, returnPiecesError, sectionProductError, sectionSku, type AccountMovement, type AluminiumFinishRecord } from './aluminium.js';

const finish = (id: string, name: string, sellingRate: string, sortOrder: number): AluminiumFinishRecord => ({ id, name, sellingRate, sortOrder, status: 'ACTIVE', revision: 1 });
const finishes = [finish('c', 'Color', '320', 1), finish('s', 'Silver', '280.00', 0)];
const products = [
  { id: 'top-s', name: '3 Track Top Silver', section: '3 Track Top', finishId: 's', status: 'ACTIVE', sellingPrice: '280', purchasePrice: '250', usesFinishRate: true },
  { id: 'top-c', name: '3 Track Top Color', section: '3 Track Top', finishId: 'c', status: 'ACTIVE', sellingPrice: '320', purchasePrice: '290', usesFinishRate: true },
];
const access = { cost: true, sales: true };

describe('aluminium names', () => {
  it('makes a SKU and avoids ones already used', () => {
    expect(sectionSku('3 Track Top', 'Silver')).toBe('3-TRACK-TOP-SILVER');
    expect(sectionSku('3 Track Top', 'Silver', new Set(['3-TRACK-TOP-SILVER', '3-TRACK-TOP-SILVER-2']))).toBe('3-TRACK-TOP-SILVER-3');
    expect(sectionSku('ट्रैक', 'Silver')).toBe('SECTION-SILVER');
  });
  it('accepts only kg products without selling options', () => {
    expect(sectionProductError({ unit: 'KG', section: 'Handle' })).toBe('');
    expect(sectionProductError({ unit: 'PIECE', section: 'Handle' })).toContain('kg');
    expect(sectionProductError({ unit: 'KG', section: 'Handle', sellingOptions: [{}] })).toContain('selling options');
    expect(sectionProductError({ unit: 'KG', section: ' ' })).toContain('section name');
  });
});

describe('pieces', () => {
  it('needs a whole number and takes 0 for a cut piece', () => {
    expect(pieceCountError('0')).toBe('');
    expect(pieceCountError('')).not.toBe('');
    expect(pieceCountError('', true)).toBe('');
    for (const bad of ['1.5', '-1', 'x', '99999999']) expect(pieceCountError(bad)).not.toBe('');
  });
  it('limits a return to the pieces left', () => {
    expect(returnPiecesError(5, 3, 2)).toBe('');
    expect(returnPiecesError(5, 3, 3)).toContain('2 pcs');
    expect(returnPiecesError(null, 0, 3)).toBe('');
    expect(returnPieces({ pieceCount: 5, returnedPieces: 3 }, undefined, true)).toBe(2);
    expect(returnPieces({ pieceCount: 5, returnedPieces: 0 }, undefined, false)).toBeNull();
  });
});

describe('kg account', () => {
  const movements: AccountMovement[] = [
    { productId: 'top-s', day: '2026-12-01', kind: 'bought', kg: '100', pieces: 25, amount: '25000' },
    { productId: 'top-s', day: '2026-12-05', kind: 'sold', kg: '12.4', pieces: 3, amount: '3472' },
    { productId: 'top-s', day: '2026-12-06', kind: 'returnedIn', kg: '4.1', pieces: 1, amount: '1148' },
    { productId: 'top-s', day: '2026-12-20', kind: 'adjusted', kg: '-1.7', pieces: -1 },
  ];
  const account = (from: string, to: string, rows = movements) => aluminiumAccount({ from, to, finishes, products, stock: [{ productId: 'top-s', quantity: '90', pieceCount: 22 }], movements: rows, access });

  it('agrees with stock and keeps finishes apart, in order', () => {
    const result = account('2026-12-01', '2026-12-31');
    expect(result.finishes.map((f) => f.name)).toEqual(['Silver', 'Color']);
    expect(result.finishes[0]).toMatchObject({ opening: { kg: '0.000', pieces: 0 }, bought: { kg: '100.000', pieces: 25 }, sold: { kg: '12.400', pieces: 3 }, returnedIn: { kg: '4.100', pieces: 1 }, adjusted: { kg: '-1.700', pieces: -1 }, closing: { kg: '90.000', pieces: 22 }, purchaseAmount: '25000.00', saleAmount: '2324.00', valueAtCost: '22500.00', valueAtSelling: '25200.00' });
    expect(result.finishes[1].closing).toEqual({ kg: '0.000', pieces: 0 });
    expect(result.total.closing.kg).toBe('90.000');
  });
  it('works back from stock for a range that ended earlier', () => {
    const silver = account('2026-12-05', '2026-12-10').finishes[0];
    expect(silver.opening).toEqual({ kg: '100.000', pieces: 25 });
    expect(silver.closing).toEqual({ kg: '91.700', pieces: 23 });
    expect(silver.stock).toEqual({ kg: '90.000', pieces: 22 });
  });
  it('hides amounts the viewer may not see', () => {
    const result = aluminiumAccount({ from: '2026-12-01', to: '2026-12-31', finishes, products, stock: [], movements, access: { cost: false, sales: false } });
    expect(result.total).toMatchObject({ purchaseAmount: null, saleAmount: null, valueAtCost: null });
  });
  it('reads bills on their own date in India, skipping cancelled ones', () => {
    const bill = { date: '2026-12-04T19:00:00.000Z', items: [{ id: 'l', productId: 'top-s', quantity: '10', stockQuantity: '10.000', pieceCount: 2, lineTotal: '2800', discountAmount: '100' }], returns: [{ returnDate: '2026-12-06T06:00:00.000Z', items: [{ productId: 'top-s', quantity: '1', pieceCount: 1, lineTotal: '280', discountAmount: '10' }] }] };
    expect(billAccountMovements('sale', bill)).toEqual([
      { productId: 'top-s', day: '2026-12-05', kind: 'sold', kg: '10.000', pieces: 2, amount: 2700 },
      { productId: 'top-s', day: '2026-12-06', kind: 'returnedIn', kg: 1, pieces: 1, amount: 270 },
    ]);
    expect(billAccountMovements('sale', { ...bill, status: 'CANCELLED' })).toEqual([]);
  });
  it('tells hand-made movements from those of bills', () => {
    expect(isManualStockMovement('DAMAGE')).toBe(true);
    expect(isManualStockMovement('RETURN_IN', 'came back')).toBe(true);
    for (const note of ['Cancelled sale abc', 'Edited purchase abc', 'Credit note CN/2026-27/0001']) expect(isManualStockMovement('RETURN_IN', note)).toBe(false);
    expect(isManualStockMovement('SALE', 'Sale abc')).toBe(false);
  });
});
