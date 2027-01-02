import { useRef, useState } from "react";
import { type ImportRecord, type ImportRecordResult, type ImportResponse, type ImportType } from "@invento/shared";
import { api } from "./api";
import {
  IMPORT_MAX_FILE_BYTES,
  checkedRecords,
  failedRowsCsv,
  importChunks,
  importColumns,
  importNouns,
  importPath,
  previewImport,
  problemsByRow,
  readSheet,
  tally,
  type ImportPreview,
  templateWorkbook,
} from "./import-model";
import { remainingRecords } from "./import-retry";

/** Rows with problems shown on screen; the rest are in the downloadable file. */
const SHOWN_PROBLEMS = 100;

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function download(name: string, content: string | ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([content], { type: typeof content === "string" ? "text/csv;charset=utf-8" : XLSX_TYPE }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const plural = (count: number, noun: { one: string; many: string }) => `${count} ${count === 1 ? noun.one : noun.many}`;

/**
 * Bulk import from a CSV or Excel file: read and check the file here, check it
 * against the shop (nothing saved), then import what the check accepted. Each
 * record is saved on its own, so one bad bill never blocks the rest.
 */
export function ImportPanel({ shopId, type, done }: { shopId: string; type: ImportType; done: (message: string) => void }) {
  const noun = importNouns[type];
  const input = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [check, setCheck] = useState<ImportRecordResult[] | null>(null);
  const [result, setResult] = useState<ImportRecordResult[] | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  // The import stopped part way: some records were saved, the rest not sent yet.
  const [interrupted, setInterrupted] = useState(false);
  const busy = progress !== "";

  const reset = () => {
    setPreview(null);
    setCheck(null);
    setResult(null);
    setError("");
    setInterrupted(false);
  };
  const startAgain = () => {
    reset();
    setFileName("");
    if (input.current) input.current.value = "";
  };

  async function choose(file: File | undefined) {
    // Cleared at once (the File is already in hand), so choosing the same file
    // again, e.g. after fixing it, still reads it.
    if (input.current) input.current.value = "";
    reset();
    setFileName(file?.name ?? "");
    if (!file) return;
    if (!/\.(csv|txt|xlsx|xls|ods)$/i.test(file.name)) return setError("Choose a .csv or .xlsx file.");
    if (file.size > IMPORT_MAX_FILE_BYTES) return setError("The file is bigger than 5 MB. Split it into smaller files.");
    setProgress("Reading the file…");
    try {
      setPreview(previewImport(type, await readSheet(file.name, await file.arrayBuffer())));
    } catch {
      setError("This file could not be read. Save it as .csv or .xlsx and try again.");
    } finally {
      setProgress("");
    }
  }

  /** Sends the records in chunks the API accepts; results arrive as each chunk is done. */
  async function send(dryRun: boolean, records: ImportRecord[], previous: ImportRecordResult[] = []) {
    setError("");
    setInterrupted(false);
    // Carrying on after an interruption: earlier answers are kept and counted.
    const all: ImportRecordResult[] = [...previous];
    const total = previous.length + records.length;
    const save = dryRun ? setCheck : setResult;
    try {
      for (const part of importChunks(type, records)) {
        setProgress(`${dryRun ? "Checking" : "Importing"}… ${all.length} of ${total}`);
        const response = await api<ImportResponse>(importPath(type), {
          method: "POST",
          headers: { "X-Business-Id": shopId },
          body: JSON.stringify({ dryRun, records: part }),
        });
        all.push(...response.results);
        save([...all]);
      }
      if (!dryRun) {
        const c = tally(all);
        done(`Import finished: ${plural(c.created, noun)} added${c.exists ? `, ${c.exists} already there` : ""}${c.error ? `, ${c.error} not imported` : ""}.`);
      }
    } catch (e) {
      // Records saved before a request failed stay saved; importing again skips them.
      const partial = !dryRun && all.length > 0;
      setError(`${(e as Error).message}${partial ? ` What was imported so far is saved. Choose "Import the remaining ${noun.many}" to carry on.` : ""}`);
      if (partial) setInterrupted(true);
      if (dryRun) setCheck(null);
    } finally {
      setProgress("");
    }
  }

  const ready = preview && check ? checkedRecords(preview.records, check) : [];
  const shown = result ?? check;
  const counts = shown ? tally(shown) : null;
  const problems = preview ? [...problemsByRow(preview.errors, [...(check ?? []), ...(result ?? [])]).entries()].sort((a, b) => a[0] - b[0]) : [];
  const existing = (shown ?? []).filter((r) => r.status === "exists");
  const remaining = interrupted && result ? remainingRecords(ready, result) : [];

  return (
    <details
      className="panel"
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open || busy) return;
        reset();
        setFileName("");
        if (input.current) input.current.value = "";
      }}
    >
      <summary>Import {noun.many} from a spreadsheet</summary>
      <div className="disclosure-body import-panel">
        <p className="muted">
          {type === "aluminium-sections"
            ? "One row per section and finish, with its full length and opening pieces. The finishes must already be on this page. Sections already there are skipped. Enter the kg of each finish with Count stock."
            : type === "aluminium-sales" || type === "aluminium-purchases"
            ? `One row per section: rows with the same bill ref and finish are weighed together. Enter the total kg${type === "aluminium-sales" ? " and rate" : " and purchase rate"} on the first row of each finish.${type === "aluminium-purchases" ? " When each bundle was weighed, number it in the Bundle column and enter its kg on its first row." : ""} Import new sections on the Aluminium page first. New ${type === "aluminium-sales" ? "customers" : "suppliers"} are added by name. Importing the same file again does not add bills twice. A bill that also has other products must be entered by hand.`
            : type === "products"
            ? "One row per product. SKUs already in your shop are skipped. Aluminium sections have their own file on the Aluminium page. Opening stock, when given, is recorded with the product."
            : `One row per item: rows with the same bill ref become one ${noun.one}. Products are matched by SKU and need their opening stock set up. Aluminium has its own file below. New ${type === "sales" ? "customers" : "suppliers"} are added by name. Importing the same file again does not add bills twice.`}
          {type === "sales" && " Import products and purchases first, so the stock is there to sell."}
        </p>
        <div className="actions">
          <button
            type="button"
            title="An Excel file. Hover a column heading in it to see what goes in that column."
            onClick={() =>
              void templateWorkbook(type)
                .then((file) => download(`${type}-template.xlsx`, file))
                .catch(() => setError("The template could not be made. Reload the page and try again."))
            }
          >
            Download template
          </button>
          <label>
            <span className="muted">CSV or Excel file </span>
            <input
              ref={input}
              type="file"
              accept=".csv,.xlsx,.xls,.ods,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={busy}
              onChange={(e) => void choose(e.target.files?.[0])}
            />
          </label>
        </div>
        <details>
          <summary className="muted">Columns</summary>
          <ul className="import-columns">
            {importColumns(type).map((c) => (
              <li key={c.key}>
                <strong>{c.label}</strong>
                {c.required ? " (required)" : " (optional)"}
                {c.hint ? ` · ${c.hint}` : ""}
              </li>
            ))}
          </ul>
        </details>

        {progress && (
          <p role="status" className="muted">
            {progress}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {preview?.fileError && (
          <p className="error" role="alert">
            {preview.fileError}
          </p>
        )}

        {preview && !preview.fileError && (
          <>
            <p>
              <strong>{fileName}</strong>: {preview.rowCount} {preview.rowCount === 1 ? "row" : "rows"} read, {plural(preview.records.length, noun)} found
              {preview.errors.length ? `, ${new Set(preview.errors.map((e) => e.row)).size} rows to fix` : ""}.
            </p>
            {counts && (
              <p className={result ? (counts.error ? "error" : "success") : "muted"} role="status">
                {result
                  ? `${counts.created} added${counts.exists ? `, ${counts.exists} already in your shop` : ""}${counts.error ? `, ${counts.error} not imported` : ""}.`
                  : `Checked: ${counts.ok} ready to import${counts.exists ? `, ${counts.exists} already in your shop` : ""}${counts.error ? `, ${counts.error} with problems` : ""}. Nothing is saved yet.`}
              </p>
            )}
            {problems.length > 0 && (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {problems.slice(0, SHOWN_PROBLEMS).map(([row, messages]) => (
                      <tr key={row}>
                        <td>{row}</td>
                        <td>{messages.join(" ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {problems.length > SHOWN_PROBLEMS && <p className="muted">{problems.length - SHOWN_PROBLEMS} more rows are in the rows-to-fix file.</p>}
              </div>
            )}
            {existing.length > 0 && (
              <p className="muted">
                Already in your shop: {existing.slice(0, 20).map((r) => r.label).join(", ")}
                {existing.length > 20 ? "…" : ""}
              </p>
            )}
            <div className="actions">
              {!result && (
                <button type="button" disabled={busy || !preview.records.length} onClick={() => void send(true, preview.records)}>
                  {check ? "Check again" : "Check against my shop"}
                </button>
              )}
              {!result && check && (
                <button type="button" className="primary" disabled={busy || !ready.length} onClick={() => void send(false, ready)}>
                  Import {plural(ready.length, noun)}
                </button>
              )}
              {remaining.length > 0 && result && (
                <button type="button" className="primary" disabled={busy} onClick={() => void send(false, remaining, result)}>
                  Import the remaining {plural(remaining.length, noun)}
                </button>
              )}
              {result && (
                <button type="button" disabled={busy} onClick={startAgain}>
                  {interrupted ? "Start again" : "Import another file"}
                </button>
              )}
              {problems.length > 0 && (
                <button type="button" onClick={() => download(`${type}-to-fix.csv`, failedRowsCsv(preview, [...(check ?? []), ...(result ?? [])]))}>
                  Download rows to fix
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </details>
  );
}
