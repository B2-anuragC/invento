import type { ImportRecord, ImportRecordResult } from "@invento/shared";
import { recordRows } from "./import-model.ts";

/**
 * After an import stopped part way (a request failed), the records the server
 * has not answered for yet, in file order. Records it answered for (added,
 * already there, or refused) are not sent again; the server also skips
 * anything already saved, so sending one twice never adds it twice.
 */
export function remainingRecords(records: ImportRecord[], results: ImportRecordResult[]): ImportRecord[] {
  const answered = new Set(results.map((r) => r.rows[0]));
  return records.filter((record) => !answered.has(recordRows(record)[0]));
}
