// Stock adjustments: one plan for phones and admin, so both send the same
// movement to POST /inventory/adjustments and refuse the same mistakes.

export const STOCK_ADJUSTMENT_MODES = ["count", "add", "remove"] as const;
export type StockAdjustmentMode = (typeof STOCK_ADJUSTMENT_MODES)[number];

export const STOCK_ADJUSTMENT_REASONS = ["COUNT_CORRECTION", "DAMAGE", "EXPIRED", "OTHER"] as const;
export type StockAdjustmentReason = (typeof STOCK_ADJUSTMENT_REASONS)[number];

export const stockAdjustmentModeLabels: Record<StockAdjustmentMode, string> = {
  count: "Set counted quantity",
  add: "Add stock",
  remove: "Remove stock",
};

export const stockAdjustmentReasonLabels: Record<StockAdjustmentReason, string> = {
  COUNT_CORRECTION: "Count correction",
  DAMAGE: "Damage",
  EXPIRED: "Expired",
  OTHER: "Other",
};

/** Damage and expiry only ever take stock out. */
export function reasonsForMode(mode: StockAdjustmentMode): StockAdjustmentReason[] {
  return mode === "add" ? ["COUNT_CORRECTION", "OTHER"] : [...STOCK_ADJUSTMENT_REASONS];
}

export type StockAdjustmentType = "ADJUSTMENT_IN" | "ADJUSTMENT_OUT" | "DAMAGE" | "EXPIRED";

export type StockAdjustmentRequest = {
  productId: string;
  type: StockAdjustmentType;
  /** Unsigned amount in the product's stock unit, or in pieces when `unit` is "PIECE". */
  quantity: string;
  /** Set for a product kept in groups of pieces: the amounts are whole pieces, so a leftover single piece is exact. */
  unit?: "PIECE";
  note?: string;
  /** For a count: the stock the difference was worked out from (in pieces when `unit` is "PIECE"). The server refuses the change if stock moved since. */
  expectedQuantity?: string;
  /** Aluminium sections: pieces (lengths) added, or taken out when negative. The quantity may then be 0. */
  pieceDelta?: number;
  /** For a count: the pieces the difference was worked out from. */
  expectedPieceCount?: number;
};

export type StockAdjustmentInput = {
  productId: string;
  mode: StockAdjustmentMode;
  /** Counted quantity, or the amount to add or remove, as typed. */
  quantity: string;
  reason: StockAdjustmentReason;
  note?: string;
  /** Current stock in the product's stock unit, as the server shows it (a grouped product can show 23 pieces as 1.91666… dozen). */
  currentStock: string | number;
  unit: string;
  /** Pieces in one stock unit; the server then keeps the stock in pieces. */
  piecesPerUnit?: number | null;
  /** Aluminium sections only: pieces in stock now (null when never counted) … */
  currentPieces?: number | null;
  /** … and the pieces counted, added or removed, as typed. Blank leaves them as they are. */
  pieces?: string;
};

export type StockAdjustmentPlan =
  | { ok: true; request: StockAdjustmentRequest; before: number; after: number; change: number; pieces?: { before: number; after: number; change: number } }
  | { ok: false; error: string };

export const STOCK_ADJUSTMENT_NOTE_MAX = 400;

// Quantities have at most three decimals, so whole thousandths keep the sums exact.
const thousandths = (value: string | number) => Math.round(Number(value) * 1000);
const fromThousandths = (value: number) => {
  const sign = value < 0 ? "-" : "";
  const absolute = Math.abs(value);
  const whole = Math.floor(absolute / 1000);
  const fraction = String(absolute % 1000).padStart(3, "0").replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
};

/**
 * Works out the movement for an adjustment, or why it cannot be saved.
 * A count records the difference from the current stock; stock never goes below zero.
 */
export function planStockAdjustment(input: StockAdjustmentInput): StockAdjustmentPlan {
  return input.currentPieces === undefined ? planQuantityAdjustment(input) : planSectionAdjustment(input, input.currentPieces);
}

/** An aluminium section: kg and pieces change together or on their own; a count of one leaves the other blank. */
function planSectionAdjustment(input: StockAdjustmentInput, currentPieces: number | null): StockAdjustmentPlan {
  const counting = input.mode === "count";
  const typedKg = input.quantity.trim();
  const typedPieces = (input.pieces ?? "").trim();
  if (!typedPieces) return planQuantityAdjustment(input);
  if (!/^\d{1,8}$/.test(typedPieces) || Number(typedPieces) > 10_000_000) return { ok: false, error: "Enter pieces as a whole number." };
  if (typedKg && !/^\d{1,9}(?:\.\d{1,3})?$/.test(typedKg)) return { ok: false, error: "Enter the kg with up to three decimal places." };
  const piecesBefore = currentPieces ?? 0;
  const pieceChange = counting ? Number(typedPieces) - piecesBefore : input.mode === "add" ? Number(typedPieces) : -Number(typedPieces);
  const before = thousandths(input.currentStock);
  const change = !typedKg ? 0 : counting ? thousandths(typedKg) - before : input.mode === "add" ? thousandths(typedKg) : -thousandths(typedKg);
  // Counting for the first time records the count even when it is 0.
  const firstCount = counting && currentPieces === null;
  if (change === 0 && pieceChange === 0 && !firstCount) return { ok: false, error: counting ? "The count matches the current stock, so there is nothing to change." : "Enter kg or pieces greater than zero." };
  if (before + change < 0) return { ok: false, error: `Only ${fromThousandths(before)} kg in stock, so you cannot remove ${fromThousandths(-change)} kg.` };
  if (piecesBefore + pieceChange < 0) return { ok: false, error: `Only ${piecesBefore} ${piecesBefore === 1 ? "piece" : "pieces"} in stock, so you cannot remove ${-pieceChange}.` };
  const loss = input.reason === "DAMAGE" || input.reason === "EXPIRED";
  if (loss && (change > 0 || pieceChange > 0 || input.mode === "add")) return { ok: false, error: "Damage and expiry can only remove stock; choose Count correction or Other." };
  const note = (input.note ?? "").trim();
  if (input.reason === "OTHER" && !note) return { ok: false, error: "Add a note saying why the stock changed." };
  if (note.length > STOCK_ADJUSTMENT_NOTE_MAX) return { ok: false, error: `Keep the note under ${STOCK_ADJUSTMENT_NOTE_MAX} characters.` };
  const type: StockAdjustmentType = loss ? (input.reason as "DAMAGE" | "EXPIRED") : (change || pieceChange) >= 0 ? "ADJUSTMENT_IN" : "ADJUSTMENT_OUT";
  const counted = [typedKg ? `${fromThousandths(thousandths(typedKg))} kg` : "", `${Number(typedPieces)} pcs`].filter(Boolean).join(", ");
  const fullNote = [counting ? `Counted ${counted}` : input.reason === "COUNT_CORRECTION" ? "Count correction" : "", note].filter(Boolean).join(" · ");
  return {
    ok: true,
    before: before / 1000,
    after: (before + change) / 1000,
    change: change / 1000,
    pieces: { before: piecesBefore, after: piecesBefore + pieceChange, change: pieceChange },
    request: {
      productId: input.productId,
      type,
      quantity: fromThousandths(Math.abs(change)),
      pieceDelta: pieceChange,
      ...(fullNote ? { note: fullNote } : {}),
      ...(counting ? { ...(typedKg ? { expectedQuantity: fromThousandths(before) } : {}), expectedPieceCount: piecesBefore } : {}),
    },
  };
}

function planQuantityAdjustment(input: StockAdjustmentInput): StockAdjustmentPlan {
  const typed = input.quantity.trim();
  const counting = input.mode === "count";
  if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(typed)) {
    return { ok: false, error: counting ? "Enter the counted quantity, with up to three decimal places." : "Enter a quantity, with up to three decimal places." };
  }
  const amount = thousandths(typed);
  if (!counting && amount === 0) return { ok: false, error: "Enter a quantity greater than zero." };
  if (input.unit === "PIECE" && amount % 1000 !== 0) return { ok: false, error: "Enter a whole number of pieces." };
  const groupSize = input.unit === "DOZEN" ? 12 : input.piecesPerUnit;
  if (groupSize && (amount * groupSize) % 1000 !== 0) return { ok: false, error: "The quantity must be a whole number of pieces." };
  if (input.mode === "add" && (input.reason === "DAMAGE" || input.reason === "EXPIRED")) {
    return { ok: false, error: "Damage and expiry can only remove stock." };
  }
  const note = (input.note ?? "").trim();
  if (input.reason === "OTHER" && !note) return { ok: false, error: "Add a note saying why the stock changed." };
  if (note.length > STOCK_ADJUSTMENT_NOTE_MAX) return { ok: false, error: `Keep the note under ${STOCK_ADJUSTMENT_NOTE_MAX} characters.` };

  // A grouped product's stock is kept in pieces, and after a single piece is sold
  // it is no longer a whole thousandth of the unit (23 pieces = 1.91666… dozen).
  // Work such products out in whole pieces so the server can check them exactly.
  const perUnit = input.piecesPerUnit && input.piecesPerUnit > 0 ? input.piecesPerUnit : 0;
  const scale = perUnit || 1000;
  const toSteps = (thousandthsValue: number) => (perUnit ? (thousandthsValue * perUnit) / 1000 : thousandthsValue);
  const format = (steps: number) => (perUnit ? String(steps) : fromThousandths(steps));
  const describe = (steps: number) => (perUnit ? `${steps} ${steps === 1 ? "piece" : "pieces"}` : fromThousandths(steps));
  const before = perUnit ? Math.round(Number(input.currentStock) * perUnit) : thousandths(input.currentStock);
  const counted = toSteps(amount);
  const change = counting ? counted - before : input.mode === "add" ? counted : -counted;
  if (change === 0) return { ok: false, error: "The count matches the current stock, so there is nothing to change." };
  if (before + change < 0) return { ok: false, error: `Only ${describe(before)} in stock, so you cannot remove ${describe(-change)}.` };
  if (change > 0 && (input.reason === "DAMAGE" || input.reason === "EXPIRED")) {
    return { ok: false, error: "The count is higher than the stock. Damage and expiry can only remove stock; choose Count correction or Other." };
  }

  const type: StockAdjustmentType = change > 0 ? "ADJUSTMENT_IN" : input.reason === "DAMAGE" ? "DAMAGE" : input.reason === "EXPIRED" ? "EXPIRED" : "ADJUSTMENT_OUT";
  // Damage and expiry are named by the movement type; the note keeps the rest of the story.
  const prefix = counting ? `Counted ${typed.replace(/^0+(?=\d)/, "")}` : input.reason === "COUNT_CORRECTION" ? "Count correction" : "";
  const fullNote = [prefix, note].filter(Boolean).join(" · ");
  return {
    ok: true,
    before: before / scale,
    after: (before + change) / scale,
    change: change / scale,
    request: {
      productId: input.productId,
      type,
      quantity: format(Math.abs(change)),
      ...(perUnit ? { unit: "PIECE" as const } : {}),
      ...(fullNote ? { note: fullNote } : {}),
      ...(counting ? { expectedQuantity: format(before) } : {}),
    },
  };
}

const movementLabels: Record<string, string> = {
  OPENING_STOCK: "Opening stock",
  PURCHASE: "Purchase",
  SALE: "Sale",
  RETURN_IN: "Returned to stock",
  RETURN_OUT: "Returned to supplier",
  ADJUSTMENT_IN: "Stock added",
  ADJUSTMENT_OUT: "Stock removed",
  DAMAGE: "Damaged",
  EXPIRED: "Expired",
};

/** Readable name for a stock movement type in stock history. */
export function inventoryMovementLabel(type: string): string {
  return movementLabels[type] ?? type.replaceAll("_", " ").toLowerCase().replace(/^./, (first) => first.toUpperCase());
}

/**
 * The note to show beside a stock movement. Sales and purchases note their own
 * record id, cancellations "Cancelled sale <id>" and item edits "Edited sale <id>":
 * the id means nothing to a reader.
 */
export function inventoryMovementNote(note: string | null | undefined): string {
  const text = (note ?? "").trim();
  if (/^(Sale|Purchase) \S+$/.test(text)) return "";
  const reversed = /^(Cancelled|Edited) (sale|purchase) \S+$/.exec(text);
  return reversed ? `${reversed[1]} ${reversed[2]}` : text;
}

/** Where opening stock is recorded, in the app's and the web portal's own words: the message is shown in both. */
export const OPENING_STOCK_PATH = "on the product's page in the app, or Inventory › Stock action › Opening stock on the web";

/** Refusal for a sale, purchase or adjustment of a product that has no stock record yet. */
export function noOpeningStockMessage(productName: string): string {
  return `${productName} has no opening stock yet. Record its opening stock first: ${OPENING_STOCK_PATH}.`;
}

/** Refusal for taking out more than is in stock: names the product and what is left. */
export function notEnoughStockMessage(productName: string, left: string): string {
  return `Not enough stock of ${productName}: ${left} left.`;
}
