import { describe, expect, it, vi } from 'vitest';

import { addSection, finishSetup, newSectionError, type NewSection, type SectionProductInput } from './aluminium-section.js';

const finishes = [{ id: 's', name: 'Silver', sellingRate: '280.00' }, { id: 'c', name: 'Color', sellingRate: '320.00' }];
const input = (extra: Partial<NewSection> = {}): NewSection => ({ section: ' 3  Track Top ', finishes: { s: { kg: '100', pieces: '25' }, c: { kg: '', pieces: '' } }, purchasePrice: '250', gstRate: '18', hsnCode: '7604', ...extra });
const existing = { id: 'x', sku: '3-TRACK-TOP-SILVER', status: 'INACTIVE', finishId: 's', section: '3 track top' };

describe('adding a section', () => {
  it('says what to correct', () => {
    expect(newSectionError(input(), finishes, [])).toBe('');
    expect(newSectionError(input({ section: ' ' }), finishes, [])).toMatch('section name');
    expect(newSectionError(input({ finishes: {} }), finishes, [])).toBe('Choose at least one finish.');
    expect(newSectionError(input({ finishes: { c: { kg: '1', pieces: '1.5' } } }), finishes, [])).toBe('Color: Enter pieces as a whole number.');
    expect(newSectionError(input(), finishes, [existing])).toBe('3 Track Top in Silver already exists, but it is inactive. Reactivate it instead.');
  });

  it('makes one product per finish, following its rate, with a free SKU', async () => {
    const create = vi.fn(async (product: SectionProductInput) => ({ ...product, id: product.finishId }));
    const open = vi.fn(async () => ({}) as never);
    const result = await addSection(input(), finishes, [{ ...existing, section: 'Other' }], { create, open });
    expect(create.mock.calls.map(([product]) => [product.name, product.sku, product.sellingPrice, product.usesFinishRate])).toEqual([['3 Track Top Silver', '3-TRACK-TOP-SILVER-2', '280.00', true], ['3 Track Top Color', '3-TRACK-TOP-COLOR', '320.00', true]]);
    expect(open.mock.calls).toEqual([['s', '100', 25], ['c', '0', 0]]);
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
