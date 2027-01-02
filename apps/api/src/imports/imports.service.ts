import { createHash } from 'node:crypto';
import { HttpException, Injectable } from '@nestjs/common';
import { CustomerStatus, PaymentMethod, Prisma, ProductStatus, SupplierStatus } from '@prisma/client';
import { aluminiumNameKey, isAluminium, isFinishStock, noOpeningStockMessage, sectionFeet, sectionProduct, type BillImportLine, type BillImportRecord, type BillImportSection, type ImportRecordResult, type ImportResponse, type ProductImportRecord, type SectionImportRecord } from '@invento/shared';
import { requireBusinessPermission } from '../auth/business-access.js';
import { inTransaction, recordActivity } from '../activity/activity-log.js';
import { assertNotFutureDated } from '../common/document-numbers.js';
import { CustomersService } from '../customers/customers.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProductsService } from '../products/products.service.js';
import { PurchasesService } from '../purchases/purchases.service.js';
import { SalesService } from '../sales/sales.service.js';
import type { BundleInput, SectionInput } from '../common/bill-sections.js';
import { SuppliersService } from '../suppliers/suppliers.service.js';

type BillKind = 'sale' | 'purchase';
type Party = { id: string; name: string; phone: string | null; status: string };
type ImportProduct = { id: string; sku: string; name: string; status: ProductStatus; sellingPrice: Prisma.Decimal; purchasePrice: Prisma.Decimal; piecesPerUnit: number | null; finishId: string | null; section: string | null; inventory: { quantity: Prisma.Decimal } | null };

type ImportItem = { product: ImportProduct; quantity: string; price: string; row: number; sections?: SectionInput[]; bundles?: BundleInput[] };
/** The shop's aluminium by name: each finish's KG product, and its sections. */
type AluminiumByName = { finishes: Map<string, { name: string; product: ImportProduct; sections: Map<string, { id: string; status: ProductStatus }> }> };

/** The message of an error thrown by a create, as a person should read it. */
export function errorMessage(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const message = typeof body === 'string' ? body : (body as { message?: unknown }).message;
    if (Array.isArray(message)) return message.join(' ');
    if (typeof message === 'string') return message;
    return error.message;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'This record already exists.';
  throw error;
}

/** A section row as it counts in a bill's fingerprint. */
const sectionContent = (row: BillImportSection) => [aluminiumNameKey(row.section), row.pieces ?? 0, row.feet ?? '', row.lengthFeet ?? ''];

/** The same bill content always gets the same request id, so importing a file twice adds each bill once. */
export function importRequestId(kind: BillKind, bill: BillImportRecord): string {
  const content = JSON.stringify([kind, bill.billRef.trim().toLowerCase(), bill.date, (bill.party ?? '').trim().toLowerCase(), bill.lines.map((l) => (l.sku ? [l.sku.toUpperCase(), l.quantity, l.price ?? ''] : [aluminiumNameKey(l.finish ?? ''), l.quantity, l.price ?? '', (l.sections ?? []).map(sectionContent), ...(l.bundles ? [l.bundles.map((bundle) => [bundle.kg, bundle.sections.map(sectionContent)])] : [])]))]);
  return `imp_${createHash('sha256').update(content).digest('hex').slice(0, 40)}`;
}

const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const phoneKey = (phone: string | null | undefined) => (phone ?? '').replace(/\D/g, '').slice(-10);

const importProductSelect = { id: true, sku: true, name: true, status: true, sellingPrice: true, purchasePrice: true, piecesPerUnit: true, finishId: true, section: true, inventory: { select: { quantity: true } } } as const;

@Injectable()
export class ImportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
    private readonly sales: SalesService,
    private readonly purchases: PurchasesService,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
  ) {}

  async importProducts(userId: string, businessId: string, dryRun: boolean, records: ProductImportRecord[]): Promise<ImportResponse> {
    const access = await requireBusinessPermission(this.prisma, userId, businessId, 'products.create');
    const canStock = access.permissions.includes('inventory.adjust');
    const skus = records.map((r) => r.sku.trim().toUpperCase());
    const barcodes = records.flatMap((r) => (r.barcode?.trim() ? [r.barcode.trim()] : []));
    const existing = await this.prisma.product.findMany({
      where: { businessId, OR: [{ sku: { in: skus } }, ...(barcodes.length ? [{ barcode: { in: barcodes } }] : [])] },
      select: { id: true, sku: true, barcode: true },
    });
    const bySku = new Map(existing.map((p) => [p.sku, p]));
    const byBarcode = new Map(existing.flatMap((p) => (p.barcode ? [[p.barcode, p] as const] : [])));
    const seenSku = new Set<string>();
    const seenBarcode = new Set<string>();

    const results: ImportRecordResult[] = [];
    for (const record of records) {
      const sku = record.sku.trim().toUpperCase();
      const barcode = record.barcode?.trim() || undefined;
      const result = (status: ImportRecordResult['status'], message?: string, id?: string) => results.push({ rows: [record.row], status, label: sku, ...(id ? { id } : {}), ...(message ? { message } : {}) });
      const found = bySku.get(sku);
      if (found) {
        result('exists', `SKU ${sku} is already in your products.`, found.id);
        continue;
      }
      if (seenSku.has(sku)) {
        result('error', `SKU ${sku} appears more than once in this import.`);
        continue;
      }
      if (barcode && (byBarcode.has(barcode) || seenBarcode.has(barcode))) {
        result('error', `Barcode ${barcode} is already used by another product.`);
        continue;
      }
      if (record.openingStock !== undefined && !canStock) {
        result('error', 'Opening stock needs the permission to adjust stock. Leave the column blank.');
        continue;
      }
      seenSku.add(sku);
      if (barcode) seenBarcode.add(barcode);
      if (dryRun) {
        result('ok');
        continue;
      }
      try {
        const created = await inTransaction(this.prisma, async (tx) => {
          const inventory = new InventoryService(tx as PrismaService);
          const product = await new ProductsService(tx as PrismaService, inventory).create(userId, businessId, {
            name: record.name,
            sku,
            unit: record.unit,
            purchasePrice: record.purchasePrice,
            sellingPrice: record.sellingPrice,
            minimumStock: record.minimumStock,
            barcode,
            category: record.category,
            subcategory: record.subcategory,
            gstRate: record.gstRate,
            hsnCode: record.hsnCode,
            piecesPerUnit: record.piecesPerUnit,
          });
          if (record.openingStock !== undefined) await inventory.recordOpeningStock({ businessId, userId, productId: product.id, quantity: record.openingStock, note: 'Imported' }, tx);
          return product;
        });
        result('created', undefined, created.id);
      } catch (error) {
        seenSku.delete(sku);
        result('error', errorMessage(error));
      }
    }
    if (!dryRun) await this.logImport(userId, businessId, 'PRODUCTS_IMPORTED', 'product', 'products', results);
    return { dryRun, results };
  }

  /** Adds aluminium sections, one product per section and finish, each with its full length and opening pieces and feet. */
  async importSections(userId: string, businessId: string, dryRun: boolean, records: SectionImportRecord[]): Promise<ImportResponse> {
    const access = await requireBusinessPermission(this.prisma, userId, businessId, 'products.create');
    const canStock = access.permissions.includes('inventory.adjust');
    const finishes = new Map((await this.prisma.aluminiumFinish.findMany({ where: { businessId, status: ProductStatus.ACTIVE } })).map((finish) => [aluminiumNameKey(finish.name), finish]));
    const existing = new Map((await this.prisma.product.findMany({ where: { businessId, finishId: { not: null }, section: { not: null } }, select: { id: true, finishId: true, section: true } })).map((product) => [`${product.finishId}|${aluminiumNameKey(product.section!)}`, product.id]));
    const taken = new Set((await this.prisma.product.findMany({ where: { businessId }, select: { sku: true } })).map((product) => product.sku));

    const results: ImportRecordResult[] = [];
    for (const record of records) {
      const label = `${record.section} ${record.finish}`;
      const result = (status: ImportRecordResult['status'], message?: string, id?: string) => results.push({ rows: [record.row], status, label, ...(id ? { id } : {}), ...(message ? { message } : {}) });
      const finish = finishes.get(aluminiumNameKey(record.finish));
      if (!finish) {
        result('error', `No finish called ${record.finish}. Add it on the Aluminium page first.`);
        continue;
      }
      const key = `${finish.id}|${aluminiumNameKey(record.section)}`;
      const found = existing.get(key);
      if (found !== undefined) {
        result('exists', `${record.section} in ${finish.name} is already there.`, found);
        continue;
      }
      const draft = sectionProduct(record.section, finish, record.lengthFeet, taken);
      const feet = sectionFeet(record.openingPieces ?? 0, record.openingFeet ?? 0, draft.pieceLengthFeet);
      if (feet > 0 && !canStock) {
        result('error', 'Opening pieces and feet need the permission to adjust stock. Leave them blank.');
        continue;
      }
      if (dryRun) {
        existing.set(key, '');
        taken.add(draft.sku);
        result('ok');
        continue;
      }
      try {
        const created = await inTransaction(this.prisma, async (tx) => {
          const inventory = new InventoryService(tx as PrismaService);
          const product = await new ProductsService(tx as PrismaService, inventory).create(userId, businessId, draft);
          if (canStock) await inventory.recordOpeningStock({ businessId, userId, productId: product.id, quantity: String(feet), note: 'Imported' }, tx);
          return product;
        });
        existing.set(key, created.id);
        taken.add(draft.sku);
        result('created', undefined, created.id);
      } catch (error) {
        result('error', errorMessage(error));
      }
    }
    if (!dryRun) await this.logImport(userId, businessId, 'PRODUCTS_IMPORTED', 'product', 'aluminium sections', results);
    return { dryRun, results };
  }

  async importBills(kind: BillKind, userId: string, businessId: string, dryRun: boolean, records: BillImportRecord[]): Promise<ImportResponse> {
    const access = await requireBusinessPermission(this.prisma, userId, businessId, kind === 'sale' ? 'sales.create' : 'purchases.create');
    const canAddParty = access.permissions.includes(kind === 'sale' ? 'customers.create' : 'suppliers.create');
    const partyNoun = kind === 'sale' ? 'Customer' : 'Supplier';

    const products = await this.loadProducts(businessId, records);
    const aluminium = await this.loadAluminium(businessId, records);
    const parties = await this.loadParties(kind, businessId, records);
    const walkIn = kind === 'sale' ? await this.prisma.customer.findFirst({ where: { businessId, isWalkIn: true }, select: { id: true, status: true } }) : null;
    const shop = await this.prisma.business.findUniqueOrThrow({ where: { id: businessId }, select: { gstin: true } });
    const requestIds = records.map((bill) => importRequestId(kind, bill));
    const imported = new Map<string, string>(
      (kind === 'sale'
        ? await this.prisma.sale.findMany({ where: { businessId, requestId: { in: requestIds } }, select: { id: true, requestId: true } })
        : await this.prisma.purchase.findMany({ where: { businessId, requestId: { in: requestIds } }, select: { id: true, requestId: true } })
      ).map((b) => [b.requestId!, b.id]),
    );
    /** Parties this import adds, by name and phone, so later bills reuse them. */
    const added = new Map<string, string>();
    /** Stock left per product as the sales of this import take it (dry run). */
    const stock = new Map<string, Prisma.Decimal>();

    const order = records.map((bill, index) => ({ bill, index, requestId: requestIds[index] })).sort((a, b) => a.bill.date.localeCompare(b.bill.date) || a.index - b.index);
    const results: ImportRecordResult[] = new Array(records.length);
    for (const { bill, index, requestId } of order) {
      const done = (status: ImportRecordResult['status'], message?: string, id?: string) => {
        results[index] = { rows: bill.rows, status, label: bill.billRef, ...(id ? { id } : {}), ...(message ? { message } : {}) };
      };
      const existingId = imported.get(requestId);
      if (existingId) {
        done('exists', 'This bill was imported before.', existingId);
        continue;
      }
      try {
        assertNotFutureDated(new Date(`${bill.date}T00:00:00+05:30`), kind === 'sale' ? 'Sale' : 'Purchase');
      } catch (error) {
        done('error', errorMessage(error));
        continue;
      }

      // Products
      const lineErrors: string[] = [];
      const items: ImportItem[] = [];
      for (const line of bill.lines) {
        const price = (product: ImportProduct) => line.price ?? (kind === 'sale' ? product.sellingPrice : product.purchasePrice).toFixed(2);
        if (line.finish !== undefined) {
          const item = this.aluminiumItem(aluminium, line, lineErrors, kind === 'purchase');
          if (item) items.push({ ...item, price: price(item.product) });
          continue;
        }
        const product = products.get((line.sku ?? '').trim().toUpperCase());
        if (!product) lineErrors.push(`Row ${line.row}: no product with SKU ${line.sku}.`);
        else if (isAluminium(product)) lineErrors.push(`Row ${line.row}: ${product.name} is aluminium. Use the aluminium ${kind === 'sale' ? 'sales' : 'purchases'} file for it.`);
        else if (product.status !== ProductStatus.ACTIVE) lineErrors.push(`Row ${line.row}: ${product.name} is inactive.`);
        else if (!product.inventory) lineErrors.push(`Row ${line.row}: ${noOpeningStockMessage(product.name)}`);
        else items.push({ product, quantity: line.quantity, row: line.row, price: price(product) });
      }
      if (new Set(items.map((i) => i.product.id)).size !== items.length) lineErrors.push('The same product is on two lines of this bill.');
      if (lineErrors.length) {
        done('error', lineErrors.join(' '));
        continue;
      }

      // Party
      let partyId: string | undefined;
      let addParty = false;
      if (!bill.party?.trim()) {
        if (kind === 'purchase') {
          done('error', 'Supplier is required.');
          continue;
        }
        if (!walkIn || walkIn.status !== CustomerStatus.ACTIVE) {
          done('error', 'Enter a customer: this shop has no walk-in customer.');
          continue;
        }
        // A part payment is caught when the sale is priced; nothing paid is plain from here.
        if (bill.amountPaid !== undefined && Number(bill.amountPaid) === 0) {
          done('error', 'A walk-in sale must be paid in full: leave Amount paid blank or enter a customer.');
          continue;
        }
        partyId = walkIn.id;
      } else {
        const key = `${nameKey(bill.party)}|${phoneKey(bill.partyPhone)}`;
        const match = this.matchParty(parties.get(nameKey(bill.party)) ?? [], bill.partyPhone);
        if (match.error) {
          done('error', match.error.replace('{party}', partyNoun.toLowerCase()));
          continue;
        }
        if (match.party) {
          if (match.party.status !== (kind === 'sale' ? CustomerStatus.ACTIVE : SupplierStatus.ACTIVE)) {
            done('error', `${partyNoun} ${match.party.name} is inactive.`);
            continue;
          }
          partyId = match.party.id;
        } else if (added.has(key)) partyId = added.get(key);
        else if (!canAddParty) {
          done('error', `${partyNoun} ${bill.party.trim()} is not in your records, and you can't add ${kind === 'sale' ? 'customers' : 'suppliers'}.`);
          continue;
        } else addParty = true;
      }

      if (dryRun) {
        if (kind === 'sale') {
          const short = this.takeStock(stock, items);
          if (short) {
            done('error', short);
            continue;
          }
        }
        if (addParty) added.set(`${nameKey(bill.party!)}|${phoneKey(bill.partyPhone)}`, 'new');
        done('ok', addParty ? `${partyNoun} ${bill.party!.trim()} will be added.` : undefined);
        continue;
      }

      try {
        if (addParty) {
          const party = { name: bill.party!.trim(), ...(bill.partyPhone ? { phone: bill.partyPhone.trim() } : {}), ...(bill.partyAddress ? { address: bill.partyAddress.trim() } : {}), ...(bill.partyGstin ? { gstin: bill.partyGstin } : {}), ...(bill.partyEmail ? { email: bill.partyEmail.trim() } : {}) };
          const created = kind === 'sale' ? await this.customers.create(userId, businessId, party) : await this.suppliers.create(userId, businessId, party);
          partyId = created.id;
          added.set(`${nameKey(bill.party!)}|${phoneKey(bill.partyPhone)}`, created.id);
        }
        const common = {
          requestId,
          invoiceNumber: bill.billRef.trim(),
          note: bill.note,
          dueDate: bill.dueDate,
          ...(bill.amountPaid === undefined ? { payInFull: true } : { amountPaid: bill.amountPaid }),
        };
        const created =
          kind === 'sale'
            ? await this.sales.create(userId, businessId, {
                ...common,
                customerId: partyId!,
                saleDate: bill.date,
                paymentMethod: (bill.paymentMethod ?? 'CASH') as PaymentMethod,
                chargeGst: bill.chargeGst ?? !!shop.gstin,
                discountAmount: bill.discountAmount,
                discountPercent: bill.discountPercent,
                items: items.map((i) => ({ productId: i.product.id, quantity: i.quantity, sections: i.sections, sellingPrice: i.price })),
              })
            : await this.purchases.create(userId, businessId, {
                ...common,
                supplierId: partyId!,
                purchaseDate: bill.date,
                paymentMethod: bill.paymentMethod as PaymentMethod | undefined,
                chargeGst: bill.chargeGst ?? true,
                items: items.map((i) => ({ productId: i.product.id, quantity: i.quantity, sections: i.sections, bundles: i.bundles, purchasePrice: i.price })),
              });
        done('created', addParty ? `${partyNoun} ${bill.party!.trim()} was added.` : undefined, created.id);
      } catch (error) {
        done('error', errorMessage(error));
      }
    }
    if (!dryRun) await this.logImport(userId, businessId, kind === 'sale' ? 'SALES_IMPORTED' : 'PURCHASES_IMPORTED', kind, kind === 'sale' ? 'sales' : 'purchases', results);
    return { dryRun, results };
  }

  /** One party by name, narrowed by phone when given; a new one when nothing matches. */
  private matchParty(candidates: Party[], phone: string | undefined): { party?: Party; error?: string } {
    if (phone?.trim()) {
      const wanted = phoneKey(phone);
      const byPhone = candidates.filter((c) => phoneKey(c.phone) === wanted);
      if (byPhone.length === 1) return { party: byPhone[0] };
      if (byPhone.length > 1) return { error: 'More than one {party} has this name and phone.' };
      // A different phone: the same name for another party, unless the only match has no phone saved.
      const noPhone = candidates.filter((c) => !c.phone);
      return candidates.length === 1 && noPhone.length === 1 ? { party: noPhone[0] } : {};
    }
    if (candidates.length > 1) return { error: 'More than one {party} has this name: add their phone to pick one.' };
    return { party: candidates[0] };
  }

  /** Takes each line's stock from the running balance; a message when there is not enough. */
  private takeStock(stock: Map<string, Prisma.Decimal>, items: ImportItem[]): string | null {
    const next = new Map(stock);
    for (const item of items) {
      const have = next.get(item.product.id) ?? item.product.inventory!.quantity;
      const need = new Prisma.Decimal(item.quantity).times(item.product.piecesPerUnit ?? 1);
      if (have.lt(need)) {
        const shown = have.div(item.product.piecesPerUnit ?? 1).toDecimalPlaces(3);
        return `Row ${item.row}: not enough stock of ${item.product.name} (${shown.toString()} left by this date in the import).`;
      }
      next.set(item.product.id, have.minus(need));
    }
    for (const [id, quantity] of next) stock.set(id, quantity);
    return null;
  }

  private async loadProducts(businessId: string, records: BillImportRecord[]) {
    const skus = [...new Set(records.flatMap((bill) => bill.lines.flatMap((l) => (l.sku ? [l.sku.trim().toUpperCase()] : []))))];
    const rows = await this.prisma.product.findMany({ where: { businessId, sku: { in: skus } }, select: importProductSelect });
    return new Map<string, ImportProduct>(rows.map((p) => [p.sku, p]));
  }

  /** The shop's finishes and sections by name, read only when a bill has an aluminium line. */
  private async loadAluminium(businessId: string, records: BillImportRecord[]): Promise<AluminiumByName> {
    const finishes: AluminiumByName['finishes'] = new Map();
    if (!records.some((bill) => bill.lines.some((line) => line.finish !== undefined))) return { finishes };
    const names = new Map((await this.prisma.aluminiumFinish.findMany({ where: { businessId } })).map((finish) => [finish.id, finish.name]));
    const rows: ImportProduct[] = await this.prisma.product.findMany({ where: { businessId, finishId: { not: null } }, select: importProductSelect });
    for (const product of rows) if (isFinishStock(product)) finishes.set(aluminiumNameKey(names.get(product.finishId!)!), { name: names.get(product.finishId!)!, product, sections: new Map() });
    for (const product of rows) if (product.section) finishes.get(aluminiumNameKey(names.get(product.finishId!)!))?.sections.set(aluminiumNameKey(product.section), { id: product.id, status: product.status });
    return { finishes };
  }

  /** An aluminium line with its finish and sections found by name; adds what is wrong to `errors` and returns null. */
  private aluminiumItem(aluminium: AluminiumByName, line: BillImportLine, errors: string[], buying: boolean): Omit<ImportItem, 'price'> | null {
    const finish = aluminium.finishes.get(aluminiumNameKey(line.finish!));
    if (!finish) {
      errors.push(`Row ${line.row}: no finish called ${line.finish}. Add it on the Aluminium page first.`);
      return null;
    }
    const before = errors.length;
    if (finish.product.status !== ProductStatus.ACTIVE) errors.push(`Row ${line.row}: ${finish.name} is inactive.`);
    if (line.bundles && !buying) errors.push(`Row ${line.row}: only a purchase can have bundles.`);
    const find = (rows: readonly BillImportSection[]) => rows.flatMap((row): SectionInput[] => {
      const section = finish.sections.get(aluminiumNameKey(row.section));
      if (!section) errors.push(`Row ${row.row}: no section called ${row.section} in ${finish.name}. Import it with the sections file first.`);
      else if (section.status !== ProductStatus.ACTIVE) errors.push(`Row ${row.row}: ${row.section} in ${finish.name} is inactive.`);
      else return [{ productId: section.id, pieces: row.pieces, feet: row.feet, lengthFeet: row.lengthFeet }];
      return [];
    });
    const sections = line.bundles ? { bundles: line.bundles.map((bundle) => ({ kg: bundle.kg, sections: find(bundle.sections) })) } : { sections: find(line.sections ?? []) };
    return errors.length > before ? null : { product: finish.product, quantity: line.quantity, row: line.row, ...sections };
  }

  private async loadParties(kind: BillKind, businessId: string, records: BillImportRecord[]) {
    const names = [...new Set(records.flatMap((bill) => (bill.party?.trim() ? [bill.party.trim()] : [])))];
    const byName = new Map<string, Party[]>();
    if (!names.length) return byName;
    const where = { businessId, OR: names.map((name) => ({ name: { equals: name, mode: 'insensitive' as const } })) };
    const select = { id: true, name: true, phone: true, status: true };
    const rows: Party[] =
      kind === 'sale'
        ? await this.prisma.customer.findMany({ where: { ...where, isWalkIn: null }, select })
        : await this.prisma.supplier.findMany({ where, select });
    for (const party of rows) byName.set(nameKey(party.name), [...(byName.get(nameKey(party.name)) ?? []), party]);
    return byName;
  }

  private async logImport(userId: string, businessId: string, action: string, entityType: string, noun: string, results: ImportRecordResult[]) {
    const count = (status: ImportRecordResult['status']) => results.filter((r) => r.status === status).length;
    const created = count('created');
    if (!created) return;
    const skipped = count('exists');
    const failed = count('error');
    const summary = [`${created} ${noun} imported`, skipped ? `${skipped} already there` : '', failed ? `${failed} failed` : ''].filter(Boolean).join(', ');
    await recordActivity(this.prisma, { businessId, actorId: userId, action, entityType, entityId: `import_${Date.now().toString(36)}`, summary });
  }
}
