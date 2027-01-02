import { createHash, randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { BadRequestException } from '@nestjs/common';
import yauzl from 'yauzl';
import { BACKUP_FORMAT, BACKUP_TABLES, BACKUP_VERSION, DEFAULT_PIECE_LENGTH_FEET, finishStockId, finishStockName, finishStockSku, SECTION_UNIT, type BackupBusiness, type BackupManifest, type BackupTable } from '@invento/shared';
import { TABLE_SPECS, type TableSpec } from './backup-tables.js';

export type Row = Record<string, unknown>;
export type FileMeta = { id: string; kind: string; name: string; mimeType: string; originalType?: string };

export const ENTRY = {
  manifest: 'manifest.json',
  business: 'data/business.json',
  users: 'data/users.jsonl',
  table: (table: BackupTable) => `data/${table}.jsonl`,
  file: (id: string, part: 'original' | 'thumbnail' | 'metadata.json') => `files/${id}/${part}`,
} as const;

const MB = 1024 * 1024;
export const LIMITS = {
  /** Image or attachment bytes (the upload limit is 10 MB; processed files are smaller). */
  fileEntry: 12 * MB,
  smallEntry: 256 * 1024,
  dataEntry: 512 * MB,
};

const FILE_ENTRY = /^files\/([a-f0-9]{64})\/(original|thumbnail|metadata\.json)$/;
const DATA_ENTRIES = new Set<string>([ENTRY.manifest, ENTRY.business, ENTRY.users, ...BACKUP_TABLES.map(ENTRY.table)]);

/** A problem with an uploaded file, worded for the person who chose it. */
export class BackupFileError extends BadRequestException {}
const fail = (message: string): never => {
  throw new BackupFileError(message);
};
export const NOT_A_BACKUP = 'This is not an Invento backup file. Choose the .zip file made by "Download full backup".';

export type ParsedBackup = {
  manifest: BackupManifest;
  business: BackupBusiness;
  users: Row[];
  tables: Record<BackupTable, Row[]>;
  files: Map<string, FileMeta>;
  warnings: string[];
};

// ---------------------------------------------------------------- reading the zip

function nextEntry(zip: yauzl.ZipFile): Promise<yauzl.Entry | null> {
  return new Promise((resolve, reject) => {
    const done = () => {
      zip.off('entry', onEntry);
      zip.off('end', onEnd);
      zip.off('error', onError);
    };
    const onEntry = (entry: yauzl.Entry) => (done(), resolve(entry));
    const onEnd = () => (done(), resolve(null));
    const onError = (error: Error) => (done(), reject(error));
    zip.on('entry', onEntry);
    zip.on('end', onEnd);
    zip.on('error', onError);
    zip.readEntry();
  });
}

async function readAll(stream: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      stream.destroy();
      fail('A part of this backup is larger than allowed.');
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

class VisitError extends Error {
  constructor(readonly cause: unknown) {
    super('visit failed');
  }
}

/** Opens a backup and visits every entry, checking each name, size and (once the manifest is known) hash. */
async function eachEntry(path: string, maxTotalBytes: number, visit: (name: string, data: Buffer) => Promise<void> | void) {
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(path, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true, decodeStrings: true, autoClose: false });
  } catch {
    return fail(NOT_A_BACKUP);
  }
  try {
    const seen = new Set<string>();
    let total = 0;
    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      const name = entry.fileName;
      const isFile = FILE_ENTRY.exec(name);
      if (!isFile && !DATA_ENTRIES.has(name)) fail(NOT_A_BACKUP);
      if (seen.has(name)) fail(NOT_A_BACKUP);
      seen.add(name);
      const limit = isFile ? (isFile[2] === 'metadata.json' ? LIMITS.smallEntry : LIMITS.fileEntry) : name.startsWith('data/') && name !== ENTRY.business ? LIMITS.dataEntry : LIMITS.smallEntry;
      // Declared sizes are enforced by yauzl (validateEntrySizes), so these caps also stop zip bombs.
      if (entry.uncompressedSize > limit) fail('A part of this backup is larger than allowed.');
      total += entry.uncompressedSize;
      if (total > maxTotalBytes) fail('This backup is larger than this server accepts.');
      const data = await readAll(await zip.openReadStreamPromise(entry), limit);
      try {
        await visit(name, data);
      } catch (error) {
        // Not a problem with the file (a full disk, a database error): pass it on unchanged.
        throw new VisitError(error);
      }
    }
  } catch (error) {
    if (error instanceof VisitError) throw error.cause;
    if (error instanceof BadRequestException) throw error;
    fail(`This backup file is damaged and cannot be read. ${error instanceof Error ? error.message : ''}`.trim());
  } finally {
    zip.close();
  }
}

function parseJson(data: Buffer, what: string): unknown {
  try {
    return JSON.parse(data.toString('utf8'));
  } catch {
    return fail(`The ${what} in this backup is damaged.`);
  }
}

function parseLines(data: Buffer, what: string): Row[] {
  const rows: Row[] = [];
  for (const line of data.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    const row = (() => {
      try {
        return JSON.parse(line);
      } catch {
        return fail(`The ${what} in this backup are damaged.`);
      }
    })();
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail(`The ${what} in this backup are damaged.`);
    rows.push(row as Row);
  }
  return rows;
}

/** Older backup versions are brought up to the current layout here, one step per version. */
const UPGRADES: Record<number, (backup: ParsedBackup) => void> = {
  // 1 → 2: aluminium finishes and piece counts were added. A missing table reads as empty and missing columns as null, so nothing needs rewriting.
  1: () => undefined,
  // 2 → 3: aluminium is weighed per finish. As in the migration aluminium_per_finish: each finish gets its own KG product
  // with the kg of its sections, and a section's stock becomes feet (pieces × 16). Bills stay as they were.
  2: ({ tables, manifest: { counts } }) => {
    for (const finish of tables.aluminiumFinishes) {
      // The rows added here are not in the file, so its own counts must allow for them.
      if (counts.products !== undefined) counts.products += 1;
      if (counts.inventories !== undefined) counts.inventories += 1;
      const sections = tables.products.filter((product) => product.finishId === finish.id && product.section);
      const ids = new Set(sections.map((product) => product.id));
      const stock = tables.inventories.filter((row) => ids.has(row.productId));
      const highest = (key: string) => sections.reduce((most, product) => Math.max(most, Number(product[key] ?? 0)), 0).toFixed(2);
      const id = finishStockId(String(finish.id));
      const name = String(finish.name);
      const sku = finishStockSku(name, new Set(tables.products.map((product) => String(product.sku))));
      const at = { createdAt: finish.createdAt, updatedAt: finish.updatedAt };
      tables.products.push({ id, name: finishStockName(name), sku, category: 'Aluminium', unit: 'KG', gstRate: highest('gstRate'), hsnCode: sections.find((product) => product.hsnCode)?.hsnCode ?? null, purchasePrice: highest('purchasePrice'), sellingPrice: finish.sellingRate, minimumStock: '0', images: [], sellingOptions: [], revision: 1, finishId: finish.id, usesFinishRate: true, status: finish.status, ...at });
      tables.inventories.push({ id: `inv_${id}`, productId: id, quantity: stock.reduce((sum, row) => sum + Number(row.quantity ?? 0), 0).toFixed(3), ...at });
      for (const row of stock) Object.assign(row, { quantity: String(Number(row.pieceCount ?? 0) * DEFAULT_PIECE_LENGTH_FEET), pieceCount: null });
      for (const row of tables.inventoryTransactions.filter((entry) => ids.has(entry.productId))) Object.assign(row, { quantity: String(Number(row.pieceCount ?? 0) * DEFAULT_PIECE_LENGTH_FEET), balanceAfter: String(Number(row.pieceBalanceAfter ?? 0) * DEFAULT_PIECE_LENGTH_FEET), pieceCount: null, pieceBalanceAfter: null });
      for (const product of sections) Object.assign(product, { unit: SECTION_UNIT, pieceLengthFeet: String(DEFAULT_PIECE_LENGTH_FEET), usesFinishRate: false, minimumStock: '0' });
    }
  },
};

function checkManifest(value: unknown): BackupManifest {
  const manifest = value as BackupManifest;
  if (!manifest || manifest.format !== BACKUP_FORMAT || !Number.isInteger(manifest.version) || manifest.version < 1) fail(NOT_A_BACKUP);
  if (manifest.version > BACKUP_VERSION) fail('This backup was made by a newer version of Invento. Update the app or server, then try again.');
  if (!manifest.sha256 || typeof manifest.sha256 !== 'object' || !manifest.counts || typeof manifest.counts !== 'object') fail(NOT_A_BACKUP);
  return manifest;
}

function checkBusiness(value: unknown): BackupBusiness {
  const b = value as BackupBusiness;
  const text = (v: unknown, optional = true) => (optional && v === null) || (typeof v === 'string' && v.length <= 500);
  if (!b || !text(b.name, false) || !b.name.trim() || !text(b.slug, false) || !text(b.email) || !text(b.phone) || !text(b.address) || !text(b.gstin) || !text(b.stateCode) || !text(b.invoicePrefix, false) || !text(b.purchasePrefix, false) || typeof b.membersCanViewPurchasePrice !== 'boolean') fail('The shop details in this backup are damaged.');
  return b;
}

/**
 * Reads and checks a whole backup without keeping the file bytes: every hash
 * against the manifest, every record against its table, and every link
 * between records. Throws a BackupFileError worded for people.
 */
export async function readBackup(path: string, maxTotalBytes: number): Promise<ParsedBackup> {
  const data = new Map<string, Buffer>();
  const hashes = new Map<string, string>();
  const fileParts = new Map<string, Set<string>>();
  const metadata = new Map<string, FileMeta>();
  await eachEntry(path, maxTotalBytes, (name, bytes) => {
    hashes.set(name, sha256(bytes));
    const file = FILE_ENTRY.exec(name);
    if (!file) return void data.set(name, bytes);
    fileParts.set(file[1], (fileParts.get(file[1]) ?? new Set()).add(file[2]));
    if (file[2] === 'metadata.json') metadata.set(file[1], parseJson(bytes, 'file list') as FileMeta);
  });

  const manifestBytes = data.get(ENTRY.manifest) ?? fail(NOT_A_BACKUP);
  const manifest = checkManifest(parseJson(manifestBytes, 'summary'));
  for (const [name, hash] of hashes) {
    if (name === ENTRY.manifest) continue;
    if (manifest.sha256[name] !== hash) fail('This backup file was changed or damaged after it was made, so it cannot be restored safely.');
  }
  for (const name of Object.keys(manifest.sha256)) if (!hashes.has(name)) fail('This backup file is incomplete: some parts are missing.');

  const business = checkBusiness(parseJson(data.get(ENTRY.business) ?? fail(NOT_A_BACKUP), 'shop details'));
  const tables = Object.fromEntries(BACKUP_TABLES.map((t) => [t, data.has(ENTRY.table(t)) ? parseLines(data.get(ENTRY.table(t))!, t) : []])) as Record<BackupTable, Row[]>;
  const users = data.has(ENTRY.users) ? parseLines(data.get(ENTRY.users)!, 'people') : [];

  const files = new Map<string, FileMeta>();
  for (const [id, parts] of fileParts) {
    const meta = metadata.get(id);
    if (parts.size !== 3 || !meta || meta.id !== id) fail('This backup file is incomplete: an image is missing some of its parts.');
    files.set(id, meta!);
  }

  const backup: ParsedBackup = { manifest, business, users, tables, files, warnings: [] };
  for (let version = manifest.version; version < BACKUP_VERSION; version++) UPGRADES[version]?.(backup);
  backup.warnings.push(...checkRecords(backup));
  return backup;
}

/** Calls `onFile` once per image or attachment in the backup, with its bytes. The backup must have passed readBackup. */
export async function eachBackupFile(path: string, maxTotalBytes: number, onFile: (meta: FileMeta, original: Buffer, thumbnail: Buffer) => Promise<void>) {
  const pending = new Map<string, { original?: Buffer; thumbnail?: Buffer; meta?: FileMeta }>();
  await eachEntry(path, maxTotalBytes, async (name, bytes) => {
    const file = FILE_ENTRY.exec(name);
    if (!file) return;
    const parts = pending.get(file[1]) ?? {};
    if (file[2] === 'metadata.json') parts.meta = parseJson(bytes, 'file list') as FileMeta;
    else parts[file[2] as 'original' | 'thumbnail'] = bytes;
    pending.set(file[1], parts);
    if (parts.meta && parts.original && parts.thumbnail) {
      pending.delete(file[1]);
      await onFile(parts.meta, parts.original, parts.thumbnail);
    }
  });
}

// ---------------------------------------------------------------- checking records

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

/**
 * Checks every record: known columns only (others are dropped, with a
 * warning), unique ids, and every link pointing at a record of this backup.
 * Throws when the backup cannot be restored; returns warnings otherwise.
 */
export function checkRecords(backup: Pick<ParsedBackup, 'manifest' | 'tables' | 'files'>): string[] {
  const warnings = new Set<string>();
  const ids = new Map<BackupTable, Set<string>>();
  for (const spec of TABLE_SPECS) {
    const rows = backup.tables[spec.table];
    const expected = backup.manifest.counts[spec.table];
    if (expected !== undefined && expected !== rows.length) fail('This backup file is incomplete: some records are missing.');
    const allowed = new Set(spec.columns);
    const own = new Set<string>();
    for (const row of rows) {
      for (const key of Object.keys(row)) {
        if (!allowed.has(key)) {
          delete row[key];
          if (key !== 'businessId') warnings.add(`Some details (${spec.table}.${key}) are not used by this server and were left out.`);
        }
      }
      if (spec.hasId) {
        if (!isId(row.id) || own.has(row.id)) fail(`The ${spec.table} in this backup are damaged (a record has a missing or repeated id).`);
        own.add(row.id as string);
      }
    }
    ids.set(spec.table, own);
  }
  for (const spec of TABLE_SPECS) {
    for (const row of backup.tables[spec.table]) {
      for (const ref of spec.refs) {
        const value = row[ref.field];
        if (value === null || value === undefined) {
          if (!ref.optional) fail(`The ${spec.table} in this backup are damaged (${ref.field} is missing).`);
          continue;
        }
        if (ref.table === 'user') {
          if (!isId(value)) fail(`The ${spec.table} in this backup are damaged.`);
        } else if (!ids.get(ref.table)!.has(value as string)) {
          fail(`The ${spec.table} in this backup point at ${ref.table} that are not in the file.`);
        }
      }
      for (const list of spec.idLists ?? []) {
        const value = row[list.field];
        if (value !== undefined && (!Array.isArray(value) || !value.every((v) => typeof v === 'string'))) fail(`The ${spec.table} in this backup are damaged.`);
      }
    }
  }
  if (backup.tables.customers.filter((c) => c.isWalkIn === true).length > 1) fail('The customers in this backup are damaged (more than one walk-in customer).');
  const missing = backup.manifest.missingFiles?.length ?? 0;
  if (missing) warnings.add(`${missing} image${missing === 1 ? ' was' : 's were'} missing on the server when this backup was made; ${missing === 1 ? 'it' : 'they'} will show as blank.`);
  return [...warnings];
}

// ---------------------------------------------------------------- remapping ids

/** A new id in the shape Prisma's cuid() makes, so restored records look like any other. */
export const newId = () => `c${randomBytes(12).toString('hex')}`;

export type RemapContext = {
  businessId: string;
  /** Every user link (who created, cancelled, edited) becomes this person: users are accounts, not shop data. */
  userId: string;
  /** The walk-in customer the target shop already has; the backup's walk-in becomes it. */
  walkInId: string | null;
};

/**
 * Gives every record a new id and rewrites every link to match, so a backup
 * can be restored next to its own original on the same server. Returns the
 * rows to insert per table and the backup's walk-in customer, kept apart
 * because it updates the target's walk-in instead of being inserted.
 */
export function remapRecords(tables: Record<BackupTable, Row[]>, context: RemapContext) {
  const maps = new Map<BackupTable, Map<string, string>>();
  const anyId = new Map<string, string>();
  let walkIn: Row | null = null;
  for (const spec of TABLE_SPECS) {
    const map = new Map<string, string>();
    if (spec.hasId)
      for (const row of tables[spec.table]) {
        const isWalkIn = spec.table === 'customers' && row.isWalkIn === true && context.walkInId;
        const id = isWalkIn ? context.walkInId! : newId();
        map.set(row.id as string, id);
        anyId.set(row.id as string, id);
      }
    maps.set(spec.table, map);
  }
  const out = {} as Record<BackupTable, Row[]>;
  for (const spec of TABLE_SPECS) {
    out[spec.table] = [];
    for (const source of tables[spec.table]) {
      const row: Row = { ...source, businessId: context.businessId };
      if (!ownsBusinessColumn(spec)) delete row.businessId;
      if (spec.hasId) row.id = maps.get(spec.table)!.get(source.id as string);
      for (const ref of spec.refs) {
        const value = source[ref.field];
        if (value === null || value === undefined) continue;
        row[ref.field] = ref.table === 'user' ? context.userId : maps.get(ref.table)!.get(value as string);
      }
      for (const list of spec.idLists ?? []) {
        const value = source[list.field];
        if (Array.isArray(value)) row[list.field] = value.flatMap((v) => maps.get(list.table)!.get(v) ?? []);
      }
      if (spec.table === 'purchaseItems' && Array.isArray(source.bundles))
        row.bundles = (source.bundles as { sections?: { productId: string }[] }[]).map((bundle) => ({ ...bundle, sections: (bundle.sections ?? []).map((entry) => ({ ...entry, productId: maps.get('products')!.get(entry.productId) ?? entry.productId })) }));
      // Settings lines name the shop itself; others name a record of the backup.
      if (spec.table === 'activityLogs' && typeof source.entityId === 'string') row.entityId = source.entityType === 'settings' ? context.businessId : (anyId.get(source.entityId) ?? source.entityId);
      if (spec.table === 'customers' && source.isWalkIn === true && context.walkInId) {
        walkIn = row;
        continue;
      }
      // A second walk-in cannot exist in the target (unique per shop); restore it as a regular customer.
      if (spec.table === 'customers' && row.isWalkIn !== true) row.isWalkIn = null;
      out[spec.table].push(row);
    }
  }
  return { tables: out, walkIn, ids: anyId };
}

/** Item, return-item and their section tables have no businessId column: they belong to the shop through their bill. */
function ownsBusinessColumn(spec: TableSpec) {
  return !/^(?:sale|purchase)(?:Return)?Item(?:s|Sections)$/.test(spec.table);
}
