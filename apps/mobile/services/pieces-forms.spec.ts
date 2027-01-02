import { describe, expect, it } from 'vitest';

import { billBundles, billSections, billStart, bundleDraftsKg, lineSectionsError, weighedError, sectionDrafts, sectionsInput, type BillSection } from './aluminium';
import { addEditLine, billEditInput, billEditPreview, editFormFromBill, type EditableBill } from './bill-edit';
import { decodeDraftLines, encodeDraftLines } from './bill-lines';
import { returnPreview, type ReturnBill } from './bill-returns';
import { formatMovement, formatStock } from './format';
import { receiptShareText } from './receipt-text';

const finish = { id: 'kg', name: 'Aluminium Silver', unit: 'KG', gstRate: '0', sellingPrice: '280', purchasePrice: '250', finishId: 's', section: null };
const top = { id: 'top', name: '3 Track Top Silver', unit: 'FOOT', sellingPrice: '0', finishId: 's', section: '3 Track Top', pieceLengthFeet: '16' };
const sold = (extra: Partial<BillSection> = {}): BillSection => ({ productId: 'top', name: '3 Track Top', pieces: 2, feet: '5', lengthFeet: '16', stockFeet: '37', returnedFeet: '0', ...extra });

describe('sections on forms', () => {
  it('needs at least one section under a finish and nothing elsewhere', () => {
    expect(lineSectionsError({}, undefined)).toBe('');
    expect(lineSectionsError(finish, [])).toBe('Add at least one section.');
    expect(lineSectionsError(finish, [{ productId: 'top', pieces: '1.5', feet: '' }])).not.toBe('');
    // A section may be only named.
    expect(lineSectionsError(finish, [{ productId: 'top', pieces: '', feet: '' }])).toBe('');
    expect(sectionsInput(finish, [{ productId: 'top', pieces: '2', feet: '5.0', lengthFeet: '14' }])).toEqual({ sections: [{ productId: 'top', pieces: 2, feet: '5', lengthFeet: '14' }] });
    expect(sectionsInput({}, [{ productId: 'top', pieces: '2', feet: '' }])).toEqual({});
    expect(formatStock('123', top)).toBe('7 pcs + 11 ft');
    expect(formatStock('84.5', finish)).toBe('84.5 kg');
    expect([formatMovement('-37', top), formatMovement('-4', finish)]).toEqual(['−(2 pcs + 5 ft)', '-4 kg']);
  });

  it('opens a bill for a section on its finish', () => {
    expect(billStart('top', [finish, top])).toEqual({ productId: 'kg', sections: [{ productId: 'top', pieces: '', feet: '' }] });
    expect(billStart('kg', [finish, top])).toEqual({ productId: 'kg' });
    expect(billStart('gone', [finish, top])).toBeNull();
  });

  it('keeps a length only when it is not the usual one', () => {
    expect(sectionDrafts([sold()], [top])).toEqual([{ productId: 'top', pieces: '2', feet: '5' }]);
    expect(sectionDrafts([sold({ lengthFeet: '14.00', feet: '0' })], [top])).toEqual([{ productId: 'top', pieces: '2', feet: '', lengthFeet: '14' }]);
  });

  it('keeps typed sections in a draft and leaves other drafts as they were', () => {
    const lines = [{ productId: 'kg', quantity: '12.4', price: '280', sections: [{ productId: 'top', pieces: '3', feet: '' }] }, { productId: 'glass', quantity: '2', price: '90' }];
    const saved = encodeDraftLines(lines);
    expect(encodeDraftLines([lines[1]])).not.toHaveProperty('sections');
    expect(decodeDraftLines(saved, () => '1')).toEqual(lines);
  });

  it('takes back typed sections, or all that are left with the whole line', () => {
    const bill = { id: 'b', kind: 'sale', items: [{ id: 'l', name: 'Aluminium Silver', quantity: '12.4', lineTotal: '3472', sections: [sold()] }], total: '3472' } as ReturnBill;
    expect(returnPreview(bill, { l: '4.1' }, { l: [{ productId: 'top', pieces: '4', feet: '' }] }).error).toMatch(/^Aluminium Silver: .*3 Track Top/);
    expect(returnPreview(bill, { l: '4.1' }, { l: [{ productId: 'top', pieces: '1', feet: '' }] })).toMatchObject({ error: '', items: [{ itemId: 'l', quantity: '4.1', sections: [{ productId: 'top', pieces: 1 }] }] });
    expect(returnPreview(bill, { l: '12.4' }).items).toEqual([{ itemId: 'l', quantity: '12.4' }]);
  });

  it('keeps, edits and prints a purchase bundle by bundle', () => {
    const request = [{ kg: '27.5', sections: [{ productId: 'top', pieces: 12 }] }, { kg: '30.1', sections: [{ productId: 'top', pieces: 10, feet: '3' }] }];
    const products = [finish, { ...top, status: 'ACTIVE' }];
    const sections = billSections({ productId: 'kg', quantity: '57.6', bundles: request }, finish, products);
    expect(sections).toMatchObject([{ productId: 'top', pieces: 22, feet: '3', stockFeet: '355' }]);
    expect(() => billSections({ productId: 'kg', quantity: '57', bundles: request }, finish, products)).toThrow(/do not add up/);
    expect(billBundles(request.slice(0, 1), products)).toBeUndefined();
    const bundles = billBundles(request, products)!;
    const bill: EditableBill = { id: 'p', status: 'COMPLETED', total: '14400', amountPaid: '0', chargeGst: false, items: [{ productId: 'kg', quantity: '57.6', purchasePrice: '250', sections, bundles }] };
    const form = editFormFromBill('purchase', bill, products);
    expect(form.lines[0].bundles).toEqual([{ kg: '27.5', sections: [{ productId: 'top', pieces: '12', feet: '' }] }, { kg: '30.1', sections: [{ productId: 'top', pieces: '10', feet: '3' }] }]);
    expect(billEditPreview('purchase', bill, form, { kg: finish }).error).toMatch('Change an item');
    const typed = [form.lines[0].bundles![0], { ...form.lines[0].bundles![1], kg: '31' }];
    expect(bundleDraftsKg(typed)).toBe('58.5');
    expect(weighedError(finish, { bundles: [typed[0], { kg: '', sections: [] }] })).toBe('Bundle 2: Enter the weight of this bundle.');
    const edited = billEditInput('purchase', bill, { ...form, lines: [{ ...form.lines[0], quantity: '58.5', bundles: typed }] }, { kg: finish }, { requestId: 'r', reason: 'x', refundMethod: 'CASH' });
    expect(edited.items[0]).toMatchObject({ quantity: '58.5', bundles: [request[0], { ...request[1], kg: '31' }] });
    expect(edited.items[0]).not.toHaveProperty('sections');
    const text = receiptShareText({ kind: 'purchase', date: '2026-12-05', contact: 'Jindal', items: [{ name: 'Aluminium Silver', quantity: 57.6, label: 'kg', sections, bundles }] }, { title: 'Purchase', identifier: 'P1' });
    expect(text).toContain('   Bundle 1 · 27.5 kg\n   3 Track Top · 12 pcs\n   Bundle 2 · 30.1 kg\n   3 Track Top · 10 pcs + 3 ft');
  });

  it('edits the sections of a bill', () => {
    const bill: EditableBill = { id: 'b', status: 'COMPLETED', total: '2800', amountPaid: '2800', revision: 1, chargeGst: false, items: [{ productId: 'kg', unit: 'KG', quantity: '10', sellingPrice: '280', sections: [sold()] }] };
    const products = { kg: finish, top };
    const form = editFormFromBill('sale', bill, [finish, top]);
    const preview = (pieces: string) => billEditPreview('sale', bill, { ...form, lines: [{ ...form.lines[0], sections: [{ productId: 'top', pieces, feet: '5' }] }] }, products).error;
    expect(preview('2')).toMatch('Change an item');
    expect(preview('3')).toBe('');
    expect(billEditPreview('sale', bill, { ...form, lines: [{ ...form.lines[0], sections: [] }] }, products).error).toBe('Aluminium Silver: Add at least one section.');
    expect(billEditInput('sale', bill, { ...form, lines: [{ ...form.lines[0], sections: [{ productId: 'top', pieces: '4', feet: '' }] }] }, products, { requestId: 'r', reason: 'Recount', refundMethod: 'CASH' }).items[0].sections).toEqual([{ productId: 'top', pieces: 4 }]);
    // Aluminium is weighed, so an added line waits for its kg.
    expect(addEditLine('sale', [], finish)[0]).toMatchObject({ quantity: '', sections: [] });
  });

  it('shares a receipt with the sections named and no weight for them', () => {
    const text = receiptShareText({ kind: 'sale', date: '2027-01-02', contact: 'Ravi', total: '2800', subtotal: '2800', chargeGst: false, items: [{ name: 'Aluminium Silver', quantity: 10, label: 'kg', price: 280, sections: [sold(), sold({ productId: 'x', name: 'Interlock', pieces: 0, feet: '0' })] }] }, { title: 'Receipt', identifier: '1' });
    expect(text).toContain('Aluminium Silver · 10 kg');
    expect(text).toContain('   3 Track Top · 2 pcs + 5 ft');
    expect(text.split('\n')).toContain('   Interlock');
  });
});
