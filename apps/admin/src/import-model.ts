import {
  importColumnRule,
  importTemplateRows,
  IMPORT_COLUMNS,
  IMPORT_MAX_BILLS,
  IMPORT_MAX_PRODUCTS,
  mapImportRows,
  missingImportColumns,
  toCsv,
  type ImportError,
  type ImportRecord,
  type ImportRecordResult,
  type ImportType,
} from "@invento/shared";

export type SheetRow = Record<string, unknown>;
/** `firstRow` is the sheet row number of rows[0], for error messages. */
export type Sheet = { headers: string[]; rows: SheetRow[]; firstRow: number };

/** Biggest file accepted: well past a few thousand rows, small enough to parse in the browser. */
export const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Most data rows read from one file. */
export const IMPORT_MAX_ROWS = 10000;

type SheetJs = typeof import("xlsx");
let sheetJs: Promise<SheetJs> | undefined;
// Loaded on first use, so the spreadsheet reader is not in the main bundle.
const loadSheetJs = () => (sheetJs ??= import("xlsx"));

/**
 * The template as an Excel file: the headers, one example row, and on every header cell
 * a comment saying what goes in that column (shown when the cell is hovered).
 */
export async function templateWorkbook(type: ImportType, xlsx?: SheetJs): Promise<ArrayBuffer> {
  const XLSX = xlsx ?? (await loadSheetJs());
  const columns = IMPORT_COLUMNS[type];
  const rows = importTemplateRows(type);
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  columns.forEach((column, index) => {
    const cell = sheet[XLSX.utils.encode_cell({ r: 0, c: index })];
    if (!cell) return;
    const comment = [{ a: "Invento", t: importColumnRule(column) }] as NonNullable<typeof cell.c>;
    comment.hidden = true;
    cell.c = comment;
  });
  sheet["!cols"] = rows[0].map((label) => ({ wch: Math.max(12, label.length + 2) }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Import");
  return XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

/**
 * Reads the first sheet of a CSV or Excel file into rows of header → cell.
 * CSV cells stay text (so "007" keeps its zeros); Excel cells keep numbers and dates.
 */
export async function readSheet(name: string, data: ArrayBuffer, xlsx?: SheetJs): Promise<Sheet> {
  const XLSX = xlsx ?? (await loadSheetJs());
  const csv = /\.(csv|txt)$/i.test(name);
  const book = csv
    ? XLSX.read(new TextDecoder("utf-8").decode(data).replace(/^﻿/, ""), { type: "string", raw: true, dense: true })
    : XLSX.read(data, { type: "array", cellDates: true, dense: true });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) return { headers: [], rows: [], firstRow: 2 };
  // Blank rows are kept so every row keeps its sheet row number.
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", raw: true, blankrows: true });
  const blank = (row: unknown[]) => row.every((cell) => String(cell ?? "").trim() === "");
  while (matrix.length && blank(matrix[matrix.length - 1])) matrix.pop();
  const headerIndex = matrix.findIndex((row) => !blank(row));
  if (headerIndex < 0) return { headers: [], rows: [], firstRow: 2 };
  const headers = matrix[headerIndex].map((cell) => String(cell ?? "").trim());
  const rows = matrix.slice(headerIndex + 1).map((cells) => {
    const row: SheetRow = {};
    headers.forEach((header, index) => {
      if (header) row[header] = cells[index] ?? "";
    });
    return row;
  });
  return { headers: headers.filter(Boolean), rows, firstRow: headerIndex + 2 };
}

export type ImportPreview = {
  type: ImportType;
  sheet: Sheet;
  /** Sheet row number of rows[0]. */
  firstRow: number;
  records: ImportRecord[];
  errors: ImportError[];
  rowCount: number;
  /** A problem with the whole file; nothing can be imported. */
  fileError?: string;
};

export function previewImport(type: ImportType, sheet: Sheet): ImportPreview {
  const firstRow = sheet.firstRow;
  const missing = missingImportColumns(type, sheet.headers);
  const base = { type, sheet, firstRow, records: [], errors: [], rowCount: 0 };
  if (!sheet.headers.length) return { ...base, fileError: "The file is empty." };
  if (missing.length) return { ...base, fileError: `Columns missing: ${missing.join(", ")}. Download the template to see the layout.` };
  if (sheet.rows.length > IMPORT_MAX_ROWS) return { ...base, fileError: `The file has more than ${IMPORT_MAX_ROWS} rows. Split it into smaller files.` };
  const mapped = mapImportRows(type, sheet.rows, firstRow);
  if (!mapped.rowCount) return { ...base, fileError: "The file has headers but no rows." };
  return { ...base, ...mapped, records: mapped.records as ImportRecord[] };
}

export const recordRows = (record: ImportRecord) => ("rows" in record ? record.rows : [record.row]);

/** The records a check said can be imported, in file order. */
export function checkedRecords(records: ImportRecord[], check: ImportRecordResult[]): ImportRecord[] {
  const ok = new Set(check.filter((r) => r.status === "ok").map((r) => r.rows[0]));
  return records.filter((record) => ok.has(recordRows(record)[0]));
}

/** Where a file's records are sent: aluminium bills go with the other bills. */
export const importPath = (type: ImportType) => `/imports/${type === "aluminium-sales" ? "sales" : type === "aluminium-purchases" ? "purchases" : type}`;

/** Requests of at most the API's limit each. */
export function importChunks<T>(type: ImportType, records: T[]): T[][] {
  const size = type === "products" || type === "aluminium-sections" ? IMPORT_MAX_PRODUCTS : IMPORT_MAX_BILLS;
  const chunks: T[][] = [];
  for (let i = 0; i < records.length; i += size) chunks.push(records.slice(i, i + size));
  return chunks;
}

export type ImportTally = { ok: number; created: number; exists: number; error: number };
export function tally(results: ImportRecordResult[]): ImportTally {
  const counts: ImportTally = { ok: 0, created: 0, exists: 0, error: 0 };
  for (const result of results) counts[result.status]++;
  return counts;
}

/** Each sheet row's problems, from the file check and from the server. */
export function problemsByRow(errors: ImportError[], results: ImportRecordResult[]): Map<number, string[]> {
  const map = new Map<number, string[]>();
  const add = (row: number, message: string) => map.set(row, [...(map.get(row) ?? []), message]);
  for (const error of errors) add(error.row, error.column ? `${error.column}: ${error.message}` : error.message);
  for (const result of results) if (result.status === "error") for (const row of result.rows) add(row, result.message ?? "Not imported.");
  return map;
}

/**
 * The rows that were not imported, with their problems in a last column, as a
 * CSV to fix and upload again. Rows already in the shop are left out.
 */
export function failedRowsCsv(preview: ImportPreview, results: ImportRecordResult[]): string {
  const problems = problemsByRow(preview.errors, results);
  const headers = preview.sheet.headers;
  const lines: unknown[][] = [[...headers, "Problem"]];
  preview.sheet.rows.forEach((row, index) => {
    const number = preview.firstRow + index;
    const messages = problems.get(number);
    if (messages) lines.push([...headers.map((h) => cellText(row[h])), messages.join(" ")]);
  });
  return toCsv(lines);
}

function cellText(value: unknown): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(value.getDate())}/${pad(value.getMonth() + 1)}/${value.getFullYear()}`;
  }
  return value === null || value === undefined ? "" : String(value);
}

export const importNouns: Record<ImportType, { one: string; many: string }> = {
  products: { one: "product", many: "products" },
  sales: { one: "sale", many: "sales" },
  purchases: { one: "purchase", many: "purchases" },
  "aluminium-sections": { one: "aluminium section", many: "aluminium sections" },
  "aluminium-sales": { one: "aluminium sale", many: "aluminium sales" },
  "aluminium-purchases": { one: "aluminium purchase", many: "aluminium purchases" },
};

export const importColumns = (type: ImportType) => IMPORT_COLUMNS[type];
