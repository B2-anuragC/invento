// What a bill reader returns, and the instructions every provider is given,
// so Claude and Gemini read bills the same way.
import { BILL_FINDER_INSTRUCTIONS, BILL_READER_INSTRUCTIONS, SCAN_UNITS, type BillFinding as SharedBillFinding, type BillReading as SharedBillReading } from '@invento/shared';
import { z } from 'zod/v4';

export { billRequestText, finderRequestText, SCAN_UNITS, type CatalogueEntry } from '@invento/shared';

export const BillReadingSchema = z.object({
  isSaleBill: z.boolean(),
  lines: z.array(
    z.object({
      text: z.string(),
      name: z.string(),
      quantity: z.number().nullable(),
      unit: z.enum(SCAN_UNITS).nullable(),
      rate: z.number().nullable(),
      amount: z.number().nullable(),
      pieces: z.number().int().nullable(),
      feet: z.number().nullable(),
      box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
      readConfidence: z.number(),
      catalogIndex: z.number().int().nullable(),
      catalogConfidence: z.number().nullable(),
    }),
  ),
  written: z.object({ date: z.string().nullable(), customerName: z.string().nullable(), total: z.number().nullable() }),
});
// The Claude answer schema must describe the same shape as the shared BillReading.
export type BillReading = SharedBillReading;
const _sameShape: SharedBillReading = {} as z.infer<typeof BillReadingSchema>;
void _sameShape;

/** The separate bills on a page, found before any of them is read. */
export const BillFindingSchema = z.object({
  bills: z.array(
    z.object({
      box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
      customerName: z.string().nullable(),
      date: z.string().nullable(),
      total: z.number().nullable(),
      items: z.number().int().nullable(),
    }),
  ),
});
export type BillFinding = SharedBillFinding;
const _sameFinding: SharedBillFinding = {} as z.infer<typeof BillFindingSchema>;
void _sameFinding;
export const FINDER_SYSTEM = BILL_FINDER_INSTRUCTIONS;

export type BillImage = { data: Buffer; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'; width: number; height: number };

// Kept identical across requests so the prompt prefix can be cached.
export const SYSTEM = BILL_READER_INSTRUCTIONS;
