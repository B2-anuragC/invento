import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, ProductStatus } from '@prisma/client';
import { bundleSections, bundlesError, feetText, isAluminiumSection, isFinishStock, lineSectionError, NO_SECTIONS_MESSAGE, OLD_ALUMINIUM_BILL_MESSAGE, pieceLengthOf, SECTION_LINE_MESSAGE, sectionFeet, SECTIONS_MAX, SECTIONS_ON_FINISH_ONLY_MESSAGE } from '@invento/shared';

// Aluminium on a bill: the line is the finish (its KG product, kg × rate); the
// sections under it are only named, with pieces and/or cut feet. Each section
// row moves the section's own stock, which is kept in feet.

/** A section as a client sends it under a line. */
export type SectionInput = { productId: string; pieces?: number; feet?: string; lengthFeet?: string };
/** A section row ready to be written: `stockFeet` is what it moves in the section's stock. */
export type PricedSection = { productId: string; pieces: number; feet: Prisma.Decimal; lengthFeet: Prisma.Decimal; stockFeet: Prisma.Decimal };

/** A bundle as a client sends it on a purchase line. */
export type BundleInput = { kg: string; sections: SectionInput[] };
/** A bundle as it is kept with the purchase line, its sections named as on the day of the bill. */
type KeptBundle = { kg: string; sections: { productId: string; name: string; pieces: number; feet: string; lengthFeet: string }[] };
/** The sections of a line in its request, loose or inside bundles. */
export const requestedSections = (line: { sections?: readonly SectionInput[]; bundles?: readonly BundleInput[] }): readonly SectionInput[] => line.bundles?.flatMap((bundle) => bundle.sections) ?? line.sections ?? [];

type LineProduct = { id: string; name: string; finishId: string | null; section: string | null };

/**
 * Checks the sections of every line against the line's product and returns them priced, per line.
 * A line of a finish needs at least one section; any other line may have none; a section cannot be a line itself.
 * `keepProductIds` are products the bill already holds, which an edit may keep even when they are no longer active.
 */
export async function priceLineSections(
  prisma: { product: { findMany: (args: Prisma.ProductFindManyArgs) => Promise<(LineProduct & { status: ProductStatus; pieceLengthFeet: Prisma.Decimal | null })[]> } },
  businessId: string,
  lines: readonly { productId: string; quantity: string; sections?: readonly SectionInput[]; bundles?: readonly BundleInput[] }[],
  productsById: ReadonlyMap<string, LineProduct>,
  keepProductIds?: ReadonlySet<string>,
): Promise<{ sections: PricedSection[]; bundles?: KeptBundle[] }[]> {
  const ids = [...new Set(lines.flatMap((line) => requestedSections(line).map((row) => row.productId)))];
  const sections = new Map((ids.length ? await prisma.product.findMany({ where: { businessId, id: { in: ids } } }) : []).map((product) => [product.id, product]));
  return lines.map((line) => {
    const product = productsById.get(line.productId)!;
    if (line.bundles) {
      const problem = line.sections ? 'send either bundles or sections.' : isFinishStock(product) ? bundlesError(line.bundles, line.quantity) : SECTIONS_ON_FINISH_ONLY_MESSAGE;
      if (problem) throw new BadRequestException(`${product.name}: ${problem}`);
    }
    const ownLength = (id: string) => sections.get(id)?.pieceLengthFeet?.toString();
    const rows: readonly SectionInput[] = line.bundles ? (bundleSections(line.bundles, ownLength) as SectionInput[]) : line.sections ?? [];
    if (isAluminiumSection(product)) throw new BadRequestException(SECTION_LINE_MESSAGE);
    if (!isFinishStock(product)) {
      if (rows.length) throw new BadRequestException(`${product.name}: ${SECTIONS_ON_FINISH_ONLY_MESSAGE}`);
      return { sections: [] };
    }
    if (!rows.length) throw new BadRequestException(`${product.name}: ${NO_SECTIONS_MESSAGE}`);
    if (rows.length > SECTIONS_MAX) throw new BadRequestException(`${product.name}: at most ${SECTIONS_MAX} sections on one line.`);
    const seen = new Set<string>();
    const priced = rows.map((row) => {
      const section = sections.get(row.productId);
      if (!section) throw new NotFoundException(`Section ${row.productId} not found in this business.`);
      if (!isAluminiumSection(section) || section.finishId !== product.finishId) throw new BadRequestException(`${section.name} is not a section of ${product.name}.`);
      if (section.status !== ProductStatus.ACTIVE && !keepProductIds?.has(section.id)) throw new ConflictException(`Section ${section.name} is not active.`);
      if (seen.has(section.id)) throw new BadRequestException(`${section.name} is listed twice under ${product.name}: combine it into one row.`);
      seen.add(section.id);
      const problem = lineSectionError(row);
      if (problem) throw new BadRequestException(`${section.name}: ${problem}`);
      const lengthFeet = pieceLengthOf(row.lengthFeet ?? section.pieceLengthFeet?.toString());
      return { productId: section.id, pieces: row.pieces ?? 0, feet: new Prisma.Decimal(row.feet ?? 0), lengthFeet: new Prisma.Decimal(lengthFeet), stockFeet: new Prisma.Decimal(sectionFeet(row.pieces ?? 0, row.feet ?? 0, lengthFeet)) };
    });
    // One bundle is the whole line, so it says nothing the line does not.
    const bundles = (line.bundles?.length ?? 0) < 2 ? undefined : line.bundles!.map((bundle): KeptBundle => ({
      kg: bundle.kg,
      sections: bundle.sections.map((row) => ({ productId: row.productId, name: sections.get(row.productId)!.section!, pieces: row.pieces ?? 0, feet: feetText(row.feet ?? 0), lengthFeet: feetText(pieceLengthOf(row.lengthFeet ?? ownLength(row.productId))) })),
    }));
    return { sections: priced, ...(bundles ? { bundles } : {}) };
  });
}

/** Adds the feet each section row moves to a per-product stock map (as a bill edit compares it). */
export function addSectionStock(stock: Map<string, Prisma.Decimal>, sections: readonly PricedSection[]) {
  for (const row of sections) stock.set(row.productId, (stock.get(row.productId) ?? new Prisma.Decimal(0)).plus(row.stockFeet));
}

/** The feet each section row of the lines moves in its section's stock, one movement per section. Rows with neither pieces nor feet move nothing. */
export function sectionMovements(lines: readonly { sections: readonly PricedSection[] }[]) {
  const feet = new Map<string, Prisma.Decimal>();
  for (const line of lines) addSectionStock(feet, line.sections);
  return [...feet].filter(([, quantity]) => !quantity.isZero()).map(([productId, quantity]) => ({ productId, quantity, unit: undefined as string | undefined }));
}

/** The section rows of one line, as nested create data. */
export const sectionRows = (sections: readonly PricedSection[]) => (sections.length ? { sections: { create: sections.map((row) => ({ productId: row.productId, pieces: row.pieces, feet: row.feet, lengthFeet: row.lengthFeet, stockFeet: row.stockFeet })) } } : {});

/** Section rows as returned with a bill line, with the section's name. */
export const sectionsInclude = { sections: { orderBy: { id: 'asc' }, include: { product: { select: { name: true, section: true } } } } } as const;

/** Refuses a bill made before aluminium was weighed per finish (a line directly on a section): it can only be viewed. */
export async function assertNoSectionLines(tx: Prisma.TransactionClient, kind: 'sale' | 'purchase', id: string) {
  const where = { product: { finishId: { not: null }, section: { not: null } } };
  const old = kind === 'sale' ? await tx.saleItem.count({ where: { saleId: id, ...where } }) : await tx.purchaseItem.count({ where: { purchaseId: id, ...where } });
  if (old > 0) throw new ConflictException(OLD_ALUMINIUM_BILL_MESSAGE);
}
