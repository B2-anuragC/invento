import { describe, expect, it } from 'vitest';

import {
  IMPORT_COLUMNS,
  importHeaderMap,
  importTemplateCsv,
  mapImportRows,
  missingImportColumns,
  parseImportBoolean,
  parseImportDate,
  parseImportDecimal,
  parseImportPaymentMethod,
  parseImportUnit,
  toCsv,
} from './imports.js';

describe('import cell parsing', () => {
  it('reads dates in Indian order, ISO order and Excel serials (SH-IMP-01)', () => {
    expect(parseImportDate('15/01/2026')).toBe('2026-01-15');
    expect(parseImportDate('5-1-26')).toBe('2026-01-05');
    expect(parseImportDate('2026-01-15')).toBe('2026-01-15');
    expect(parseImportDate('15 Jan 2026')).toBe('2026-01-15');
    expect(parseImportDate(46037)).toBe('2026-01-15');
    expect(parseImportDate('31/02/2026')).toBeNull();
    expect(parseImportDate('tomorrow')).toBeNull();
  });

  it('reads units, payment methods and yes/no by common names (SH-IMP-02)', () => {
    expect(parseImportUnit('Kgs')).toBe('KG');
    expect(parseImportUnit('pcs')).toBe('PIECE');
    expect(parseImportUnit('SQUARE_FOOT')).toBe('SQUARE_FOOT');
    expect(parseImportUnit('crate')).toBeNull();
    expect(parseImportPaymentMethod('GPay')).toBe('UPI');
    expect(parseImportPaymentMethod('Bank transfer')).toBe('BANK_TRANSFER');
    expect(parseImportPaymentMethod('barter')).toBeNull();
    expect(parseImportBoolean('Yes')).toBe(true);
    expect(parseImportBoolean('0')).toBe(false);
    expect(parseImportBoolean('maybe')).toBeNull();
  });

  it('reads amounts with rupee signs and commas, refusing extra decimals (SH-IMP-03)', () => {
    expect(parseImportDecimal('₹1,250.50', 2)).toBe('1250.5');
    expect(parseImportDecimal('45.00', 2)).toBe('45');
    expect(parseImportDecimal(12.5, 2)).toBe('12.5');
    expect(parseImportDecimal('1.234', 2)).toBeNull();
    expect(parseImportDecimal('-3', 2)).toBeNull();
    expect(parseImportDecimal('abc', 2)).toBeNull();
  });

  it('matches headers by label or alias, ignoring case and spacing (SH-IMP-04)', () => {
    expect(importHeaderMap('sales', ['Invoice No', ' QTY ', 'Item Code', 'Whatever'])).toEqual({ 'Invoice No': 'billRef', ' QTY ': 'quantity', 'Item Code': 'sku' });
    expect(missingImportColumns('sales', ['Bill ref', 'SKU'])).toEqual(['Date', 'Quantity']);
  });
});

describe('product rows', () => {
  const row = { Name: 'Rice', SKU: 'rice-1', Unit: 'kg', 'Purchase price': '40', 'Selling price': '50', 'Opening stock': '10' };

  it('maps a good row with defaults (SH-IMP-05)', () => {
    const { records, errors } = mapImportRows('products', [row]);
    expect(errors).toEqual([]);
    expect(records).toEqual([{ row: 2, name: 'Rice', sku: 'RICE-1', unit: 'KG', purchasePrice: '40', sellingPrice: '50', minimumStock: '0', openingStock: '10' }]);
  });

  it('reads the subcategory, which needs a category, and puts it in the template', () => {
    const glass = { ...row, Category: 'Glass', 'Sub Category': 'One way' };
    expect(mapImportRows('products', [glass]).records[0]).toMatchObject({ category: 'Glass', subcategory: 'One way' });
    const { records, errors } = mapImportRows('products', [{ ...row, Subcategory: 'One way' }]);
    expect(records).toEqual([]);
    expect(errors).toEqual([expect.objectContaining({ row: 2, message: 'Give the category this subcategory belongs to.' })]);
    expect(importTemplateCsv('products').split('\n')[0]).toContain('Category,Subcategory');
  });

  it('reports bad cells and duplicate SKUs, and skips blank rows (SH-IMP-06)', () => {
    const { records, errors, rowCount } = mapImportRows('products', [
      row,
      {},
      { ...row, SKU: 'RICE-1' },
      { ...row, SKU: 'x y', Unit: 'crate', 'Selling price': '1.234' },
    ]);
    expect(rowCount).toBe(3);
    expect(records).toHaveLength(1);
    expect(errors.map((e) => [e.row, e.column])).toEqual([
      [4, 'SKU'],
      [5, 'SKU'],
      [5, 'Unit'],
      [5, 'Selling price'],
    ]);
  });
});

describe('bill rows', () => {
  const line = (extra: Record<string, string>) => ({ 'Bill ref': 'INV-1', Date: '15/01/2026', Customer: 'Ravi', SKU: 'rice-1', Quantity: '2', ...extra });

  it('groups rows into bills and merges a repeated SKU at the same price (SH-IMP-07)', () => {
    const { records, errors } = mapImportRows('sales', [
      line({ 'Payment method': 'UPI', 'Amount paid': '0', Discount: '10%' }),
      { 'Bill ref': 'INV-1', SKU: 'oil-1', Quantity: '1', 'Selling price': '120' },
      { 'Bill ref': 'inv-1', SKU: 'RICE-1', Quantity: '1.5' },
      line({ 'Bill ref': 'INV-2', Customer: '' }),
    ]);
    expect(errors).toEqual([]);
    expect(records).toEqual([
      {
        rows: [2, 3, 4],
        billRef: 'INV-1',
        date: '2026-01-15',
        party: 'Ravi',
        paymentMethod: 'UPI',
        amountPaid: '0',
        discountPercent: '10',
        lines: [
          { row: 2, sku: 'RICE-1', quantity: '3.5' },
          { row: 3, sku: 'OIL-1', quantity: '1', price: '120' },
        ],
      },
      { rows: [5], billRef: 'INV-2', date: '2026-01-15', lines: [{ row: 5, sku: 'RICE-1', quantity: '2' }] },
    ]);
  });

  it('skips a whole bill when one row is bad or disagrees with its first row (SH-IMP-08)', () => {
    const { records, errors } = mapImportRows('sales', [
      line({}),
      line({ Date: '16/01/2026', SKU: 'oil-1' }),
      line({ 'Bill ref': 'INV-2', Quantity: '0' }),
      line({ 'Bill ref': 'INV-3' }),
    ]);
    expect(records.map((r) => r.billRef)).toEqual(['INV-3']);
    expect(errors).toEqual([
      { row: 2, message: 'Bill INV-1 is skipped: fix its other rows.' },
      { row: 3, column: 'Date', message: 'Differs from row 2 of the same bill INV-1.' },
      { row: 4, column: 'Quantity', message: 'Quantity must be more than 0, with at most 3 decimals.' },
    ]);
  });

  it('requires a supplier on purchases (SH-IMP-09)', () => {
    const { records, errors } = mapImportRows('purchases', [{ 'Bill ref': 'P-1', Date: '2026-01-15', SKU: 'A1', Quantity: '1' }]);
    expect(records).toEqual([]);
    expect(errors[0]).toEqual({ row: 2, column: 'Supplier', message: 'Supplier is required.' });
  });
});

describe('csv output', () => {
  it('quotes fields and neutralises formulas (SH-IMP-10)', () => {
    expect(toCsv([['a,b', 'say "hi"', '=SUM(A1)', '-5']])).toBe('"a,b","say ""hi""",\'=SUM(A1),-5\r\n');
  });

  it('builds a template with every column label (SH-IMP-11)', () => {
    const [header] = importTemplateCsv('purchases').split('\r\n');
    expect(header.split(',')).toEqual(IMPORT_COLUMNS.purchases.map((c) => c.label));
  });
});
