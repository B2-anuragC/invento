import { describe, expect, it } from 'vitest';
import { ASK_FOR_STOCK, linesFromSupplier, piecesPerUnitError, removedBySupplierNotice, saveBlocker, stockShortfallFix } from './form-blockers';

describe('stockShortfallFix', () => {
  it('sends people who can adjust stock to the right screen', () => {
    expect(stockShortfallFix(true, true)).toEqual({ kind: 'adjust' });
    expect(stockShortfallFix(false, true)).toEqual({ kind: 'opening' });
  });

  it('tells everyone else who to ask', () => {
    expect(stockShortfallFix(true, false)).toEqual({ kind: 'ask', message: ASK_FOR_STOCK });
    expect(stockShortfallFix(false, false)).toEqual({ kind: 'ask', message: ASK_FOR_STOCK });
  });
});

describe('saveBlocker', () => {
  it('asks for the contact first, then an item', () => {
    expect(saveBlocker({ contact: 'customer', hasContact: false, itemCount: 0 })).toBe('Choose a customer');
    expect(saveBlocker({ contact: 'supplier', hasContact: false, itemCount: 2 })).toBe('Choose a supplier');
    expect(saveBlocker({ contact: 'supplier', hasContact: true, itemCount: 0 })).toBe('Add at least one item');
    expect(saveBlocker({ contact: 'customer', hasContact: true, itemCount: 1 })).toBe('');
  });
});

describe('linesFromSupplier', () => {
  const products = [{ id: 'a', category: 'Glass' }, { id: 'b', category: 'Wood' }, { id: 'c', category: null }];
  const quantities = { a: '1', b: '2', c: '3', gone: '4' };

  it('keeps what the supplier supplies and counts the rest', () => {
    expect(linesFromSupplier(quantities, products, { categories: ['Glass'], productIds: ['c'] })).toEqual({ kept: { a: '1', c: '3' }, removed: 1 });
  });

  it('keeps everything for a supplier with no list, and for no supplier', () => {
    expect(linesFromSupplier(quantities, products, { categories: [], productIds: [] })).toEqual({ kept: { a: '1', b: '2', c: '3' }, removed: 0 });
    expect(linesFromSupplier(quantities, products, undefined)).toEqual({ kept: quantities, removed: 0 });
  });

  it('says how many were removed', () => {
    expect(removedBySupplierNotice(0)).toBe('');
    expect(removedBySupplierNotice(1, 'Ravi Traders')).toBe("1 item removed: Ravi Traders doesn't supply it.");
    expect(removedBySupplierNotice(3)).toBe("3 items removed: this supplier doesn't supply them.");
  });
});

describe('piecesPerUnitError', () => {
  it('accepts empty or a whole number from 1 to 100000', () => {
    expect(piecesPerUnitError('')).toBe('');
    expect(piecesPerUnitError('24')).toBe('');
    expect(piecesPerUnitError('100000')).toBe('');
    for (const bad of ['0', '1.5', '-2', '100001', 'abc']) expect(piecesPerUnitError(bad)).not.toBe('');
  });
});
