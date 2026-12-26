import { describe, expect, it } from 'vitest';
import { currentUnitPrice, editedPricesFromDraft, repeatLinePrice } from './draft-prices';

const box = { id: 'box', unit: 'BOX', sellingPrice: '120', piecesPerUnit: 12, sellingOptions: [{ id: 'pack', name: 'Pack of 6', sellingPrice: '65' }] };
const sheet = { id: 'sheet', unit: 'PIECE', sellingPrice: '50' };

describe('repeatLinePrice', () => {
  it('uses today’s price and notes a different earlier price', () => {
    expect(repeatLinePrice(sheet, { productId: 'sheet', sellingPrice: '50.00' })).toEqual({});
    const changed = repeatLinePrice(sheet, { productId: 'sheet', sellingPrice: '45' });
    expect(changed.price).toBeUndefined();
    expect(changed.note).toContain('45');
    expect(changed.note).toContain('50');
  });
  it('works out today’s piece price for a line sold by the piece', () => {
    expect(currentUnitPrice(box, 'PIECE')).toBe(10);
    expect(repeatLinePrice(box, { productId: 'box', unit: 'PIECE', sellingPrice: '10' })).toEqual({ price: '10.00' });
  });
  it('never keeps a pack price as the per-unit rate for an option line', () => {
    const line = repeatLinePrice(box, { productId: 'box', sellingOptionId: 'pack', unit: 'PIECE', sellingPrice: '60' });
    expect(line.price).toBeUndefined();
    expect(line.note).toContain('Pack of 6');
    expect(repeatLinePrice(box, { productId: 'box', sellingOptionId: 'pack', sellingPrice: '65' })).toEqual({});
  });
});

describe('editedPricesFromDraft', () => {
  it('keeps a new draft’s typed prices for products that still exist', () => {
    expect(editedPricesFromDraft({ editedPricesOnly: true, prices: { sheet: '48', gone: '1' }, quantities: {} }, [sheet, box])).toEqual({ sheet: '48' });
  });
  it('drops the stale full copy from an older draft but keeps edits and piece prices on the bill', () => {
    const prices = { sheet: '50', box: '10', other: '99' };
    const old = editedPricesFromDraft({ prices, quantities: { sheet: '1', box: '2' }, sellingUnits: { box: 'PIECE' } }, [sheet, box, { id: 'other', unit: 'PIECE', sellingPrice: '5' }]);
    expect(old).toEqual({ box: '10' });
    expect(editedPricesFromDraft({ prices: { sheet: '47' }, quantities: { sheet: '1' } }, [sheet])).toEqual({ sheet: '47' });
  });
  it('compares an older purchase draft with today’s purchase price', () => {
    const bought = { id: 'sheet', unit: 'PIECE', purchasePrice: '30' };
    expect(editedPricesFromDraft({ prices: { sheet: '30' }, quantities: { sheet: '1' } }, [bought], (product) => Number(product.purchasePrice))).toEqual({});
    expect(editedPricesFromDraft({ prices: { sheet: '28' }, quantities: { sheet: '1' } }, [bought], (product) => Number(product.purchasePrice))).toEqual({ sheet: '28' });
  });
});
