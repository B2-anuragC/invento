import { aluminiumNameKey, cleanAluminiumName, feetError, feetText, finishRateError, pieceCountError, pieceLengthError, pieceLengthOf, sectionFeet, sectionNameError, sectionProductName, sectionSku, SECTION_UNIT, type AluminiumFinishRecord } from './aluminium.js';

// Adding a profile section types its name and full length once and makes one
// product for each finish that is ticked, with its own opening pieces and
// feet. A section has no weight, price or GST of its own: those belong to the
// finish. The phone app and the web portal both use it.

/** A section's product as it is sent to be created. */
export type SectionProductInput = { name: string; sku: string; category: string; unit: string; gstRate: string; purchasePrice: string; sellingPrice: string; minimumStock: string; finishId: string; section: string; pieceLengthFeet: string; usesFinishRate: boolean };

export type SectionOpening = { pieces: string; feet: string };
export type NewSection = {
  section: string;
  /** Full length of one piece in feet. Blank means the usual 16. */
  lengthFeet: string;
  /** Opening stock typed for each ticked finish, by finish id. Blank means none. */
  finishes: Record<string, SectionOpening>;
};
type Finish = Pick<AluminiumFinishRecord, 'id' | 'name'>;
type Existing = { id: string; sku: string; status: string; finishId?: string | null; section?: string | null };

/** What to correct before the section can be added, or ''. */
export function newSectionError(input: NewSection, finishes: readonly Finish[], products: readonly Existing[]): string {
  const problem = sectionNameError(input.section) || pieceLengthError(input.lengthFeet);
  if (problem) return problem;
  const ticked = finishes.filter((finish) => input.finishes[finish.id]);
  if (!ticked.length) return 'Choose at least one finish.';
  for (const finish of ticked) {
    const same = products.find((product) => product.finishId === finish.id && aluminiumNameKey(product.section ?? '') === aluminiumNameKey(input.section));
    if (same) return `${cleanAluminiumName(input.section)} in ${finish.name} already exists${same.status === 'INACTIVE' ? ', but it is inactive. Reactivate it instead' : ''}.`;
    const opening = input.finishes[finish.id];
    const wrong = pieceCountError(opening.pieces, true) || feetError(opening.feet);
    if (wrong) return `${finish.name}: ${wrong}`;
  }
  return '';
}

/** The product of a section in a finish, ready to be created. */
export function sectionProduct(section: string, finish: Finish, lengthFeet: string | number | null | undefined, taken: ReadonlySet<string>): SectionProductInput {
  const name = cleanAluminiumName(section);
  return {
    name: sectionProductName(name, finish.name), sku: sectionSku(name, finish.name, taken), category: 'Aluminium', unit: SECTION_UNIT, gstRate: '0',
    purchasePrice: '0.00', sellingPrice: '0.00', minimumStock: '0', finishId: finish.id, section: name, pieceLengthFeet: feetText(pieceLengthOf(lengthFeet)), usesFinishRate: false,
  };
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
  save: { create: (product: SectionProductInput) => Promise<{ id: string; name: string }>; /** Opening stock in feet. Absent when the person may not record stock. */ open?: (productId: string, feet: string) => Promise<unknown> },
): Promise<SectionResult> {
  const taken = new Set(products.map((product) => product.sku.toUpperCase()));
  const result: SectionResult = { added: [], addedFinishIds: [], problems: [] };
  const why = (error: unknown) => (error instanceof Error ? error.message : 'Try again.');
  for (const finish of finishes) {
    const opening = input.finishes[finish.id];
    if (!opening) continue;
    const draft = sectionProduct(input.section, finish, input.lengthFeet, taken);
    let product: { id: string; name: string };
    try {
      product = await save.create(draft);
    } catch (error) {
      result.problems.push(`${finish.name} was not added: ${why(error)}`);
      continue;
    }
    taken.add(draft.sku);
    result.added.push(product);
    result.addedFinishIds.push(finish.id);
    if (!save.open) continue;
    try {
      // Every section gets a stock row, so it can be named on a bill straight away.
      await save.open(product.id, String(sectionFeet(Number(opening.pieces || 0), opening.feet.trim() || 0, draft.pieceLengthFeet)));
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
