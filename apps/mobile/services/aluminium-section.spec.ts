import { describe, expect, it, vi } from 'vitest';

import { addSection, finishSetup, newSectionError, type NewSection } from './aluminium-section';
import { linePieces, linePiecesError, salePiecesError } from './aluminium';
import type { ProductInput, ProductRecord } from './api';
import { addEditLine, billEditInput, billEditPreview, editFormFromBill, type EditableBill } from './bill-edit';
import { decodeDraftLines, encodeDraftLines } from './bill-lines';
import { returnPreview, type ReturnBill } from './bill-returns';
import { formatQuantity } from './format';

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
    const create = vi.fn(async (product: ProductInput) => ({ ...product, id: product.finishId } as ProductRecord));
    const open = vi.fn(async () => ({}) as never);
    const result = await addSection(input(), finishes, [{ ...existing, section: 'Other' }], { create, open });
    expect(create.mock.calls.map(([product]) => [product.name, product.sku, product.sellingPrice, product.usesFinishRate])).toEqual([['3 Track Top Silver', '3-TRACK-TOP-SILVER-2', '280.00', true], ['3 Track Top Color', '3-TRACK-TOP-COLOR', '320.00', true]]);
    expect(open.mock.calls).toEqual([['s', '100', 25], ['c', '0', 0]]);
    expect(result).toMatchObject({ addedFinishIds: ['s', 'c'], problems: [] });
  });

  it('keeps going when one finish or its opening stock fails', async () => {
    const result = await addSection(input(), finishes, [], {
      create: async (product) => { if (product.finishId === 's') throw new Error('SKU is taken.'); return { ...product, id: 'c' } as ProductRecord; },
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

describe('pieces on forms', () => {
  const section = { name: 'Top', finishId: 's' };
  it('needs pieces only for sections and never more than in stock', () => {
    expect(linePiecesError({}, undefined)).toBe('');
    expect(linePiecesError(section, '')).not.toBe('');
    expect(salePiecesError(section, '0', null)).toBe('');
    expect(salePiecesError(section, '1', null)).toMatch('has no piece count yet');
    expect(salePiecesError(section, '23', 22)).toBe('Only 22 pcs available.');
    expect(salePiecesError(section, '22', 22)).toBe('');
    expect(linePieces(section, '0')).toEqual({ pieceCount: 0 });
    expect(linePieces({}, '4')).toEqual({});
    expect(formatQuantity('84.5', 'KG', 22)).toBe('84.5 kg (22 pcs)');
  });

  it('keeps typed pieces in a draft and leaves other drafts as they were', () => {
    const lines = [{ productId: 'top', quantity: '12.4', price: '280', pieces: '3' }, { productId: 'glass', quantity: '2', price: '90' }];
    const saved = encodeDraftLines(lines);
    expect(Object.values(saved.pieces!)).toEqual(['3']);
    expect(encodeDraftLines([lines[1]])).not.toHaveProperty('pieces');
    expect(decodeDraftLines(saved, () => '1')).toEqual(lines);
  });

  it('asks for the pieces coming back when the bill recorded them', () => {
    const bill = { id: 'b', kind: 'sale', items: [{ id: 'l', name: 'Top', quantity: '12.4', lineTotal: '3472', pieceCount: 3 }], total: '3472' } as ReturnBill;
    expect(returnPreview(bill, { l: '4.1' }).error).toMatch('Top: Enter the pieces');
    expect(returnPreview(bill, { l: '4.1' }, { l: '4' }).error).toBe('Top: Only 3 pcs can still be returned.');
    expect(returnPreview(bill, { l: '4.1' }, { l: '1' })).toMatchObject({ error: '', items: [{ itemId: 'l', quantity: '4.1', pieceCount: 1 }] });
    // A bill that never recorded pieces (an older app) can still be returned by kg.
    expect(returnPreview({ ...bill, items: [{ ...bill.items[0], pieceCount: null }] }, { l: '4.1' })).toMatchObject({ error: '', items: [{ itemId: 'l', quantity: '4.1' }] });
  });

  it('edits pieces on a bill: required when recorded or new, optional when never recorded', () => {
    const product = { id: 'top', name: 'Top', unit: 'KG', gstRate: '0', sellingPrice: '280', purchasePrice: '250', finishId: 's' };
    const bill: EditableBill = { id: 'b', status: 'COMPLETED', total: '2800', amountPaid: '2800', revision: 1, chargeGst: false, items: [{ productId: 'top', unit: 'KG', quantity: '10', sellingPrice: '280', pieceCount: 3 }] };
    const form = editFormFromBill('sale', bill);
    const preview = (pieces: string | undefined, of = bill) => billEditPreview('sale', of, { ...form, lines: [{ ...form.lines[0], pieces }] }, { top: product }).error;
    expect(form.lines[0].pieces).toBe('3');
    expect(preview('3')).toMatch('Change an item');
    expect(preview('4')).toBe('');
    expect(preview('')).toMatch('Enter the pieces');
    const older = { ...bill, items: [{ ...bill.items[0], pieceCount: null }] };
    expect(preview(undefined, older)).toMatch('Change an item');
    expect(preview('4', older)).toBe('');
    expect(billEditInput('sale', bill, { ...form, lines: [{ ...form.lines[0], pieces: '4' }] }, { top: product }, { requestId: 'r', reason: 'Recount', refundMethod: 'CASH' }).items[0].pieceCount).toBe(4);
    expect(addEditLine('sale', [], product)[0].pieces).toBe('');
  });
});
