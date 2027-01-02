import { test } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { importTemplateCsv } from "@invento/shared";
import { checkedRecords, failedRowsCsv, importChunks, previewImport, problemsByRow, readSheet, tally } from "../src/import-model.ts";

const encode = (text) => new TextEncoder().encode(text).buffer;

test("reads a CSV as text, keeping row numbers past blank lines", async () => {
  const sheet = await readSheet("items.csv", encode("\uFEFF\r\nName,SKU,Unit\r\nRice,007,kg\r\n,,\r\nDal,8,kg\r\n\r\n"), XLSX);
  assert.deepEqual(sheet, { headers: ["Name", "SKU", "Unit"], firstRow: 3, rows: [{ Name: "Rice", SKU: "007", Unit: "kg" }, { Name: "", SKU: "", Unit: "" }, { Name: "Dal", SKU: "8", Unit: "kg" }] });
});

test("reads an Excel sheet with numbers and dates", async () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Bill ref", "Date", "SKU", "Quantity"], ["A1", new Date(2026, 0, 15), "RICE-1", 2]], { cellDates: true }));
  const data = XLSX.write(book, { type: "array", bookType: "xlsx" });
  const sheet = await readSheet("bills.xlsx", data, XLSX);
  const preview = previewImport("sales", sheet);
  assert.deepEqual(preview.errors, []);
  assert.equal(preview.records[0].date, "2026-01-15");
  assert.equal(preview.records[0].lines[0].quantity, "2");
});

test("refuses a file without the required columns or rows", () => {
  assert.match(previewImport("products", { headers: ["Name"], rows: [{ Name: "x" }], firstRow: 2 }).fileError, /Columns missing: SKU, Unit, Purchase price, Selling price/);
  assert.equal(previewImport("products", { headers: ["Name", "SKU", "Unit", "Purchase price", "Selling price"], rows: [{}], firstRow: 2 }).fileError, "The file has headers but no rows.");
  assert.equal(previewImport("products", { headers: [], rows: [], firstRow: 2 }).fileError, "The file is empty.");
});

test("splits records into requests the API accepts", () => {
  assert.deepEqual(importChunks("sales", Array.from({ length: 650 }, (_, i) => i)).map((c) => c.length), [300, 300, 50]);
  assert.deepEqual(importChunks("products", [1, 2]).map((c) => c.length), [2]);
});

test("writes the rows to fix with their problems, leaving out imported ones", () => {
  const headers = ["Name", "SKU", "Unit", "Purchase price", "Selling price"];
  const rows = [
    { Name: "Rice", SKU: "R1", Unit: "kg", "Purchase price": "40", "Selling price": "50" },
    { Name: "Dal", SKU: "D1", Unit: "crate", "Purchase price": "40", "Selling price": "50" },
    { Name: "Oil, refined", SKU: "O1", Unit: "l", "Purchase price": "40", "Selling price": "50" },
  ];
  const preview = previewImport("products", { headers, rows, firstRow: 2 });
  const results = [
    { rows: [2], status: "created" },
    { rows: [4], status: "error", message: "Barcode taken." },
  ];
  assert.deepEqual(tally(results), { ok: 0, created: 1, exists: 0, error: 1 });
  assert.deepEqual([...problemsByRow(preview.errors, results).keys()], [3, 4]);
  assert.equal(
    failedRowsCsv(preview, results),
    'Name,SKU,Unit,Purchase price,Selling price,Problem\r\nDal,D1,crate,40,50,"Unit: Unknown unit ""crate""."\r\n"Oil, refined",O1,l,40,50,Barcode taken.\r\n',
  );
});

test("imports only the records the check accepted", () => {
  const records = [{ row: 2, sku: "A" }, { rows: [3, 4], billRef: "B" }, { row: 5, sku: "C" }];
  const check = [{ rows: [2], status: "ok" }, { rows: [3, 4], status: "ok" }, { rows: [5], status: "exists" }];
  assert.deepEqual(checkedRecords(records, check), records.slice(0, 2));
});

test("reads the downloaded template back: optional marks understood, rules row skipped", async () => {
  for (const type of ["products", "sales", "purchases"]) {
    const sheet = await readSheet(`${type}-template.csv`, encode(importTemplateCsv(type)), XLSX);
    const preview = previewImport(type, sheet);
    assert.equal(preview.fileError, undefined, type);
    assert.deepEqual(preview.errors, [], type);
    assert.equal(preview.rowCount, 1, type);
    assert.equal(preview.records.length, 1, type);
    assert.deepEqual("rows" in preview.records[0] ? preview.records[0].rows : [preview.records[0].row], [3], type);
  }
});
