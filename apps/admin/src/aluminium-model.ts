import {
  bundlesKg,
  DEFAULT_PIECE_LENGTH_FEET,
  feetError,
  feetText,
  isAluminiumSection,
  isFinishStock,
  pieceCountError,
  pieceLengthError,
  pieceLengthOf,
  piecesOfLengthText,
  sectionFeet,
  sectionMovementText,
  sectionStockText,
  type AccountFigures,
  type AccountFinish,
  type AccountQuantities,
} from "@invento/shared";

// Aluminium on the web forms: a bill line is a finish (kg × rate), and the
// sections under it are only named, with pieces and/or cut feet. Also how a
// section's stock reads, and the rows of the kg account.

type Value = string | number | null | undefined;
type Aluminium = { finishId?: string | null; section?: string | null } | null | undefined;

/** A section product, as the pickers need it. */
export type SectionProduct = { id: string; name: string; section?: string | null; finishId?: string | null; pieceLengthFeet?: Value; status?: string };
/** A section typed under a finish's line. A blank length means the section's own. */
export type SectionDraft = { productId: string; name: string; pieces: string; feet: string; lengthFeet: string };
/** A section row of a saved bill or return line. */
export type SavedSection = { productId: string; name?: string; pieces?: number | null; feet?: Value; lengthFeet?: Value; stockFeet?: Value; returnedFeet?: Value };

const sectionName = (section: { name: string; section?: string | null }) => section.section || section.name;

/** What a bill can have as a line: ordinary products and one entry per finish, never a section. */
export const billableProducts = <T extends object>(products: T[]): T[] => products.filter((product) => !isAluminiumSection(product as Aluminium));
/** The active sections of a finish's own product, by name. */
export function sectionsOfFinish<T extends SectionProduct>(products: T[], finish: Aluminium): T[] {
  if (!isFinishStock(finish)) return [];
  return products
    .filter((product) => isAluminiumSection(product) && product.finishId === finish!.finishId && (product.status ?? "ACTIVE") === "ACTIVE")
    .sort((a, b) => sectionName(a).localeCompare(sectionName(b), undefined, { numeric: true }));
}

/** A new row for a section; a purchase starts from the section's own full length. */
export const sectionDraft = (section: SectionProduct, withLength: boolean): SectionDraft => ({
  productId: section.id,
  name: sectionName(section),
  pieces: "",
  feet: "",
  lengthFeet: withLength ? feetText(pieceLengthOf(section.pieceLengthFeet)) : "",
});
/** The rows of a saved line, ready to edit. They keep the length they were billed with. */
export const savedSectionDrafts = (rows: readonly SavedSection[]): SectionDraft[] =>
  rows.map((row) => ({ productId: row.productId, name: row.name || "Section", pieces: row.pieces ? String(row.pieces) : "", feet: Number(row.feet ?? 0) ? feetText(row.feet ?? 0) : "", lengthFeet: row.lengthFeet == null ? "" : feetText(row.lengthFeet) }));

/** What is wrong with the sections typed under a line, or ''. Only a finish has sections, and it needs one. */
export function sectionsError(product: Aluminium, rows: readonly SectionDraft[] | undefined): string {
  if (!isFinishStock(product)) return "";
  if (!rows?.length) return "Add at least one section.";
  for (const row of rows) {
    const problem = pieceCountError(row.pieces, true) || feetError(row.feet) || pieceLengthError(row.lengthFeet);
    if (problem) return `${row.name}: ${problem}`;
  }
  return "";
}
export type SectionBody = { productId: string; pieces?: number; feet?: string; lengthFeet?: string };
const sectionBody = (row: SectionDraft): SectionBody => ({
  productId: row.productId,
  ...(row.pieces.trim() ? { pieces: Number(row.pieces) } : {}),
  ...(row.feet.trim() ? { feet: row.feet.trim() } : {}),
  ...(row.lengthFeet.trim() ? { lengthFeet: row.lengthFeet.trim() } : {}),
});
/** The sections to send with a line; nothing for other products. */
export const lineSections = (product: Aluminium, rows: readonly SectionDraft[] | undefined): { sections?: SectionBody[] } => (isFinishStock(product) ? { sections: (rows ?? []).map(sectionBody) } : {});

/** A bundle typed on a purchase line: its weight and its sections. */
export type BundleDraft = { kg: string; sections: SectionDraft[] };
/** What is under a finish's line: its sections, or its bundles when a purchase came in more than one (the quantity is then their total). */
export type WeighedDraft = { sections?: SectionDraft[]; bundles?: BundleDraft[] };
export type SavedBundle = { kg: Value; sections: SavedSection[] };
export type BundleBody = { kg: string; sections: SectionBody[] };
/** The kg typed in all bundles together; blank until one is weighed. */
export const bundleDraftsKg = (bundles: readonly BundleDraft[]): string => (bundles.some((bundle) => Number(bundle.kg) > 0) ? bundlesKg(bundles) : "");
/** What is wrong with the sections or bundles typed under a line, or ''. */
export function weighedError(product: Aluminium, typed: WeighedDraft): string {
  if (!isFinishStock(product) || !typed.bundles) return sectionsError(product, typed.sections);
  for (const [index, bundle] of typed.bundles.entries()) {
    const problem = Number(bundle.kg) > 0 ? sectionsError(product, bundle.sections) : "Enter its weight in kg.";
    if (problem) return `Bundle ${index + 1}: ${problem}`;
  }
  return "";
}
/** The sections or bundles to send with a purchase line; nothing for other products. */
export const weighedBody = (product: Aluminium, typed: WeighedDraft): { sections?: SectionBody[]; bundles?: BundleBody[] } =>
  isFinishStock(product) && typed.bundles ? { bundles: typed.bundles.map((bundle) => ({ kg: String(Number(bundle.kg)), sections: bundle.sections.map(sectionBody) })) } : lineSections(product, typed.sections);
/** What is under a saved line, ready to edit. */
export const savedWeighedDrafts = (line: { sections?: readonly SavedSection[]; bundles?: readonly SavedBundle[] | null }): WeighedDraft =>
  line.bundles?.length ? { bundles: line.bundles.map((bundle) => ({ kg: String(Number(bundle.kg)), sections: savedSectionDrafts(bundle.sections) })) } : line.sections?.length ? { sections: savedSectionDrafts(line.sections) } : {};
/** "Bundle 1 · 27.5 kg" with the sections in it. */
export const bundleTexts = (bundles: readonly { kg: Value; sections: readonly Parameters<typeof sectionText>[0][] }[]): { title: string; sections: string[] }[] =>
  bundles.map((bundle, index) => ({ title: `Bundle ${index + 1} · ${Number(bundle.kg)} kg`, sections: bundle.sections.map(sectionText) }));

/** "3 Track Top · 12 pcs", or only the name when neither pieces nor feet were given. */
export const sectionText = (row: { name?: string; pieces?: Value; feet?: Value; lengthFeet?: Value }) =>
  Number(row.pieces || 0) || Number(row.feet || 0) ? `${row.name ?? "Section"} · ${piecesOfLengthText(Number(row.pieces || 0), row.feet || 0, row.lengthFeet)}` : (row.name ?? "Section");

/**
 * A note when a row takes more of a section than is in stock: allowed, since
 * lengths get cut, but worth a look. `held` is what the saved bill already took (+) or brought (−).
 */
export function sectionShortage(row: SectionDraft, section: SectionProduct | undefined, stockFeet: number | undefined, held = 0, takes: 1 | -1 = 1): string {
  if (stockFeet === undefined || pieceCountError(row.pieces, true) || feetError(row.feet) || pieceLengthError(row.lengthFeet)) return "";
  const length = row.lengthFeet.trim() || section?.pieceLengthFeet || DEFAULT_PIECE_LENGTH_FEET;
  const out = takes * sectionFeet(Number(row.pieces || 0), row.feet.trim() || 0, length) - held;
  if (out <= 0 || out <= stockFeet) return "";
  return `Only ${sectionStockText(Math.max(0, stockFeet), section?.pieceLengthFeet ?? length)} in stock. You can still save; correct the count later.`;
}

/** A section's stock or movement in feet as text: "7 pcs + 11 ft", "−(2 pcs + 5 ft)". */
export const sectionQuantity = (feet: Value, length: Value): string => sectionMovementText(feet, length);

/**
 * A bill from before aluminium was weighed per finish: a line points at a
 * section itself. It can only be viewed. Without the product list, the pieces
 * those lines recorded give it away.
 */
export function isOldAluminiumBill(bill: { items?: { productId?: string; pieceCount?: number | null }[] }, products: readonly object[] = []): boolean {
  const sections = new Set(products.filter((product) => isAluminiumSection(product as Aluminium)).map((product) => (product as { id: string }).id));
  return !!bill.items?.some((item) => item.pieceCount != null || sections.has(item.productId ?? ""));
}

const kgFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
/** "91.7 kg" */
export const kgText = (kg: string | number) => `${kgFormat.format(Number(kg))} kg`;
const net = (a: string, b: string) => (Number(a) - Number(b)).toFixed(3);

export type AccountRow = { id: string; name: string; opening: string; bought: string; sold: string; adjusted: string; closing: string; purchaseAmount: string | null; saleAmount: string | null; heading: boolean };
const row = (figures: AccountQuantities, show: (value: string) => string) => ({
  opening: show(figures.opening),
  bought: show(net(figures.bought, figures.returnedOut)),
  sold: show(net(figures.sold, figures.returnedIn)),
  adjusted: show(figures.adjusted),
  closing: show(figures.closing),
});
/** A finish in kg with its money, followed by its sections in pieces and feet; bought and sold are net of returns. */
export function accountRows(finish: AccountFinish): AccountRow[] {
  const money = ({ purchaseAmount, saleAmount }: AccountFigures) => ({ purchaseAmount, saleAmount });
  return [
    { id: finish.finishId, name: `All ${finish.name}`, heading: true, ...money(finish), ...row(finish, kgText) },
    ...finish.sections.map((section) => ({
      id: section.productId,
      name: `${section.section} · ${section.lengthFeet} ft${section.status === "ACTIVE" ? "" : " (inactive)"}`,
      heading: false,
      purchaseAmount: null,
      saleAmount: null,
      ...row(section, (feet) => sectionQuantity(feet, section.lengthFeet)),
    })),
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
