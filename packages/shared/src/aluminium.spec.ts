import { describe, expect, it } from 'vitest';
import { aluminiumAccount, billAccountMovements, bundlesError, bundleSections, bundlesKg, finishStockSku, isAluminiumSection, isFinishStock, isManualStockMovement, lineSectionError, lineSectionsText, pieceCountError, pieceLengthError, piecesAndFeet, piecesOfLengthText, returnSectionsError, sectionFeet, sectionMovementText, sectionProductError, sectionSku, sectionStockText, type AccountMovement, type AluminiumFinishRecord } from './aluminium.js';

const finish = (id: string, name: string, sellingRate: string, sortOrder: number): AluminiumFinishRecord => ({ id, name, sellingRate, sortOrder, status: 'ACTIVE', revision: 1 });
const finishes = [finish('c', 'Color', '320', 1), finish('s', 'Silver', '280.00', 0)];
const products = [
  { id: 'kg-s', name: 'Aluminium Silver', section: null, finishId: 's', status: 'ACTIVE', sellingPrice: '280', purchasePrice: '250' },
  { id: 'kg-c', name: 'Aluminium Color', section: null, finishId: 'c', status: 'ACTIVE', sellingPrice: '320', purchasePrice: '290' },
  { id: 'top-s', name: '3 Track Top Silver', section: '3 Track Top', finishId: 's', status: 'ACTIVE', sellingPrice: '0', purchasePrice: '0', pieceLengthFeet: '16' },
];
const access = { cost: true, sales: true };

describe('aluminium names', () => {
  it('makes a SKU and avoids ones already used', () => {
    expect(sectionSku('3 Track Top', 'Silver')).toBe('3-TRACK-TOP-SILVER');
    expect(sectionSku('3 Track Top', 'Silver', new Set(['3-TRACK-TOP-SILVER', '3-TRACK-TOP-SILVER-2']))).toBe('3-TRACK-TOP-SILVER-3');
    expect(sectionSku('ट्रैक', 'Silver')).toBe('SECTION-SILVER');
  });
  it('accepts only sections stocked in feet, without selling options', () => {
    expect(sectionProductError({ unit: 'FOOT', section: 'Handle' })).toBe('');
    expect(sectionProductError({ unit: 'KG', section: 'Handle' })).toContain('feet');
    expect(sectionProductError({ unit: 'FOOT', section: 'Handle', sellingOptions: [{}] })).toContain('selling options');
    expect(sectionProductError({ unit: 'FOOT', section: ' ' })).toContain('section name');
  });
  it("tells a finish's own kg product from its sections", () => {
    expect(products.map(isFinishStock)).toEqual([true, true, false]);
    expect(products.map(isAluminiumSection)).toEqual([false, false, true]);
    expect([isFinishStock({ section: null }), isAluminiumSection(undefined)]).toEqual([false, false]);
    expect(finishStockSku('Rose Gold', new Set(['ALU-KG-ROSE-GOLD']))).toBe('ALU-KG-ROSE-GOLD-2');
  });
});

describe('pieces and cut feet', () => {
  it('needs a whole number of pieces', () => {
    expect(pieceCountError('0')).toBe('');
    expect(pieceCountError('')).not.toBe('');
    expect(pieceCountError('', true)).toBe('');
    for (const bad of ['1.5', '-1', 'x', '99999999']) expect(pieceCountError(bad)).not.toBe('');
  });
  it('takes 2 pcs + 5 ft from 10 pcs of 16 ft and leaves 7 pcs + 11 ft', () => {
    const left = sectionFeet(10, 0, 16) - sectionFeet(2, '5', null);
    expect(left).toBe(123);
    expect(piecesAndFeet(left, '16.00')).toEqual({ pieces: 7, feet: 11 });
    expect(sectionStockText(left, 16)).toBe('7 pcs + 11 ft');
  });
  it('names a piece length only when it is not the usual 16 ft', () => {
    expect(piecesOfLengthText(5, 3, 14)).toBe('5 pcs of 14 ft + 3 ft');
    expect(piecesOfLengthText(5, 0, '16.00')).toBe('5 pcs');
    expect(piecesOfLengthText(0, 6, 14)).toBe('6 ft');
  });
  it('shows stock that left with a minus', () => {
    expect([sectionMovementText('-37.000', 16), sectionMovementText(-32, 16), sectionMovementText(70, 16)]).toEqual(['−(2 pcs + 5 ft)', '−2 pcs', '4 pcs + 6 ft']);
  });
  it('keeps lengths that differ and odd cuts exact, and shows stock below zero', () => {
    expect(sectionFeet(3, '0.1', '12.2')).toBe(36.7);
    expect(piecesAndFeet('36.7', '12.2')).toEqual({ pieces: 3, feet: 0.1 });
    expect(sectionStockText('-21', 16)).toBe('1 pc + 5 ft short');
    expect(sectionStockText('0', 16)).toBe('0 pcs');
  });
  it('checks a section row and a full length', () => {
    expect(lineSectionError({ productId: 'a', pieces: 2, feet: '5.25' })).toBe('');
    expect(lineSectionError({ productId: 'a' })).toBe('');
    expect(lineSectionError({ productId: 'a', pieces: 1.5 })).toContain('whole');
    expect(lineSectionError({ productId: 'a', feet: '1.234' })).toContain('feet');
    expect(lineSectionError({ productId: 'a', lengthFeet: '0' })).toContain('length');
    expect(['', '12.5', '0', '101'].map((value) => !pieceLengthError(value))).toEqual([true, true, false, false]);
    expect(lineSectionsText([{ name: 'Top', pieces: 8, feet: 5 }, { name: 'Handle' }])).toBe('Top 8 pcs + 5 ft, Handle');
  });
  it('limits a return to the feet the line still holds', () => {
    const sold = [{ productId: 'a', stockFeet: '37' }];
    const back = (stockFeet: number, productId = 'a') => returnSectionsError(sold, [{ productId: 'a', stockFeet: '16' }], [{ productId, pieces: 1, stockFeet }]);
    expect(back(21)).toBe('');
    expect(back(21.5)).toContain('21 ft');
    expect(back(1, 'b')).toContain('not on this line');
  });
});

describe('the account', () => {
  const movements: AccountMovement[] = [
    { productId: 'kg-s', day: '2026-12-01', kind: 'bought', quantity: '100', amount: '25000' },
    { productId: 'top-s', day: '2026-12-01', kind: 'bought', quantity: '400' },
    { productId: 'kg-s', day: '2026-12-05', kind: 'sold', quantity: '12.4', amount: '3472' },
    { productId: 'top-s', day: '2026-12-05', kind: 'sold', quantity: '53' },
    { productId: 'kg-s', day: '2026-12-06', kind: 'returnedIn', quantity: '4.1', amount: '1148' },
    { productId: 'kg-s', day: '2026-12-20', kind: 'adjusted', quantity: '-1.7' },
  ];
  const stock = [{ productId: 'kg-s', quantity: '90' }, { productId: 'top-s', quantity: '347' }];
  const account = (from: string, to: string) => aluminiumAccount({ from, to, finishes, products, stock, movements, access });

  it('keeps kg and money on the finish, and feet alone on a section', () => {
    const result = account('2026-12-01', '2026-12-31');
    expect(result.finishes.map((f) => f.name)).toEqual(['Silver', 'Color']);
    expect(result.finishes[0]).toMatchObject({ productId: 'kg-s', opening: '0.000', bought: '100.000', sold: '12.400', returnedIn: '4.100', adjusted: '-1.700', closing: '90.000', purchaseAmount: '25000.00', saleAmount: '2324.00', valueAtCost: '22500.00', valueAtSelling: '25200.00' });
    expect(result.finishes[0].sections).toEqual([{ productId: 'top-s', name: '3 Track Top Silver', section: '3 Track Top', status: 'ACTIVE', lengthFeet: '16', opening: '0.000', bought: '400.000', sold: '53.000', returnedIn: '0.000', returnedOut: '0.000', adjusted: '0.000', closing: '347.000', stock: '347.000' }]);
    expect(result.finishes[1].closing).toBe('0.000');
    expect(result.total.closing).toBe('90.000');
  });
  it('works back from stock for a range that ended earlier', () => {
    const silver = account('2026-12-05', '2026-12-10').finishes[0];
    expect([silver.opening, silver.closing, silver.stock]).toEqual(['100.000', '91.700', '90.000']);
    expect(silver.sections[0].opening).toBe('400.000');
  });
  it('hides amounts the viewer may not see', () => {
    const result = aluminiumAccount({ from: '2026-12-01', to: '2026-12-31', finishes, products, stock: [], movements, access: { cost: false, sales: false } });
    expect(result.total).toMatchObject({ purchaseAmount: null, saleAmount: null, valueAtCost: null });
  });
  it('reads bills on their own date in India, skipping cancelled ones', () => {
    const section = { productId: 'top-s', pieces: 2, feet: '5', lengthFeet: '16', stockFeet: '37' };
    const bill = { date: '2026-12-04T19:00:00.000Z', items: [{ id: 'l', productId: 'kg-s', quantity: '10', stockQuantity: '10.000', lineTotal: '2800', discountAmount: '100', sections: [section] }], returns: [{ returnDate: '2026-12-06T06:00:00.000Z', items: [{ productId: 'kg-s', quantity: '1', lineTotal: '280', discountAmount: '10', sections: [{ ...section, pieces: 1, feet: '0', stockFeet: '16' }] }] }] };
    const rows = billAccountMovements('sale', bill);
    expect(rows.map((row) => [row.productId, row.day, row.kind, Number(row.quantity), row.amount ?? null])).toEqual([
      ['kg-s', '2026-12-05', 'sold', 10, 2700], ['top-s', '2026-12-05', 'sold', 37, null],
      ['kg-s', '2026-12-06', 'returnedIn', 1, 270], ['top-s', '2026-12-06', 'returnedIn', 16, null],
    ]);
    expect(billAccountMovements('sale', { ...bill, status: 'CANCELLED' })).toEqual([]);
  });
  it('adds bundles up into one weight and one row per section, with the feet exact', () => {
    const bundles = [
      { kg: '27.1', sections: [{ productId: 'top', pieces: 12 }, { productId: 'rail', pieces: 2, feet: '1.5' }] },
      { kg: '30.2', sections: [{ productId: 'top', pieces: 3, lengthFeet: '14', feet: '2' }, { productId: 'rail', pieces: 4 }] },
    ];
    expect(bundlesKg(bundles)).toBe('57.3');
    expect(bundleSections(bundles, (id) => (id === 'rail' ? '12' : '16'))).toEqual([
      { productId: 'top', pieces: 12, feet: '44', lengthFeet: '16' },
      { productId: 'rail', pieces: 6, feet: '1.5', lengthFeet: '12' },
    ]);
    expect(bundlesError(bundles, '57.300')).toBe('');
    expect(bundlesError(bundles, '57')).toMatch(/do not add up/);
    expect(bundlesError([bundles[0], { kg: '0', sections: bundles[1].sections }])).toMatch(/^bundle 2: .*weight/);
    expect(bundlesError([{ kg: '5', sections: [] }])).toMatch(/^bundle 1: name at least one section/);
    expect(bundlesError([{ kg: '5', sections: [{ productId: 'top' }, { productId: 'top' }] }])).toMatch(/listed twice/);
  });
  it('tells hand-made movements from those of bills', () => {
    expect(isManualStockMovement('DAMAGE')).toBe(true);
    expect(isManualStockMovement('RETURN_IN', 'came back')).toBe(true);
    for (const note of ['Cancelled sale abc', 'Edited purchase abc', 'Credit note CN/2026-27/0001']) expect(isManualStockMovement('RETURN_IN', note)).toBe(false);
    expect(isManualStockMovement('SALE', 'Sale abc')).toBe(false);
  });
});
