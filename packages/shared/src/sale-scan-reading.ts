// What an AI reader returns for a handwritten sale bill, the instructions it is
// given, and how its answer becomes a SaleBillScan. Shared so the server (Claude
// or Gemini) and the phone (Gemini with the person's own key) read bills the
// same way.
import { linesTotalMismatch, REGION_MIN, type FoundBill, type SaleBillScan, type ScanBox } from './sale-scan.js';
import { matchLine, type MatchAlias, type MatchProduct } from './sale-scan-match.js';

export const SCAN_UNITS = ['PIECE', 'KG', 'GRAM', 'LITRE', 'MILLILITRE', 'METRE', 'SQUARE_FOOT', 'FOOT', 'PACK', 'BOX', 'DOZEN', 'OTHER'] as const;
export type ScanUnit = (typeof SCAN_UNITS)[number];

/** One read line, with its box in pixels of the image the reader saw. */
export type BillReadingLine = {
  text: string;
  name: string;
  quantity: number | null;
  unit: ScanUnit | null;
  rate: number | null;
  amount: number | null;
  /** Full pieces and cut feet of an aluminium section; null for every other item. */
  pieces?: number | null;
  feet?: number | null;
  box: { x: number; y: number; width: number; height: number };
  readConfidence: number;
  catalogIndex: number | null;
  catalogConfidence: number | null;
};
export type BillReading = {
  isSaleBill: boolean;
  lines: BillReadingLine[];
  written: { date: string | null; customerName: string | null; total: number | null };
};

/** A product offered to the reader; `aliases` are the shop's other names for it. */
export type CatalogueEntry = { name: string; unit: string; price: string; aliases?: string[] };

/** Products sent to the reader so it can map local names; the rest are still matched by spelling. */
export const CATALOGUE_LIMIT = 500;

export const NOT_A_SALE_BILL_MESSAGE = 'This photo does not look like a sale bill. Photograph the bill so its items are readable.';

// Kept identical across requests so the prompt prefix can be cached.
export const BILL_READER_INSTRUCTIONS = `You read photos of handwritten sale bills (kacchi parchi / counter-book bills) from small Indian shops and extract each sold item.

Bills may be in English, Hindi (Devanagari) or Hinglish, with local names, abbreviations and spelling mistakes (e.g. "chawal" = rice, "chini" = sugar, "tel" = oil, "rce" = rice). Numbers may use Indian digit grouping, "/-" after amounts, "@" before the rate, "x" between quantity and rate.

For every item line on the bill, in order from top to bottom:
- text: the line exactly as written.
- name: the item name, cleaned up, in the script it was written in.
- quantity, unit, rate (price per unit in rupees), amount (line total in rupees) as written; null when absent or unreadable. Do not invent values: if only two of quantity, rate and amount are written, you may compute the third only when the arithmetic is unambiguous.
- unit: one of the given codes. kg/kilo → KG, g/gm → GRAM, l/ltr → LITRE, ml → MILLILITRE, pc/pcs/nos/piece → PIECE, dz/darjan → DOZEN, pkt/packet → PACK, m/mtr → METRE, ft → FOOT, sq ft → SQUARE_FOOT, box/peti → BOX. Null when no unit is written.
- pieces, feet: only for an aluminium section (see below); null for every other item.
- box: the tight bounding box of the whole line in absolute pixels of the image you see, origin at the top left: x, y of the top-left corner, then width and height.
- readConfidence: 0 to 1, how sure you are that you read this line's name and numbers correctly. Be honest: smudged or ambiguous handwriting should score below 0.7.
- catalogIndex: the index of the shop product this item most likely is, from the catalogue in the request, considering translations, local names, abbreviations and the names the shop also writes for each product; null when nothing fits. catalogConfidence: 0 to 1 for that pick, null when catalogIndex is null.

Aluminium profiles (sections such as "3 track top", "2 track bottom", "interlock", "handle") are weighed together: a bill writes one weight and rate for a colour or finish (e.g. "Silver 82.5 kg @285") and lists the sections sold under it. When the catalogue has such products:
- Return the weight as its own line, with quantity in KG, its rate and amount, and the catalogue product of that finish sold by KG. Do this even when only the finish name is written beside the weight. pieces and feet are null.
- Return each section as its own line, with pieces = the number of full pieces (pcs/nos) and feet = the length of the cut piece in feet (ft). "8 pcs + 5 ft" is pieces 8, feet 5; "6 ft" is pieces null, feet 6; "12" or "12 pc" beside a section name is pieces 12, feet null. Its quantity, unit, rate and amount are null, unless that section has a weight of its own written in kg: then quantity is that weight and unit is KG. Never give a number of pieces as a weight.
- A section belongs to the finish it is written under: choose the catalogue section of that finish.

Skip headings, the shop name, column titles, subtotal, discount, tax and grand-total lines; they are not items.
written: the bill date as YYYY-MM-DD if written (else null), the customer name if written (else null), and the grand total written on the bill in rupees (else null).
isSaleBill: false if the photo is not a bill or list of sold items; then return no lines.`;

/** The request text that goes with the photo: image size, unit codes and the numbered catalogue. */
/**
 * Tells the reader which bill on a page of several to read, when the photo
 * itself cannot be blanked around it (on the phone). The rectangle is given the
 * way Gemini gives boxes.
 */
export function chosenBillNote(region: ScanBox): string {
  const k = (value: number) => Math.round(Math.min(Math.max(value, 0), 1) * 1000);
  return `\n\nThis photo holds more than one bill. Read ONLY the bill inside this rectangle, given as [ymin, xmin, ymax, xmax] on the 0 to 1000 scale: [${k(region.y)}, ${k(region.x)}, ${k(region.y + region.height)}, ${k(region.x + region.width)}]. Ignore every line, name, date and total outside it, as if the rest of the photo were blank.`;
}

export function billRequestText(image: { width: number; height: number }, catalogue: CatalogueEntry[]): string {
  const list = catalogue.length
    ? catalogue.map((entry, index) => `${index} · ${entry.name} · ${entry.unit} · ₹${entry.price}${entry.aliases?.length ? ` · also written: ${entry.aliases.join(', ')}` : ''}`).join('\n')
    : '(the shop has no products yet)';
  return `Image size: ${image.width} × ${image.height} pixels.\nUnit codes: ${SCAN_UNITS.join(', ')}.\n\nShop catalogue (index · name · unit · selling price · names this shop also writes for it):\n${list}\n\nRead this sale bill.`;
}

// ---- Claude ----------------------------------------------------------------
// Claude's image limits for Opus 4.7 and later (docs: vision coordinates).
const MAX_EDGE = 2576;
const MAX_TOKENS = 4784;

/**
 * The size Claude resizes an image to before reading it. Its pixel boxes are in
 * this size, so it is the `seen` size when they are turned into fractions.
 */
export function resizedSize(width: number, height: number): { width: number; height: number } {
  const fits = (w: number, h: number) => Math.ceil(w / 28) * 28 <= MAX_EDGE && Math.ceil(h / 28) * 28 <= MAX_EDGE && Math.ceil(w / 28) * Math.ceil(h / 28) <= MAX_TOKENS;
  if (fits(width, height)) return { width, height };
  if (height > width) { const swapped = resizedSize(height, width); return { width: swapped.height, height: swapped.width }; }
  const aspect = width / height;
  let lo = 1; let hi = width;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, Math.max(roundHalfEven(mid / aspect), 1))) lo = mid; else hi = mid;
  }
  return { width: lo, height: Math.max(roundHalfEven(lo / aspect), 1) };
}
function roundHalfEven(value: number) {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}


// ---- Gemini ----------------------------------------------------------------
// Gemini is trained to give boxes as [ymin, xmin, ymax, xmax] on a 0–1000 scale
// and is more accurate that way than in pixels, so it is asked for that and the
// boxes are converted to pixels afterwards.

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export const GEMINI_READER_INSTRUCTIONS = BILL_READER_INSTRUCTIONS.replace(
  /- box: [^\n]*\n/,
  '- box_2d: the tight bounding box of the whole line as [ymin, xmin, ymax, xmax], each scaled 0 to 1000 relative to the image height (y) and width (x).\n',
);

export type GeminiReadingLine = Omit<BillReadingLine, 'box'> & { box_2d: number[] };
export type GeminiReading = Omit<BillReading, 'lines'> & { lines: GeminiReadingLine[] };

const nullable = (type: string) => ({ anyOf: [{ type }, { type: 'null' }] });

/** The JSON Schema Gemini is asked to answer in (responseJsonSchema). */
export const GEMINI_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    isSaleBill: { type: 'boolean' },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          name: { type: 'string' },
          quantity: nullable('number'),
          unit: { anyOf: [{ type: 'string', enum: [...SCAN_UNITS] }, { type: 'null' }] },
          rate: nullable('number'),
          amount: nullable('number'),
          pieces: nullable('integer'),
          feet: nullable('number'),
          box_2d: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
          readConfidence: { type: 'number' },
          catalogIndex: nullable('integer'),
          catalogConfidence: nullable('number'),
        },
        required: ['text', 'name', 'quantity', 'unit', 'rate', 'amount', 'pieces', 'feet', 'box_2d', 'readConfidence', 'catalogIndex', 'catalogConfidence'],
      },
    },
    written: {
      type: 'object',
      properties: { date: nullable('string'), customerName: nullable('string'), total: nullable('number') },
      required: ['date', 'customerName', 'total'],
    },
  },
  required: ['isSaleBill', 'lines', 'written'],
} as const;

const isNumberOrNull = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value));
const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';

/** Checks Gemini's parsed JSON answer; throws when it is not the agreed shape. */
export function parseGeminiReading(value: unknown): GeminiReading {
  const fail = (where: string): never => { throw new Error(`Unexpected bill reading: ${where}`); };
  if (!value || typeof value !== 'object') fail('not an object');
  const root = value as Record<string, unknown>;
  if (typeof root.isSaleBill !== 'boolean') fail('isSaleBill');
  if (!Array.isArray(root.lines)) fail('lines');
  const written = root.written as Record<string, unknown> | undefined;
  if (!written || typeof written !== 'object' || !isStringOrNull(written.date) || !isStringOrNull(written.customerName) || !isNumberOrNull(written.total)) fail('written');
  const lines = (root.lines as unknown[]).map((raw, index) => {
    const line = raw as Record<string, unknown>;
    if (!line || typeof line !== 'object') fail(`line ${index + 1}`);
    const box = line.box_2d;
    if (typeof line.text !== 'string' || typeof line.name !== 'string') fail(`line ${index + 1} text`);
    if (!isNumberOrNull(line.quantity) || !isNumberOrNull(line.rate) || !isNumberOrNull(line.amount)) fail(`line ${index + 1} numbers`);
    if (!isNumberOrNull(line.pieces ?? null) || !isNumberOrNull(line.feet ?? null)) fail(`line ${index + 1} pieces`);
    if (line.unit !== null && !(SCAN_UNITS as readonly unknown[]).includes(line.unit)) fail(`line ${index + 1} unit`);
    if (!Array.isArray(box) || box.length !== 4 || !box.every((part) => typeof part === 'number' && Number.isFinite(part))) fail(`line ${index + 1} box`);
    if (typeof line.readConfidence !== 'number' || !isNumberOrNull(line.catalogConfidence)) fail(`line ${index + 1} confidence`);
    if (line.catalogIndex !== null && !Number.isInteger(line.catalogIndex)) fail(`line ${index + 1} catalogIndex`);
    return line as unknown as GeminiReadingLine;
  });
  return { isSaleBill: root.isSaleBill as boolean, lines, written: written as GeminiReading['written'] };
}

/** Converts Gemini's 0–1000 [ymin, xmin, ymax, xmax] boxes to pixel boxes of the image it saw. */
export function geminiToBillReading(reading: GeminiReading, image: { width: number; height: number }): BillReading {
  const clamp = (value: number) => Math.min(1000, Math.max(0, value));
  return {
    isSaleBill: reading.isSaleBill,
    written: reading.written,
    lines: reading.lines.map(({ box_2d, ...line }) => {
      const [y0, x0, y1, x1] = box_2d.map(clamp);
      return {
        ...line,
        box: {
          x: (Math.min(x0, x1) / 1000) * image.width,
          y: (Math.min(y0, y1) / 1000) * image.height,
          width: (Math.abs(x1 - x0) / 1000) * image.width,
          height: (Math.abs(y1 - y0) / 1000) * image.height,
        },
      };
    }),
  };
}

// ---- From reading to proposal -----------------------------------------------

/** A pixel box on the image the reader saw, as clamped fractions of that image. */
export function normaliseBox(box: { x: number; y: number; width: number; height: number }, seen: { width: number; height: number }): ScanBox | null {
  const values = [box.x, box.y, box.width, box.height];
  if (values.some((value) => !Number.isFinite(value))) return null;
  const x1 = Math.min(Math.max(box.x, 0), seen.width);
  const y1 = Math.min(Math.max(box.y, 0), seen.height);
  const x2 = Math.min(Math.max(box.x + box.width, 0), seen.width);
  const y2 = Math.min(Math.max(box.y + box.height, 0), seen.height);
  if (x2 - x1 < 1 || y2 - y1 < 1) return null;
  const r = (value: number) => Math.round(value * 10000) / 10000;
  return { x: r(x1 / seen.width), y: r(y1 / seen.height), width: r((x2 - x1) / seen.width), height: r((y2 - y1) / seen.height) };
}

/** A non-negative decimal string with at most `places` decimals, or null. */
function decimal(value: number | null, places: number): string | null {
  if (value === null || !Number.isFinite(value) || value < 0) return null;
  return Number(value.toFixed(places)).toString();
}

// ---- Finding the bills on a page ------------------------------------------------
// A counter-book page often holds several customers' bills. Before anything is
// read, the bills are found and outlined so the person chooses the one to scan.

/** One found bill, with its box in pixels of the image the finder saw. */
export type BillFindingBill = { box: { x: number; y: number; width: number; height: number }; customerName: string | null; date: string | null; total: number | null; items: number | null };
export type BillFinding = { bills: BillFindingBill[] };

/** More boxes than this on one photo is a misreading, not a page of bills. */
export const FOUND_BILLS_LIMIT = 12;

export const BILL_FINDER_INSTRUCTIONS = `You look at a photo of a page from a small Indian shop's counter book or bill pad and find every separate handwritten sale bill on it.

A page often holds several bills, one below or beside another, each for a different customer or date. A bill is one customer's list of sold items with its own total. Bills are usually separated by a drawn line, a gap, a new customer name or a new date. Bills may be in English, Hindi (Devanagari) or Hinglish.

For every bill, in order from top to bottom, then left to right:
- box: the bounding box of the whole bill (its customer name or date heading, all of its item lines and its total) in absolute pixels of the image you see, origin at the top left: x, y of the top-left corner, then width and height. Boxes of different bills must not overlap.
- customerName: the customer name written on that bill, else null.
- date: that bill's date as YYYY-MM-DD if written, else null.
- total: the grand total written on that bill in rupees, else null.
- items: how many item lines the bill has.

Do not read the items themselves. If the photo shows one bill, return that one bill. If it shows no bill or list of sold items, return no bills.`;

export const GEMINI_FINDER_INSTRUCTIONS = BILL_FINDER_INSTRUCTIONS.replace(
  /- box: [^\n]*\n/,
  '- box_2d: the bounding box of the whole bill (its customer name or date heading, all of its item lines and its total) as [ymin, xmin, ymax, xmax], each scaled 0 to 1000 relative to the image height (y) and width (x). Boxes of different bills must not overlap.\n',
);

export function finderRequestText(image: { width: number; height: number }): string {
  return `Image size: ${image.width} × ${image.height} pixels.\n\nFind the separate sale bills on this page.`;
}

export type GeminiFinding = { bills: Array<Omit<BillFindingBill, 'box'> & { box_2d: number[] }> };

export const GEMINI_FINDER_SCHEMA = {
  type: 'object',
  properties: {
    bills: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          box_2d: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
          customerName: nullable('string'),
          date: nullable('string'),
          total: nullable('number'),
          items: nullable('integer'),
        },
        required: ['box_2d', 'customerName', 'date', 'total', 'items'],
      },
    },
  },
  required: ['bills'],
} as const;

/** Checks Gemini's parsed JSON answer to the finder; throws when it is not the agreed shape. */
export function parseGeminiFinding(value: unknown): GeminiFinding {
  const fail = (where: string): never => { throw new Error(`Unexpected bill finding: ${where}`); };
  const root = value as { bills?: unknown } | null;
  if (!root || typeof root !== 'object' || !Array.isArray(root.bills)) fail('bills');
  (root!.bills as unknown[]).forEach((raw, index) => {
    const bill = raw as Record<string, unknown>;
    if (!bill || typeof bill !== 'object') fail(`bill ${index + 1}`);
    const box = bill.box_2d;
    if (!Array.isArray(box) || box.length !== 4 || !box.every((part) => typeof part === 'number' && Number.isFinite(part))) fail(`bill ${index + 1} box`);
    if (!isStringOrNull(bill.customerName) || !isStringOrNull(bill.date) || !isNumberOrNull(bill.total) || !isNumberOrNull(bill.items)) fail(`bill ${index + 1} details`);
  });
  return root as GeminiFinding;
}

const pixelBox = (box_2d: number[], image: { width: number; height: number }) => {
  const [y0, x0, y1, x1] = box_2d.map((value) => Math.min(1000, Math.max(0, value)));
  return { x: (Math.min(x0, x1) / 1000) * image.width, y: (Math.min(y0, y1) / 1000) * image.height, width: (Math.abs(x1 - x0) / 1000) * image.width, height: (Math.abs(y1 - y0) / 1000) * image.height };
};

/** Converts Gemini's 0–1000 boxes to pixel boxes of the image it saw. */
export function geminiToBillFinding(finding: GeminiFinding, image: { width: number; height: number }): BillFinding {
  return { bills: finding.bills.map(({ box_2d, ...bill }) => ({ ...bill, box: pixelBox(box_2d, image) })) };
}

/**
 * The bills to offer the person, top to bottom: boxes too small to be a bill
 * are dropped. Fewer than two means there is nothing to choose.
 */
export function buildFoundBills(input: { finding: BillFinding; seen: { width: number; height: number }; newId: () => string }): FoundBill[] {
  const bills: FoundBill[] = [];
  for (const bill of input.finding.bills) {
    const box = normaliseBox(bill.box, input.seen);
    if (!box || box.width < REGION_MIN || box.height < REGION_MIN) continue;
    bills.push({
      id: input.newId(),
      box,
      customerName: bill.customerName?.trim().slice(0, 160) || null,
      date: bill.date && /^\d{4}-\d{2}-\d{2}$/.test(bill.date) ? bill.date : null,
      total: decimal(bill.total, 2),
      items: bill.items !== null && Number.isInteger(bill.items) && bill.items > 0 ? bill.items : null,
    });
  }
  return bills.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x).slice(0, FOUND_BILLS_LIMIT);
}

/**
 * Turns a reading into the lines the person reviews, matched to the shop's
 * products. Throws NOT_A_SALE_BILL_MESSAGE when the photo is not a sale bill.
 * `products` is every active product; `catalogue` the ones sent to the reader.
 */
export function buildScanProposal(input: {
  reading: BillReading;
  products: MatchProduct[];
  catalogue: MatchProduct[];
  image: SaleBillScan['image'];
  seen: { width: number; height: number };
  newId: () => string;
  /** The shop's aliases, matched after exact names and before spelling guesses. */
  aliases?: readonly MatchAlias[];
}): SaleBillScan {
  const { reading, products, catalogue, image, seen, newId, aliases = [] } = input;
  if (!reading.isSaleBill) throw new Error(NOT_A_SALE_BILL_MESSAGE);
  const lines = reading.lines
    .filter((line) => line.name.trim() || line.text.trim())
    .map((line) => {
      const quantity = decimal(line.quantity, 3);
      const rate = decimal(line.rate, 2);
      const amount = decimal(line.amount, 2);
      const read = Math.min(1, Math.max(0, line.readConfidence));
      const matched = matchLine({ name: line.name || line.text, unit: line.unit, readConfidence: read, catalogIndex: line.catalogIndex, catalogConfidence: line.catalogConfidence }, products, catalogue, aliases);
      // A line missing its quantity or price can't be sure, however well it matched.
      const pieces = line.pieces != null && Number.isInteger(line.pieces) && line.pieces > 0 ? line.pieces : null;
      const feet = line.feet != null && line.feet > 0 ? decimal(line.feet, 2) : null;
      // An aluminium section has no weight or price of its own.
      const complete = pieces !== null || feet !== null || (quantity !== null && (rate !== null || amount !== null));
      return {
        id: newId(),
        text: line.text.trim().slice(0, 300),
        name: line.name.trim().slice(0, 160),
        quantity,
        unit: line.unit,
        rate,
        amount,
        pieces,
        feet,
        box: normaliseBox(line.box, seen),
        readConfidence: Math.round(read * 1000) / 1000,
        confidence: complete ? matched.confidence : Math.min(matched.confidence, 0.69),
        match: matched.match,
        candidates: matched.candidates,
      };
    });
  const total = decimal(reading.written.total, 2);
  const date = reading.written.date && /^\d{4}-\d{2}-\d{2}$/.test(reading.written.date) ? reading.written.date : null;
  const warnings: string[] = [];
  if (!lines.length) warnings.push('No items were found on this bill. Try a clearer, closer photo.');
  const mismatch = linesTotalMismatch(lines, total);
  if (mismatch) warnings.push(mismatch);
  if (products.length > CATALOGUE_LIMIT) warnings.push(`Only the first ${CATALOGUE_LIMIT} products were offered to the reader; check matches for the rest.`);
  return { image, lines, written: { date, customerName: reading.written.customerName?.trim().slice(0, 160) || null, total }, warnings };
}
