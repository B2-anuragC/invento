import { describe, expect, it } from 'vitest';

import { linePieces, linePiecesError, salePiecesError } from './aluminium';
import { addEditLine, billEditInput, billEditPreview, editFormFromBill, type EditableBill } from './bill-edit';
import { decodeDraftLines, encodeDraftLines } from './bill-lines';
import { returnPreview, type ReturnBill } from './bill-returns';
import { formatQuantity } from './format';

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
