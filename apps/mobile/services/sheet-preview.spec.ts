/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { utils, write } from 'xlsx';
import { columnLetter, previewSheets, PREVIEW_MAX_COLUMNS, PREVIEW_MAX_ROWS } from './sheet-preview';

const base64Of = (text: string) => Buffer.from(text, 'utf8').toString('base64');

function workbookBase64(sheets: Record<string, unknown[][]>) {
  const book = utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) utils.book_append_sheet(book, utils.aoa_to_sheet(rows), name);
  return write(book, { type: 'base64', bookType: 'xlsx' }) as string;
}

describe('sheet preview', () => {
  it('reads a CSV as one sheet of text, keeping leading zeros and long numbers as written', () => {
    const [sheet] = previewSheets(base64Of('Name,Phone,Qty\nRavi,09876543210,3\n"Sharma, A",98765,12.50\n'), 'csv');
    expect(sheet.rows).toEqual([['Name', 'Phone', 'Qty'], ['Ravi', '09876543210', '3'], ['Sharma, A', '98765', '12.50']]);
    expect(sheet).toMatchObject({ columns: 3, totalRows: 3, truncated: false });
  });

  it('reads every Excel sheet with its name', () => {
    const sheets = previewSheets(workbookBase64({ Stock: [['Item', 'Qty'], ['Aluminium silver', 40]], Rates: [['Item', 'Rate'], ['Glass', 120.5]] }), 'excel');
    expect(sheets.map((sheet) => sheet.name)).toEqual(['Stock', 'Rates']);
    expect(sheets[0].rows).toEqual([['Item', 'Qty'], ['Aluminium silver', '40']]);
    expect(sheets[1].rows[1]).toEqual(['Glass', '120.5']);
  });

  it('fills short rows so the table lines up', () => {
    const [sheet] = previewSheets(base64Of('a,b,c\n1\n'), 'csv');
    expect(sheet.rows).toEqual([['a', 'b', 'c'], ['1', '', '']]);
  });

  it('cuts big sheets to the preview size and says so', () => {
    const wide = Array.from({ length: PREVIEW_MAX_COLUMNS + 4 }, (_, index) => `c${index}`).join(',');
    const lines = [wide, ...Array.from({ length: PREVIEW_MAX_ROWS + 50 }, (_, index) => `${index}`)].join('\n');
    const [sheet] = previewSheets(base64Of(lines), 'csv');
    expect(sheet.rows).toHaveLength(PREVIEW_MAX_ROWS);
    expect(sheet.columns).toBe(PREVIEW_MAX_COLUMNS);
    expect(sheet.truncated).toBe(true);
  });

  it('shortens very long cells', () => {
    const [sheet] = previewSheets(base64Of(`note\n${'x'.repeat(200)}\n`), 'csv');
    expect(sheet.rows[1][0]).toHaveLength(80);
    expect(sheet.rows[1][0].endsWith('…')).toBe(true);
  });

  it('labels columns like a spreadsheet', () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });
});
