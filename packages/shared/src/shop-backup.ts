// A whole shop in one .zip file: every record and every image, so it can be
// restored as an identical new shop on any Invento server. Only the shop's
// owner can make or restore one. See docs/features/shop-backup/README.md.

export const BACKUP_FORMAT = 'invento-shop-backup';
/** Raised whenever the file layout changes; the server upgrades older files and refuses newer ones. */
export const BACKUP_VERSION = 3;
export const BACKUP_MIME_TYPE = 'application/zip';

/** The record tables in a backup, in the order they are restored (parents first). */
export const BACKUP_TABLES = [
  'documentCounters',
  'aluminiumFinishes',
  'products',
  'inventories',
  'inventoryTransactions',
  'suppliers',
  'customers',
  'purchases',
  'purchaseItems',
  'purchaseItemSections',
  'purchaseReturns',
  'purchaseReturnItems',
  'purchaseReturnItemSections',
  'sales',
  'saleItems',
  'saleItemSections',
  'saleReturns',
  'saleReturnItems',
  'saleReturnItemSections',
  'transactionPayments',
  'productAliases',
  'activityLogs',
] as const;
export type BackupTable = (typeof BACKUP_TABLES)[number];

/** Shop settings carried in data/business.json. */
export type BackupBusiness = {
  name: string;
  slug: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  gstin: string | null;
  stateCode: string | null;
  invoicePrefix: string;
  purchasePrefix: string;
  membersCanViewPurchasePrice: boolean;
};

export type BackupManifest = {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  shop: { name: string; slug: string };
  counts: Record<BackupTable, number> & { files: number };
  /** sha256 (hex) of every other entry in the zip, by entry name. */
  sha256: Record<string, string>;
  /** File references found in records whose bytes could not be read when exporting. */
  missingFiles: string[];
};

/** What an uploaded backup holds, shown before it is restored. */
export type BackupPreview = {
  importId: string;
  expiresAt: string;
  version: number;
  exportedAt: string;
  shop: BackupBusiness;
  counts: BackupManifest['counts'];
  warnings: string[];
};

export type BackupRestoreRequest =
  | { target: 'new'; name: string; slug: string }
  | { target: 'existing'; businessId: string };

export type BackupRestoreResult = { businessId: string; name: string; slug: string };

/** invento-<shop-id>-<yyyy-mm-dd>.zip */
export function backupFileName(slug: string, date: Date = new Date()): string {
  const safe = slug.replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'shop';
  return `invento-${safe}-${date.toISOString().slice(0, 10)}.zip`;
}

/** The counts people care about, in display order, for a preview card. */
export function backupSummary(counts: BackupManifest['counts']): { label: string; count: number }[] {
  return [
    { label: 'Products', count: counts.products },
    { label: 'Images & files', count: counts.files },
    { label: 'Customers', count: counts.customers },
    { label: 'Suppliers', count: counts.suppliers },
    { label: 'Sales', count: counts.sales },
    { label: 'Purchases', count: counts.purchases },
    { label: 'Returns', count: counts.saleReturns + counts.purchaseReturns },
    { label: 'Payments', count: counts.transactionPayments },
    { label: 'Stock movements', count: counts.inventoryTransactions },
    { label: 'Activity entries', count: counts.activityLogs },
  ];
}
