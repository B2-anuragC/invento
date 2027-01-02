import { isAluminiumSection, noOpeningStockMessage } from "@invento/shared";
import { supplierOffersProduct } from "./bill-edit.ts"; // with the extension, so node can load it in tests

// Pure helpers for the shop workspace: keeping what was loaded when a
// background refresh fails, telling a lost membership apart, and the notes
// pickers show so a sale or purchase is not refused only at the end.

/** A load the workspace keeps on screen: the last good data, and why the latest refresh failed. */
export type KeptLoad<T> = {
  data?: T;
  /** The load failed and nothing was ever loaded: the page shows this instead. */
  error?: string;
  /** A refresh failed but the last good data is still shown. */
  stale?: string;
  /** The member was removed or the shop is gone (403 or 404). */
  lost?: boolean;
  loading: boolean;
};

/** 403 (no longer a member, or the shop is off) and 404 (the shop is gone) mean the access itself ended. */
export const accessLost = (status: number | undefined) => status === 403 || status === 404;

/** The state after a load: a failed refresh keeps the last good data and only warns. */
export function keptLoadAfter<T>(
  previous: KeptLoad<T>,
  outcome: { data: T } | { error: string; status?: number },
): KeptLoad<T> {
  if ("data" in outcome) return { data: outcome.data, loading: false };
  if (accessLost(outcome.status)) return { error: outcome.error, lost: true, loading: false };
  if (previous.data !== undefined) return { data: previous.data, stale: outcome.error, loading: false };
  return { error: outcome.error, loading: false };
}

/** A product the API says has no stock record yet (older servers do not say; then nothing is marked). */
export const noStockSetUp = (product: object) => (product as { stockSetUp?: unknown }).stockSetUp === false;

/** The short mark a picker shows next to such a product. */
export const NO_STOCK_MARK = "no stock set up";

/** The line note for a product without stock: what to do before saving. */
export const noStockNote = (product: { name?: unknown; stockSetUp?: unknown }) =>
  noStockSetUp(product) ? noOpeningStockMessage(String(product.name ?? "This product")) : "";

type Offered = { id: string; category?: string | null; status?: string; finishId?: string | null; section?: string | null };
type Supplier = { categories?: string[] | null; productIds?: string[] | null };

/** Products a purchase from this supplier can include: active ones it offers. With no supplier chosen yet, every active product. */
export function purchaseChoices<T extends Offered>(products: T[], supplier: Supplier | null | undefined): T[] {
  // A section is listed under its finish, never bought as a line.
  const active = products.filter((product) => (product.status ?? "ACTIVE") === "ACTIVE" && !isAluminiumSection(product));
  return supplier ? active.filter((product) => supplierOffersProduct(supplier, product, products)) : active;
}

/** The categories a supplier can be given: the shop's product categories plus any it already has, sorted. */
export function offerCategories(products: { category?: unknown }[], current: string[] = []): string[] {
  const names = new Set(current);
  for (const product of products) if (typeof product.category === "string" && product.category.trim()) names.add(product.category);
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** A checkbox list's value after one box is ticked or cleared; others (even ones not shown) stay. */
export function toggled(list: string[], value: string, on: boolean): string[] {
  const without = list.filter((entry) => entry !== value);
  return on ? [...without, value] : without;
}

/** What a supplier's list says in one line. */
export function offerSummary(offer: { categories: string[]; productIds: string[] }): string {
  if (!offer.categories.length && !offer.productIds.length) return "No list: every product can be bought from this supplier.";
  const parts = [
    offer.categories.length ? `${offer.categories.length} ${offer.categories.length === 1 ? "category" : "categories"}` : "",
    offer.productIds.length ? `${offer.productIds.length} chosen ${offer.productIds.length === 1 ? "product" : "products"}` : "",
  ].filter(Boolean);
  return `Purchases from this supplier can include: ${parts.join(" and ")}.`;
}
