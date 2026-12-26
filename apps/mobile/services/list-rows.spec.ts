import { describe, expect, it } from 'vitest';
import { chunkRows, listingCardWidth, listingColumns, withDayHeadings } from './list-rows';

describe('listingColumns', () => {
  it('uses one column for lists and narrow screens, two or three for grids', () => {
    expect(listingColumns('list', 900)).toBe(1);
    expect(listingColumns('grid', 0)).toBe(1);
    expect(listingColumns('grid', 299)).toBe(1);
    expect(listingColumns('grid', 328)).toBe(2);
    expect(listingColumns('grid', 600)).toBe(3);
    expect(listingColumns('grid', 600, 2)).toBe(2);
  });
  it('rounds card widths down', () => {
    expect(listingCardWidth(329, 2)).toBe(158);
    expect(listingCardWidth(0, 2)).toBeUndefined();
    expect(listingCardWidth(328, 1)).toBe(328);
  });
});

describe('chunkRows', () => {
  it('splits items into rows and keeps a short last row', () => {
    expect(chunkRows([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkRows([1, 2], 1)).toEqual([[1], [2]]);
    expect(chunkRows([], 3)).toEqual([]);
    expect(chunkRows([1, 2], 0)).toEqual([[1], [2]]);
  });
});

describe('withDayHeadings', () => {
  it('adds one heading before each new day', () => {
    const items = [{ id: 'a', day: '2026-12-25' }, { id: 'b', day: '2026-12-25' }, { id: 'c', day: '2026-12-24' }];
    expect(withDayHeadings(items, (item) => item.day, (item) => item.id)).toEqual([
      { type: 'day', key: 'day:2026-12-25', day: '2026-12-25' },
      { type: 'item', key: 'a', item: items[0] },
      { type: 'item', key: 'b', item: items[1] },
      { type: 'day', key: 'day:2026-12-24', day: '2026-12-24' },
      { type: 'item', key: 'c', item: items[2] },
    ]);
    expect(withDayHeadings([], () => '', () => '')).toEqual([]);
  });
});
