import { describe, expect, it } from 'vitest';
import { ALL_ALUMINIUM, aluminiumGroup, categoryFinishes, foldsAluminium, listedProducts, sectionsCategory, type CatalogFilters } from './catalog-aluminium';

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
  it('counts the sections, adds up the kg of the finishes, and names the finishes in use', () => {
    const products = [{ id: 'a', finishId: 'silver', section: 'Top' }, { id: 'b', finishId: 'color', section: 'Top' }, { id: 'c', finishId: 'silver', section: 'Lock' }, { id: 'kg-s', finishId: 'silver', section: null }, { id: 'kg-c', finishId: 'color', section: null }, { id: 'glass', finishId: null }];
    const inventory = { 'kg-s': { quantity: '10.100' }, 'kg-c': { quantity: '0.200' }, a: { quantity: '64' }, glass: { quantity: '50' } };
    expect(aluminiumGroup(products, inventory, finishes)).toEqual({ sections: 3, kg: 10.3, finishes: ['Silver', 'Color'] });
    // The KG product of a finish is never a row of its own.
    expect(listedProducts(products).map((product) => product.id)).toEqual(['a', 'b', 'c', 'glass']);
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
