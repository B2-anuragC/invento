import { describe, expect, it } from 'vitest';
import { matchingProducts, restoreQuickLines, suggestedProducts } from './quick-sale';

const products = [
  { id: 'a', updatedAt: '2026-01-01', name: 'Glass 5mm', sku: 'G5', barcode: '111', category: 'Glass', sellingPrice: '10', sellingOptions: [{ id: 'pack', sellingPrice: '90' }] },
  { id: 'b', updatedAt: '2026-03-01', name: 'Mirror', sku: 'M1', barcode: null, category: null, sellingPrice: '20', sellingOptions: [] },
  { id: 'c', updatedAt: '2026-02-01', name: 'Clips', sku: 'C1', barcode: '222', category: 'Hardware', sellingPrice: '5' },
];

describe('suggestedProducts', () => {
  it('puts recently sold first, then the most recently edited', () => {
    expect(suggestedProducts(products, ['c'], {}, 'recent').map((p) => p.id)).toEqual(['c', 'b', 'a']);
    expect(suggestedProducts(products, [], {}, 'recent', 2).map((p) => p.id)).toEqual(['b', 'c']);
  });
  it('lists favorites only', () => {
    expect(suggestedProducts(products, ['c'], { a: true }, 'favorites').map((p) => p.id)).toEqual(['a']);
  });
});

describe('matchingProducts', () => {
  it('searches name, SKU, barcode and category', () => {
    expect(matchingProducts(products, 'glass').map((p) => p.id)).toEqual(['a']);
    expect(matchingProducts(products, '222').map((p) => p.id)).toEqual(['c']);
    expect(matchingProducts(products, 'm1').map((p) => p.id)).toEqual(['b']);
    expect(matchingProducts(products, '')).toHaveLength(3);
  });
});

describe('restoreQuickLines', () => {
  it('drops lines for deleted products and refreshes option prices', () => {
    const restored = restoreQuickLines([
      { productId: 'gone', quantity: '1', price: '1' },
      { productId: 'a', optionId: 'pack', quantity: '2', price: '80' },
      { productId: 'b', quantity: '1', price: '25' },
      { productId: 'a', optionId: 'removed', quantity: '1', price: '70' },
    ], products);
    expect(restored).toEqual([
      { productId: 'a', optionId: 'pack', quantity: '2', price: '90' },
      { productId: 'b', quantity: '1', price: '25' },
      { productId: 'a', optionId: 'removed', quantity: '1', price: '70' },
    ]);
  });
});
