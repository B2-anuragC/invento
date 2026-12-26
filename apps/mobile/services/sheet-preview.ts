// Reads an Excel or CSV file into plain tables for the Gallery's read-only
// preview. Big sheets are cut to a size a phone can draw quickly; the preview
// says so, and the whole file stays as it is in Drive.
// The spreadsheet library (about 1 MB) is loaded only when a preview opens.

/** Files larger than this are not decoded on the phone; they open in Drive instead. */
export const PREVIEW_MAX_BYTES = 5 * 1024 * 1024;
export const PREVIEW_MAX_ROWS = 300;
export const PREVIEW_MAX_COLUMNS = 26;
export const PREVIEW_MAX_CELL = 80;
const MAX_SHEETS = 20;

export type PreviewSheet = {
  name: string;
  rows: string[][];
  columns: number;
  /** Rows and columns the sheet really has. */
  totalRows: number;
  totalColumns: number;
  truncated: boolean;
};

const cellText = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim();
  return text.length > PREVIEW_MAX_CELL ? `${text.slice(0, PREVIEW_MAX_CELL - 1)}…` : text;
};

export class SheetTooLargeError extends Error {
  constructor() { super('This file is too large to preview.'); this.name = 'SheetTooLargeError'; }
}

/** True when a file of `bytes` should not be opened for preview. Unknown sizes are allowed. */
export const tooLargeToPreview = (bytes: number | undefined | null) => typeof bytes === 'number' && bytes > PREVIEW_MAX_BYTES;

/** The file as sheets of text cells, as Excel shows them (formatted numbers and dates). */
export async function previewSheets(base64: string, kind: 'csv' | 'excel'): Promise<PreviewSheet[]> {
  // Base64 is 4 characters per 3 bytes: refuse before decoding or unzipping anything.
  if (tooLargeToPreview(Math.floor((base64.length * 3) / 4))) throw new SheetTooLargeError();
  const { read, utils } = await import('xlsx');
  const workbook = read(base64, { type: 'base64', raw: kind === 'csv', cellDates: false, sheetRows: PREVIEW_MAX_ROWS + 1, dense: true });
  return workbook.SheetNames.slice(0, MAX_SHEETS).map((name) => {
    const sheet = workbook.Sheets[name];
    const all = utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '', blankrows: false });
    const range = sheet['!fullref'] ?? sheet['!ref'];
    const full = range ? utils.decode_range(range) : null;
    const totalRows = Math.max(all.length, full ? full.e.r + 1 : 0);
    const totalColumns = Math.max(0, ...all.map((row) => row.length), full ? full.e.c + 1 : 0);
    const columns = Math.min(Math.max(0, ...all.map((row) => row.length)), PREVIEW_MAX_COLUMNS);
    const rows = all.slice(0, PREVIEW_MAX_ROWS).map((row) => Array.from({ length: columns }, (_, index) => cellText(row[index])));
    return { name, rows, columns, totalRows, totalColumns, truncated: totalRows > PREVIEW_MAX_ROWS || totalColumns > PREVIEW_MAX_COLUMNS };
  });
}

/** Spreadsheet column letters: 0 → A, 25 → Z, 26 → AA. */
export function columnLetter(index: number): string {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  return label;
}
