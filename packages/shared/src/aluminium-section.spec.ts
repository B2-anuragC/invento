import { describe, expect, it, vi } from 'vitest';

import { addSection, finishSetup, newSectionError, type NewSection, type SectionProductInput } from './aluminium-section.js';

const finishes = [{ id: 's', name: 'Silver', sellingRate: '280.00' }, { id: 'c', name: 'Color', sellingRate: '320.00' }];
const input = (extra: Partial<NewSection> = {}): NewSection => ({ section: ' 3  Track Top ', lengthFeet: '', finishes: { s: { pieces: '25', feet: '5' }, c: { pieces: '', feet: '' } }, ...extra });
const existing = { id: 'x', sku: '3-TRACK-TOP-SILVER', status: 'INACTIVE', finishId: 's', section: '3 track top' };

describe('adding a section', () => {
  it('says what to correct', () => {
    expect(newSectionError(input(), finishes, [])).toBe('');
    expect(newSectionError(input({ section: ' ' }), finishes, [])).toMatch('section name');
    expect(newSectionError(input({ finishes: {} }), finishes, [])).toBe('Choose at least one finish.');
    expect(newSectionError(input({ finishes: { c: { pieces: '1.5', feet: '' } } }), finishes, [])).toBe('Color: Enter pieces as a whole number.');
    expect(newSectionError(input({ lengthFeet: '0' }), finishes, [])).toMatch('full length');
    expect(newSectionError(input(), finishes, [existing])).toBe('3 Track Top in Silver already exists, but it is inactive. Reactivate it instead.');
  });

  it('makes one product per finish, stocked in feet, with a free SKU', async () => {
    const create = vi.fn(async (product: SectionProductInput) => ({ ...product, id: product.finishId }));
    const open = vi.fn(async () => ({}) as never);
    const result = await addSection(input(), finishes, [{ ...existing, section: 'Other' }], { create, open });
    expect(create.mock.calls.map(([product]) => [product.name, product.sku, product.unit, product.pieceLengthFeet, product.usesFinishRate])).toEqual([['3 Track Top Silver', '3-TRACK-TOP-SILVER-2', 'FOOT', '16', false], ['3 Track Top Color', '3-TRACK-TOP-COLOR', 'FOOT', '16', false]]);
    expect(open.mock.calls).toEqual([['s', '405'], ['c', '0']]);
    expect(result).toMatchObject({ addedFinishIds: ['s', 'c'], problems: [] });
  });

  it('keeps going when one finish or its opening stock fails', async () => {
    const result = await addSection(input(), finishes, [], {
      create: async (product) => { if (product.finishId === 's') throw new Error('SKU is taken.'); return { ...product, id: 'c' }; },
      open: async () => { throw new Error('No connection.'); },
    });
    expect(result.addedFinishIds).toEqual(['c']);
    expect(result.problems).toEqual(['Silver was not added: SKU is taken.', 'Color was added, but its opening stock was not recorded: No connection. Open the section to record it.']);
  });

  it('sets up only finishes with a rate', () => {
    const drafts = [{ id: '1', name: 'Silver', rate: '280' }, { id: '2', name: 'Wooden', rate: '' }];
    expect(finishSetup(drafts)).toEqual({ error: '', finishes: [{ id: '1', name: 'Silver', sellingRate: '280' }] });
    expect(finishSetup([{ ...drafts[0], rate: '0' }]).error).toMatch('Silver:');
    expect(finishSetup([drafts[1]]).error).toMatch('at least one');
  });
});
