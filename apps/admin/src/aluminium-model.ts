import { isAluminiumSection, pieceCountError, piecesText, type AccountAmount, type AccountFinish, type AccountFigures } from "@invento/shared";

// Pieces on the web forms and the rows of the kg account. Stock limits are
// checked by the API, which names the section and what is left.

type Section = { finishId?: string | null } | null | undefined;

/** What is wrong with the pieces typed for a product, or ''. Only aluminium sections have pieces. */
export const linePiecesError = (product: Section, pieces: string | undefined, optional = false) => (isAluminiumSection(product) ? pieceCountError(pieces ?? "", optional) : "");
/** The pieces to send for a line; nothing for other products. */
export const linePieces = (product: Section, pieces: string | undefined): { pieceCount?: number } => (isAluminiumSection(product) && pieces?.trim() ? { pieceCount: Number(pieces) } : {});

const kgFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
/** "91.7 kg (23 pcs)" */
export const kgAndPieces = (amount: AccountAmount) => `${kgFormat.format(Number(amount.kg))} kg (${piecesText(amount.pieces)})`;
const net = (a: AccountAmount, b: AccountAmount): AccountAmount => ({ kg: (Number(a.kg) - Number(b.kg)).toFixed(3), pieces: a.pieces - b.pieces });

export type AccountRow = { id: string; name: string; rate: string; opening: string; bought: string; sold: string; adjusted: string; closing: string; purchaseAmount: string | null; saleAmount: string | null; special: boolean; heading: boolean };
const row = (figures: AccountFigures) => ({
  opening: kgAndPieces(figures.opening),
  bought: kgAndPieces(net(figures.bought, figures.returnedOut)),
  sold: kgAndPieces(net(figures.sold, figures.returnedIn)),
  adjusted: kgAndPieces(figures.adjusted),
  closing: kgAndPieces(figures.closing),
  purchaseAmount: figures.purchaseAmount,
  saleAmount: figures.saleAmount,
});
/** A finish's total followed by its sections, bought and sold being net of returns. */
export function accountRows(finish: AccountFinish): AccountRow[] {
  return [
    { id: finish.finishId, name: `All ${finish.name}`, rate: finish.sellingRate, special: false, heading: true, ...row(finish) },
    ...finish.sections.map((section) => ({ id: section.productId, name: `${section.section}${section.status === "ACTIVE" ? "" : " (inactive)"}`, rate: section.sellingPrice, special: !section.usesFinishRate, heading: false, ...row(section) })),
  ];
}

/** India days a named period covers. */
export function accountPeriod(period: string, custom: { from: string; to: string }, now = new Date()): { from: string; to: string } | null {
  const today = new Date(now.getTime() + 19_800_000).toISOString().slice(0, 10);
  const back = (days: number) => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
  if (period === "today") return { from: today, to: today };
  if (period === "week") return { from: back((new Date(today).getUTCDay() + 6) % 7), to: today };
  if (period === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  if (!custom.from || !custom.to) return null;
  return custom.from <= custom.to ? custom : { from: custom.to, to: custom.from };
}
