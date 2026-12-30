// A bill line is identified by its product and selling option, so a product can
// be on the bill twice when sold differently: one "Pack of 10" plus loose pieces.

export type BillLine = { productId: string; optionId?: string; quantity: string; price: string; /** Aluminium sections. */ pieces?: string };

const separator = '::';

export function lineKey(line: { productId: string; optionId?: string }): string {
  return line.optionId ? `${line.productId}${separator}${line.optionId}` : line.productId;
}

export function sameLine(a: { productId: string; optionId?: string }, b: { productId: string; optionId?: string }): boolean {
  return lineKey(a) === lineKey(b);
}

/**
 * A saved line, matched between the device's provisional copy of a bill and the
 * server's, which lists the lines in another order: product, selling option and
 * unit sold for sales; purchases have one line per product.
 */
export function savedLineKey(kind: 'sale' | 'purchase', line: { productId: string; sellingOptionId?: string | null; unit?: string | null }): string {
  return kind === 'purchase' ? line.productId : [line.productId, line.sellingOptionId ?? '', line.unit ?? ''].join(separator);
}

type DraftLines = { quantities: Record<string, string>; prices: Record<string, string>; selectedOptions?: Record<string, string>; pieces?: Record<string, string> };

/** Draft maps keyed by line. Plain lines keep the bare product id, as older drafts did. */
export function encodeDraftLines(lines: BillLine[]): Required<Omit<DraftLines, 'pieces'>> & Pick<DraftLines, 'pieces'> {
  const counted = lines.filter((line) => line.pieces !== undefined);
  return {
    quantities: Object.fromEntries(lines.map((line) => [lineKey(line), line.quantity])),
    prices: Object.fromEntries(lines.map((line) => [lineKey(line), line.price])),
    selectedOptions: Object.fromEntries(lines.filter((line) => line.optionId).map((line) => [lineKey(line), line.optionId!])),
    ...(counted.length ? { pieces: Object.fromEntries(counted.map((line) => [lineKey(line), line.pieces!])) } : {}),
  };
}

/**
 * Restores lines for products that still exist. Reads both line-keyed drafts and
 * older drafts, where a bare product id carried its option in selectedOptions.
 */
export function decodeDraftLines(draft: DraftLines, priceFor: (productId: string) => string | undefined): BillLine[] {
  return Object.entries(draft.quantities).flatMap(([key, quantity]) => {
    const [productId, keyedOption] = key.split(separator);
    const fallbackPrice = priceFor(productId);
    if (fallbackPrice === undefined) return [];
    const optionId = keyedOption ?? draft.selectedOptions?.[key];
    return [{ productId, optionId, quantity, price: draft.prices[key] ?? fallbackPrice, ...(draft.pieces?.[key] === undefined ? {} : { pieces: draft.pieces[key] }) }];
  });
}
