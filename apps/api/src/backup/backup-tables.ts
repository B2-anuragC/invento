import { Prisma } from '@prisma/client';
import { BACKUP_TABLES, type BackupTable } from '@invento/shared';

/** A link from one record to another record of the backup, or to a user account. */
type Ref = { field: string; table: BackupTable | 'user'; optional?: boolean };

export type TableSpec = {
  table: BackupTable;
  /** The Prisma delegate on the client (prisma[model]). */
  model: string;
  /** Columns a record may carry, from Prisma's own field list; anything else in a file is dropped. */
  columns: readonly string[];
  /** False only for document counters, which are keyed by business, series and year. */
  hasId: boolean;
  /** How rows of one business are found: by businessId, or through their parent record. */
  where: (businessId: string) => object;
  refs: Ref[];
  /** Columns holding a list of record ids (Supplier.productIds). */
  idLists?: { field: string; table: BackupTable }[];
};

const user = (field: string, optional = false): Ref => ({ field, table: 'user', optional });
const owned = (businessId: string) => ({ businessId });
const columns = (fields: Record<string, string>) => Object.values(fields).filter((f) => f !== 'businessId');

/**
 * Every table of a backup, in restore order (parents before children). The
 * same spec drives the export, the checks on an uploaded file and the restore,
 * so a table added here is carried by all three.
 */
export const TABLE_SPECS: TableSpec[] = [
  { table: 'documentCounters', model: 'documentCounter', columns: columns(Prisma.DocumentCounterScalarFieldEnum), hasId: false, where: owned, refs: [] },
  { table: 'aluminiumFinishes', model: 'aluminiumFinish', columns: columns(Prisma.AluminiumFinishScalarFieldEnum), hasId: true, where: owned, refs: [] },
  { table: 'products', model: 'product', columns: columns(Prisma.ProductScalarFieldEnum), hasId: true, where: owned, refs: [{ field: 'finishId', table: 'aluminiumFinishes', optional: true }] },
  { table: 'inventories', model: 'inventory', columns: columns(Prisma.InventoryScalarFieldEnum), hasId: true, where: owned, refs: [{ field: 'productId', table: 'products' }] },
  {
    table: 'inventoryTransactions',
    model: 'inventoryTransaction',
    columns: columns(Prisma.InventoryTransactionScalarFieldEnum),
    hasId: true,
    where: owned,
    refs: [{ field: 'productId', table: 'products' }, user('createdByUserId')],
  },
  {
    table: 'suppliers',
    model: 'supplier',
    columns: columns(Prisma.SupplierScalarFieldEnum),
    hasId: true,
    where: owned,
    refs: [],
    idLists: [{ field: 'productIds', table: 'products' }],
  },
  { table: 'customers', model: 'customer', columns: columns(Prisma.CustomerScalarFieldEnum), hasId: true, where: owned, refs: [] },
  {
    table: 'purchases',
    model: 'purchase',
    columns: columns(Prisma.PurchaseScalarFieldEnum),
    hasId: true,
    where: owned,
    refs: [{ field: 'supplierId', table: 'suppliers' }, user('createdByUserId'), user('cancelledByUserId', true), user('editedByUserId', true)],
  },
  {
    table: 'purchaseItems',
    model: 'purchaseItem',
    columns: columns(Prisma.PurchaseItemScalarFieldEnum),
    hasId: true,
    where: (businessId) => ({ purchase: { businessId } }),
    refs: [
      { field: 'purchaseId', table: 'purchases' },
      { field: 'productId', table: 'products' },
    ],
  },
  {
    table: 'purchaseItemSections',
    model: 'purchaseItemSection',
    columns: columns(Prisma.PurchaseItemSectionScalarFieldEnum),
    hasId: true,
    where: (businessId) => ({ purchaseItem: { purchase: { businessId } } }),
    refs: [
      { field: 'purchaseItemId', table: 'purchaseItems' },
      { field: 'productId', table: 'products' },
    ],
  },
  {
    table: 'purchaseReturns',
    model: 'purchaseReturn',
    columns: columns(Prisma.PurchaseReturnScalarFieldEnum),
    hasId: true,
    where: owned,
    refs: [{ field: 'purchaseId', table: 'purchases' }, user('createdByUserId')],
  },
  {
    table: 'purchaseReturnItems',
    model: 'purchaseReturnItem',
    columns: columns(Prisma.PurchaseReturnItemScalarFieldEnum),
    hasId: true,
    where: (businessId) => ({ purchaseReturn: { businessId } }),
    refs: [
      { field: 'returnId', table: 'purchaseReturns' },
      { field: 'purchaseItemId', table: 'purchaseItems' },
      { field: 'productId', table: 'products' },
    ],
  },
  {
    table: 'purchaseReturnItemSections',
    model: 'purchaseReturnItemSection',
    columns: columns(Prisma.PurchaseReturnItemSectionScalarFieldEnum),
    hasId: true,
    where: (businessId) => ({ returnItem: { purchaseReturn: { businessId } } }),
    refs: [
      { field: 'returnItemId', table: 'purchaseReturnItems' },
      { field: 'productId', table: 'products' },
    ],
  },
  {
    table: 'sales',
    model: 'sale',
    columns: columns(Prisma.SaleScalarFieldEnum),
    hasId: true,
    where: owned,
    refs: [{ field: 'customerId', table: 'customers' }, user('createdByUserId'), user('cancelledByUserId', true), user('editedByUserId', true)],
  },
  {
    table: 'saleItems',
    model: 'saleItem',
    columns: columns(Prisma.SaleItemScalarFieldEnum),
    hasId: true,
    where: (businessId) => ({ sale: { businessId } }),
    refs: [
      { field: 'saleId', table: 'sales' },
      { field: 'productId', table: 'products' },
    ],
  },
  {
    table: 'saleItemSections',
    model: 'saleItemSection',
    columns: columns(Prisma.SaleItemSectionScalarFieldEnum),
    hasId: true,
    where: (businessId) => ({ saleItem: { sale: { businessId } } }),
    refs: [
      { field: 'saleItemId', table: 'saleItems' },
      { field: 'productId', table: 'products' },
    ],
  },
  {
    table: 'saleReturns',
    model: 'saleReturn',
    columns: columns(Prisma.SaleReturnScalarFieldEnum),
    hasId: true,
    where: owned,
    refs: [{ field: 'saleId', table: 'sales' }, user('createdByUserId')],
  },
  {
    table: 'saleReturnItems',
    model: 'saleReturnItem',
    columns: columns(Prisma.SaleReturnItemScalarFieldEnum),
    hasId: true,
    where: (businessId) => ({ saleReturn: { businessId } }),
    refs: [
      { field: 'returnId', table: 'saleReturns' },
      { field: 'saleItemId', table: 'saleItems' },
      { field: 'productId', table: 'products' },
    ],
  },
  {
    table: 'saleReturnItemSections',
    model: 'saleReturnItemSection',
    columns: columns(Prisma.SaleReturnItemSectionScalarFieldEnum),
    hasId: true,
    where: (businessId) => ({ returnItem: { saleReturn: { businessId } } }),
    refs: [
      { field: 'returnItemId', table: 'saleReturnItems' },
      { field: 'productId', table: 'products' },
    ],
  },
  {
    table: 'transactionPayments',
    model: 'transactionPayment',
    columns: columns(Prisma.TransactionPaymentScalarFieldEnum),
    hasId: true,
    where: owned,
    refs: [{ field: 'saleId', table: 'sales', optional: true }, { field: 'purchaseId', table: 'purchases', optional: true }, user('createdByUserId')],
  },
  {
    table: 'productAliases',
    model: 'productAlias',
    columns: columns(Prisma.ProductAliasScalarFieldEnum),
    hasId: true,
    where: owned,
    refs: [{ field: 'productId', table: 'products' }, user('createdById')],
  },
  { table: 'activityLogs', model: 'activityLog', columns: columns(Prisma.ActivityLogScalarFieldEnum), hasId: true, where: owned, refs: [user('actorId')] },
];

// The shared table list (what clients show) and this spec must never drift apart.
if (TABLE_SPECS.map((s) => s.table).join() !== BACKUP_TABLES.join()) throw new Error('TABLE_SPECS must list BACKUP_TABLES in the same order.');

/** Every /files/<hash>/<variant> reference inside a record (image columns, image lists, attachments). */
export function fileReferences(record: unknown): string[] {
  const found = new Set<string>();
  for (const match of JSON.stringify(record ?? null).matchAll(/\/files\/([a-f0-9]{64})\/(?:original|thumbnail)/g)) found.add(match[1]);
  return [...found];
}

/** The columns that can hold file references, for the file list an export needs before it streams the records. */
export const FILE_COLUMNS: { model: string; select: Record<string, true> }[] = [
  { model: 'product', select: { images: true, imageOriginal: true, imageThumbnail: true } },
  { model: 'customer', select: { imageOriginal: true, imageThumbnail: true } },
  { model: 'sale', select: { referenceImage: true } },
  { model: 'purchase', select: { attachment: true } },
];
