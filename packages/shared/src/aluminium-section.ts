import { aluminiumNameKey, cleanAluminiumName, finishRateError, pieceCountError, sectionNameError, sectionProductName, sectionSku, type AluminiumFinishRecord } from './aluminium.js';
import { HSN_RULE_MESSAGE, isValidHsnCode, normalizeHsnCode } from './gst-invoice.js';

// Adding a profile section types its name once and makes one product for each
// finish that is ticked, with its own opening kg and pieces. The phone app and
// the web portal both use it.

/** A section's product as it is sent to be created. */
export type SectionProductInput = { name: string; sku: string; category: string; unit: string; gstRate: string; hsnCode: string; purchasePrice: string; sellingPrice: string; minimumStock: string; finishId: string; section: string; usesFinishRate: boolean };

export type SectionOpening = { kg: string; pieces: string };
export type NewSection = {
  section: string;
  /** Opening stock typed for each ticked finish, by finish id. Blank means none. */
  finishes: Record<string, SectionOpening>;
  purchasePrice: string;
  gstRate: string;
  hsnCode: string;
};
type Finish = Pick<AluminiumFinishRecord, 'id' | 'name' | 'sellingRate'>;
type Existing = { id: string; sku: string; status: string; finishId?: string | null; section?: string | null };

/** What to correct before the section can be added, or ''. */
export function newSectionError(input: NewSection, finishes: readonly Finish[], products: readonly Existing[]): string {
  const problem = sectionNameError(input.section);
  if (problem) return problem;
  const ticked = finishes.filter((finish) => input.finishes[finish.id]);
  if (!ticked.length) return 'Choose at least one finish.';
  for (const finish of ticked) {
    const same = products.find((product) => product.finishId === finish.id && aluminiumNameKey(product.section ?? '') === aluminiumNameKey(input.section));
    if (same) return `${cleanAluminiumName(input.section)} in ${finish.name} already exists${same.status === 'INACTIVE' ? ', but it is inactive. Reactivate it instead' : ''}.`;
    const opening = input.finishes[finish.id];
    const kg = opening.kg.trim();
    const wrong = (kg && !/^\d{1,9}(?:\.\d{1,3})?$/.test(kg) ? 'Enter the opening kg as a number with up to three decimal places.' : '') || pieceCountError(opening.pieces, true);
    if (wrong) return `${finish.name}: ${wrong}`;
  }
  if (input.purchasePrice.trim() && !/^\d{1,10}(?:\.\d{1,2})?$/.test(input.purchasePrice.trim())) return 'Enter the purchase price per kg with up to two decimal places.';
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(input.gstRate.trim() || '0') || Number(input.gstRate) > 100) return 'Enter a GST rate from 0 to 100%.';
  const hsn = normalizeHsnCode(input.hsnCode);
  return hsn === '' || isValidHsnCode(hsn) ? '' : HSN_RULE_MESSAGE;
}

export type SectionResult = { added: { id: string; name: string }[]; /** Finishes whose product was made, to untick before a retry. */ addedFinishIds: string[]; problems: string[] };

/**
 * Makes the products one after another. One that fails does not stop the
 * others; a product whose opening stock failed is kept and can get it later.
 */
export async function addSection(
  input: NewSection,
  finishes: readonly Finish[],
  products: readonly Existing[],
  save: { create: (product: SectionProductInput) => Promise<{ id: string; name: string }>; /** Absent when the person may not record stock. */ open?: (productId: string, kg: string, pieces: number) => Promise<unknown> },
): Promise<SectionResult> {
  const taken = new Set(products.map((product) => product.sku.toUpperCase()));
  const section = cleanAluminiumName(input.section);
  const result: SectionResult = { added: [], addedFinishIds: [], problems: [] };
  const why = (error: unknown) => (error instanceof Error ? error.message : 'Try again.');
  for (const finish of finishes) {
    const opening = input.finishes[finish.id];
    if (!opening) continue;
    const sku = sectionSku(section, finish.name, taken);
    let product: { id: string; name: string };
    try {
      product = await save.create({
        name: sectionProductName(section, finish.name), sku, category: 'Aluminium', unit: 'KG', gstRate: input.gstRate.trim() || '0', hsnCode: normalizeHsnCode(input.hsnCode),
        purchasePrice: Number(input.purchasePrice || 0).toFixed(2), sellingPrice: finish.sellingRate, minimumStock: '0', finishId: finish.id, section, usesFinishRate: true,
      });
    } catch (error) {
      result.problems.push(`${finish.name} was not added: ${why(error)}`);
      continue;
    }
    taken.add(sku);
    result.added.push(product);
    result.addedFinishIds.push(finish.id);
    if (!save.open) continue;
    try {
      await save.open(product.id, opening.kg.trim() || '0', Number(opening.pieces || 0));
    } catch (error) {
      result.problems.push(`${finish.name} was added, but its opening stock was not recorded: ${why(error)} Open the section to record it.`);
    }
  }
  return result;
}

export type FinishDraft = { id: string; name: string; rate: string };
/** Set-up: the finishes to create are those with a rate; a blank one can be added later. */
export function finishSetup(drafts: readonly FinishDraft[]): { error: string; finishes: { id: string; name: string; sellingRate: string }[] } {
  const chosen = drafts.filter((draft) => draft.rate.trim());
  if (!chosen.length) return { error: 'Enter the rate per kg of at least one finish.', finishes: [] };
  const wrong = chosen.find((draft) => finishRateError(draft.rate));
  if (wrong) return { error: `${wrong.name}: ${finishRateError(wrong.rate)}`, finishes: [] };
  return { error: '', finishes: chosen.map((draft) => ({ id: draft.id, name: draft.name, sellingRate: draft.rate.trim() })) };
}
