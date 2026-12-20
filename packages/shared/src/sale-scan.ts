// A handwritten sale bill read by AI. The scan is a proposal only: the person
// checks each line, matches or creates products, and then records the sale in
// the normal sale screen. Nothing here writes a sale or moves stock.

/** A box on the bill photo, as fractions (0–1) of the image's width and height, from the top left. */
export type ScanBox = { x: number; y: number; width: number; height: number };

export type ScanMatchSource = 'exact' | 'name' | 'alias' | 'fuzzy' | 'ai';

export type SaleScanLine = {
  id: string;
  /** The line as written, e.g. "chawal 20kg @45 900". */
  text: string;
  /** The item name as read, cleaned up. */
  name: string;
  quantity: string | null;
  unit: string | null;
  rate: string | null;
  amount: string | null;
  box: ScanBox | null;
  /** How sure the reader is of the text (0–1). */
  readConfidence: number;
  /** How sure the whole line is right: reading and product match together (0–1). */
  confidence: number;
  match: { productId: string; optionId?: string; source: ScanMatchSource } | null;
  /** Closest products, best first. */
  candidates: Array<{ productId: string; score: number }>;
};

export type SaleBillScan = {
  image: { url: string; width: number; height: number };
  lines: SaleScanLine[];
  /** What the bill itself says, for the person to compare. */
  written: { date: string | null; customerName: string | null; total: string | null };
  warnings: string[];
};

/** Starting thresholds from docs/AI.md; to be tuned with real bills. */
export const SCAN_CONFIDENCE = { confident: 0.95, check: 0.7 } as const;

export type ScanConfidenceBand = 'confident' | 'check' | 'pick';

export function confidenceBand(confidence: number): ScanConfidenceBand {
  if (confidence > SCAN_CONFIDENCE.confident) return 'confident';
  if (confidence >= SCAN_CONFIDENCE.check) return 'check';
  return 'pick';
}

const paise = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) : null;
};

/** The line's amount in paise: quantity × rate, or the written amount when either is missing. */
export function scanLineTotal(line: Pick<SaleScanLine, 'quantity' | 'rate' | 'amount'>): number | null {
  const quantity = Number(line.quantity);
  const rate = paise(line.rate);
  if (line.quantity !== null && line.quantity !== '' && Number.isFinite(quantity) && rate !== null) return Math.round(quantity * rate);
  return paise(line.amount);
}

/** A warning when the lines don't add up to the total written on the bill (more than ₹1 apart), else ''. */
export function linesTotalMismatch(lines: Array<Pick<SaleScanLine, 'quantity' | 'rate' | 'amount'>>, writtenTotal: string | null): string {
  const written = paise(writtenTotal);
  if (written === null || lines.length === 0) return '';
  const totals = lines.map(scanLineTotal);
  if (totals.some((total) => total === null)) return '';
  const sum = totals.reduce<number>((all, total) => all + (total ?? 0), 0);
  if (Math.abs(sum - written) <= 100) return '';
  const rupees = (value: number) => `₹${(value / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `The lines add up to ${rupees(sum)}, but the bill says ${rupees(written)}. Check for a missed or misread line.`;
}
