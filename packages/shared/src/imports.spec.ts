import { describe, expect, it } from 'vitest';

import {
  IMPORT_COLUMNS,
  importColumnRule,
  importHeaderLabel,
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
    expect(importTemplateCsv('products').split('\n')[0]).toContain('Category (optional),Subcategory (optional)');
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

  it('builds a template with every column, optional ones marked so (SH-IMP-11)', () => {
    const [header] = importTemplateCsv('purchases').split('\r\n');
    const labels = header.split(',');
    expect(labels).toEqual(IMPORT_COLUMNS.purchases.map(importHeaderLabel));
    expect(labels).toContain('Supplier');
    expect(labels).toContain('Supplier GSTIN (optional)');
    expect(labels).toContain('Due date (optional)');
  });
});

describe('the template as an import file', () => {
  const templateRows = (type: 'products' | 'sales' | 'purchases') => {
    const columns = IMPORT_COLUMNS[type];
    const row = (cell: (c: (typeof columns)[number]) => string) => Object.fromEntries(columns.map((c) => [importHeaderLabel(c), cell(c)]));
    return { headers: columns.map(importHeaderLabel), rules: row(importColumnRule), example: row((c) => c.example) };
  };

  it('reads headers marked (optional) as the plain column (SH-IMP-12)', () => {
    for (const type of ['products', 'sales', 'purchases'] as const) {
      const { headers } = templateRows(type);
      expect(missingImportColumns(type, headers)).toEqual([]);
      expect(importHeaderMap(type, headers)).toEqual(Object.fromEntries(IMPORT_COLUMNS[type].map((c) => [importHeaderLabel(c), c.key])));
    }
    expect(importHeaderMap('products', ['barcode (Optional)', 'Sub category(optional)'])).toEqual({ 'barcode (Optional)': 'barcode', 'Sub category(optional)': 'subcategory' });
    expect(missingImportColumns('products', ['Name', 'Unit', 'Purchase price', 'Selling price'])).toEqual(['SKU']);
  });

  it('says in every cell of the rules row whether the column is needed and what goes in it (SH-IMP-13)', () => {
    for (const type of ['products', 'sales', 'purchases'] as const) {
      for (const column of IMPORT_COLUMNS[type]) {
        const rule = importColumnRule(column);
        expect(rule.startsWith(column.required ? 'Rule: Required. ' : 'Rule: Optional. ')).toBe(true);
        expect(rule.length).toBeGreaterThan('Rule: Required. '.length);
      }
      expect(importTemplateCsv(type).split('\r\n')[1]).toContain('Rule: Required.');
    }
  });

  it('skips the rules row and keeps the row numbers of the rows after it (SH-IMP-14)', () => {
    const { rules, example } = templateRows('products');
    const ok = mapImportRows('products', [rules, example]);
    expect(ok.errors).toEqual([]);
    expect(ok.rowCount).toBe(1);
    expect(ok.records).toHaveLength(1);
    expect(ok.records[0]).toMatchObject({ row: 3, sku: 'RICE-001' });

    const bad = mapImportRows('products', [rules, { ...example, [importHeaderLabel(IMPORT_COLUMNS.products[0])]: '' }]);
    expect(bad.errors.map((e) => e.row)).toEqual([3]);

    for (const type of ['sales', 'purchases'] as const) {
      const bills = templateRows(type);
      const read = mapImportRows(type, [bills.rules, bills.example]);
      expect(read.errors).toEqual([]);
      expect(read.records).toHaveLength(1);
    }
  });

  it('still reads a row where only some cells start like a rule (SH-IMP-15)', () => {
    const { example } = templateRows('products');
    const { records, errors } = mapImportRows('products', [{ ...example, Name: 'Rule: steel 12 inch' }]);
    expect(errors).toEqual([]);
    expect(records[0]).toMatchObject({ name: 'Rule: steel 12 inch' });
  });
});

describe('party details and due date on a bill', () => {
  const line = (extra: Record<string, string>) => ({ 'Bill ref': 'P-1', Date: '15/01/2026', Supplier: 'Jindal', SKU: 'a1', Quantity: '2', ...extra });

  it('reads address, GSTIN, email and due date (SH-IMP-16)', () => {
    const { records, errors } = mapImportRows('purchases', [
      line({ 'Supplier address (optional)': '12 Ring Road', 'Supplier GSTIN': '27aapfu0939f1zv', 'Supplier email': 'a@b.in', 'Amount paid': '0', 'Due date (optional)': '15/02/2026' }),
    ]);
    expect(errors).toEqual([]);
    expect(records[0]).toMatchObject({ partyAddress: '12 Ring Road', partyGstin: '27AAPFU0939F1ZV', partyEmail: 'a@b.in', dueDate: '2026-02-15' });
  });

  it('refuses a bad GSTIN or email, a due date before the bill, and details without a name (SH-IMP-17)', () => {
    const fields = (rows: Record<string, string>[], type: 'sales' | 'purchases' = 'purchases') => mapImportRows(type, rows).errors.map((e) => e.column);
    expect(fields([line({ 'Supplier GSTIN': '123' })])).toEqual(['Supplier GSTIN']);
    expect(fields([line({ 'Supplier email': 'not-an-email' })])).toEqual(['Supplier email']);
    expect(fields([line({ 'Due date': '01/01/2026' })])).toEqual(['Due date']);
    expect(fields([{ 'Bill ref': 'S-1', Date: '15/01/2026', SKU: 'a1', Quantity: '1', 'Customer address': '12 Ring Road' }], 'sales')).toEqual(['Customer address']);
  });
});
