import { describe, expect, it } from 'vitest';
import { ALL_ALUMINIUM, aluminiumGroup, categoryFinishes, foldsAluminium, sectionsCategory, type CatalogFilters } from './catalog-aluminium';

const open: CatalogFilters = { search: '', finish: '', category: 'All', stock: 'all', unit: 'All', favoritesOnly: false };

describe('foldsAluminium', () => {
  it('folds the sections into one row while nothing narrows the list', () => {
    expect(foldsAluminium(open)).toBe(true);
    expect(foldsAluminium({ ...open, search: '  ' })).toBe(true);
  });
  it('shows each section again for a search or any filter', () => {
    for (const change of [{ search: 'track' }, { finish: 'silver' }, { finish: ALL_ALUMINIUM }, { category: 'Hardware' }, { stock: 'low' }, { unit: 'KG' }, { favoritesOnly: true }]) {
      expect(foldsAluminium({ ...open, ...change })).toBe(false);
    }
  });
});

describe('aluminiumGroup', () => {
  const finishes = [{ id: 'silver', name: 'Silver' }, { id: 'color', name: 'Color' }, { id: 'wooden', name: 'Wooden' }];
  it('adds up the sections, their kg and pieces, and names the finishes in use', () => {
    const products = [{ id: 'a', finishId: 'silver' }, { id: 'b', finishId: 'color' }, { id: 'c', finishId: 'silver' }, { id: 'glass', finishId: null }];
    const inventory = { a: { quantity: '10.100', pieceCount: 4 }, b: { quantity: '0.200', pieceCount: null }, glass: { quantity: '50' } };
    expect(aluminiumGroup(products, inventory, finishes)).toEqual({ sections: 3, kg: 10.3, pieces: 4, finishes: ['Silver', 'Color'] });
  });
  it('is nothing for a shop without sections', () => {
    expect(aluminiumGroup([{ id: 'glass' }], {}, finishes)).toBeNull();
  });
});

describe('the finishes under a category', () => {
  const finishes = [{ id: 'silver', name: 'Silver' }, { id: 'color', name: 'Color' }, { id: 'wooden', name: 'Wooden' }];
  const products = [{ finishId: 'silver', category: 'Aluminium' }, { finishId: 'color', category: ' Aluminium ' }, { finishId: null, category: 'Glass' }];
  it('offers the finishes the chosen category uses, and none elsewhere', () => {
    expect(categoryFinishes('Aluminium', products, finishes).map((finish) => finish.name)).toEqual(['Silver', 'Color']);
    expect(categoryFinishes('Glass', products, finishes)).toEqual([]);
    expect(categoryFinishes('All', products, finishes)).toEqual([]);
  });
  it('finds the one category the sections are filed under', () => {
    expect(sectionsCategory(products)).toBe('Aluminium');
    expect(sectionsCategory([...products, { finishId: 'wooden', category: 'Profiles' }])).toBeNull();
    expect(sectionsCategory([{ finishId: 'silver', category: '' }])).toBeNull();
    expect(sectionsCategory([{ finishId: null, category: 'Glass' }])).toBeNull();
  });
});
