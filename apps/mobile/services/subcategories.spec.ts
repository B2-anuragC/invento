import { describe, expect, it } from 'vitest';
import { inSubcategory, savedSpelling, subcategoriesOf } from './subcategories';

const products = [
  { category: 'Glass', subcategory: 'One way' },
  { category: 'Glass', subcategory: 'Chowkri' },
  { category: ' Glass ', subcategory: ' bajri ' },
  { category: 'Glass', subcategory: 'one WAY' },
  { category: 'Glass', subcategory: null },
  { category: 'Hardware', subcategory: 'Screws' },
  { category: null, subcategory: 'Loose' },
];

describe('subcategoriesOf', () => {
  it('lists what the category already uses, A to Z, each once', () => {
    expect(subcategoriesOf(products, 'Glass')).toEqual(['bajri', 'Chowkri', 'One way']);
    expect(subcategoriesOf(products, 'Hardware')).toEqual(['Screws']);
  });
  it('offers nothing without a category', () => {
    expect(subcategoriesOf(products, 'All')).toEqual([]);
    expect(subcategoriesOf(products, '')).toEqual([]);
    expect(subcategoriesOf(products, 'Paint')).toEqual([]);
  });
});

describe('inSubcategory', () => {
  it('matches whatever the capitals, and everything when none is chosen', () => {
    expect(inSubcategory({ subcategory: 'one WAY' }, 'One way')).toBe(true);
    expect(inSubcategory({ subcategory: 'Chowkri' }, 'One way')).toBe(false);
    expect(inSubcategory({ subcategory: null }, 'One way')).toBe(false);
    expect(inSubcategory({ subcategory: null }, '')).toBe(true);
  });
});

describe('savedSpelling', () => {
  it('reuses a saved name that differs only in capitals or spaces', () => {
    expect(savedSpelling(' screws ', ['Screws', 'Wooden fitting'])).toBe('Screws');
    expect(savedSpelling('Hinges', ['Screws'])).toBe('Hinges');
  });
});
