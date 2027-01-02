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
  /** Full pieces and cut feet written for an aluminium section; missing from an older server. */
  pieces?: number | null;
  feet?: string | null;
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

/** One of several bills found on a photographed page, before any of them is read. */
export type FoundBill = {
  id: string;
  box: ScanBox;
  customerName: string | null;
  date: string | null;
  total: string | null;
  /** How many item lines the bill seems to have. */
  items: number | null;
};

/** The bills found on a photo. One (or none) means the whole photo is read as a single bill. */
export type BillsOnPhoto = { image: SaleBillScan['image']; bills: FoundBill[] };

/** The smallest part of a photo that can be read as a bill, as a fraction of each side. */
export const REGION_MIN = 0.05;

/** A part of the photo chosen to be read, or null when the value is not a usable box. */
export function validRegion(value: unknown): ScanBox | null {
  const box = value as Partial<ScanBox> | null;
  if (!box || typeof box !== 'object') return null;
  const numbers = [box.x, box.y, box.width, box.height];
  if (!numbers.every((part) => typeof part === 'number' && Number.isFinite(part))) return null;
  const x = Math.min(Math.max(box.x!, 0), 1);
  const y = Math.min(Math.max(box.y!, 0), 1);
  const width = Math.min(box.width!, 1 - x);
  const height = Math.min(box.height!, 1 - y);
  return width >= REGION_MIN && height >= REGION_MIN ? { x, y, width, height } : null;
}

/** A found bill's box with a little room around it, so a tight box does not cut a line off. */
export function paddedRegion(box: ScanBox, margin = 0.025): ScanBox {
  const x = Math.max(0, box.x - margin);
  const y = Math.max(0, box.y - margin);
  return { x, y, width: Math.min(1, box.x + box.width + margin) - x, height: Math.min(1, box.y + box.height + margin) - y };
}

/** The region in whole pixels of the photo, never empty and never outside it. */
export function regionPixels(region: ScanBox, image: { width: number; height: number }): { left: number; top: number; width: number; height: number } {
  const left = Math.min(Math.max(Math.round(region.x * image.width), 0), image.width - 1);
  const top = Math.min(Math.max(Math.round(region.y * image.height), 0), image.height - 1);
  return { left, top, width: Math.max(1, Math.min(Math.round(region.width * image.width), image.width - left)), height: Math.max(1, Math.min(Math.round(region.height * image.height), image.height - top)) };
}

/** A box given as fractions of a region, as fractions of the whole photo. */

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
