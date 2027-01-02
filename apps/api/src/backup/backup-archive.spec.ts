import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yazl from 'yazl';
import { BACKUP_FORMAT, BACKUP_TABLES, BACKUP_VERSION } from '@invento/shared';
import { checkRecords, eachBackupFile, ENTRY, readBackup, remapRecords, type Row } from './backup-archive.js';
import { fileReferences } from './backup-tables.js';

const HASH = 'a'.repeat(64);
const business = { name: 'Asha Stores', slug: 'asha-stores', email: null, phone: null, address: null, gstin: null, stateCode: null, invoicePrefix: 'INV', purchasePrefix: 'PUR', membersCanViewPurchasePrice: true };

function sampleTables(): Record<string, Row[]> {
  const tables = Object.fromEntries(BACKUP_TABLES.map((t) => [t, [] as Row[]]));
  tables.products = [{ id: 'p1', businessId: 'old-shop', name: 'Rice', sku: 'RICE', imageOriginal: `/files/${HASH}/original` }];
  tables.suppliers = [{ id: 's1', name: 'Sharma', productIds: ['p1', 'gone'] }];
  tables.customers = [
    { id: 'walkin_old', name: 'Walk-in', isWalkIn: true },
    { id: 'c1', name: 'Ravi', isWalkIn: null },
  ];
  tables.sales = [{ id: 'sa1', customerId: 'walkin_old', createdByUserId: 'u-old', cancelledByUserId: null, documentNumber: 'INV/2026-27/0001' }];
  tables.saleItems = [{ id: 'si1', saleId: 'sa1', productId: 'p1' }];
  tables.transactionPayments = [{ id: 'tp1', saleId: 'sa1', purchaseId: null, createdByUserId: 'u-old' }];
  tables.activityLogs = [
    { id: 'a1', actorId: 'u-old', entityType: 'sale', entityId: 'sa1' },
    { id: 'a2', actorId: 'u-old', entityType: 'settings', entityId: 'old-shop' },
  ];
  return tables;
}

type Entries = Record<string, Buffer | string>;
function backupEntries(tables = sampleTables(), manifestPatch: Record<string, unknown> = {}): Entries {
  const entries: Entries = { [ENTRY.business]: JSON.stringify(business) };
  for (const t of BACKUP_TABLES) entries[ENTRY.table(t)] = tables[t].map((r) => JSON.stringify(r)).join('\n');
  entries[ENTRY.file(HASH, 'metadata.json')] = JSON.stringify({ id: HASH, kind: 'product', name: 'rice.webp', mimeType: 'image/webp' });
  entries[ENTRY.file(HASH, 'original')] = Buffer.from('original-bytes');
  entries[ENTRY.file(HASH, 'thumbnail')] = Buffer.from('thumb-bytes');
  const sha256 = Object.fromEntries(Object.entries(entries).map(([name, data]) => [name, createHash('sha256').update(data).digest('hex')]));
  const counts = { ...Object.fromEntries(BACKUP_TABLES.map((t) => [t, tables[t].length])), files: 1 };
  entries[ENTRY.manifest] = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: '2026-12-01T10:00:00.000Z', shop: { name: business.name, slug: business.slug }, counts, sha256, missingFiles: [], ...manifestPatch });
  return entries;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'backup-spec-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function zipFile(entries: Entries): Promise<string> {
  const zip = new yazl.ZipFile();
  for (const [name, data] of Object.entries(entries)) zip.addBuffer(Buffer.from(data), name);
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  const path = join(dir, `b-${Math.random().toString(36).slice(2)}.zip`);
  await writeFile(path, Buffer.concat(chunks));
  return path;
}

const BIG = 1024 * 1024 * 1024;

describe('readBackup', () => {
  it('reads a valid backup, dropping businessId (BAK-01)', async () => {
    const backup = await readBackup(await zipFile(backupEntries()), BIG);
    expect(backup.business.name).toBe('Asha Stores');
    expect(backup.tables.products[0]).toMatchObject({ id: 'p1', sku: 'RICE' });
    expect(backup.tables.products[0].businessId).toBeUndefined();
    expect([...backup.files.keys()]).toEqual([HASH]);
    expect(backup.warnings).toEqual([]);
  });

  it('restores a version 1 backup, made before aluminium finishes (BAK-01b)', async () => {
    const entries = backupEntries();
    const manifest = JSON.parse(String(entries[ENTRY.manifest]));
    const name = ENTRY.table('aluminiumFinishes');
    delete entries[name];
    delete manifest.sha256[name];
    delete manifest.counts.aluminiumFinishes;
    entries[ENTRY.manifest] = JSON.stringify({ ...manifest, version: 1 });
    const backup = await readBackup(await zipFile(entries), BIG);
    expect(backup.tables.aluminiumFinishes).toEqual([]);
    expect(backup.tables.products).toHaveLength(1);
    expect(backup.warnings).toEqual([]);
  });

  it('turns a version 2 shop into kg per finish and sections in feet (BAK-01b)', async () => {
    const entries = backupEntries();
    const manifest = JSON.parse(String(entries[ENTRY.manifest]));
    const at = '2026-12-31T00:00:00.000Z';
    const put = (table: Parameters<typeof ENTRY.table>[0], rows: object[]) => {
      const text = rows.map((row) => JSON.stringify(row)).join('\n');
      entries[ENTRY.table(table)] = text;
      manifest.sha256[ENTRY.table(table)] = createHash('sha256').update(text).digest('hex');
      manifest.counts[table] = rows.length;
    };
    const section = (id: string, name: string, gstRate: string) => ({ id, name, sku: id.toUpperCase(), unit: 'KG', gstRate, purchasePrice: '240', sellingPrice: '280', minimumStock: '5', finishId: 'f1', section: name, usesFinishRate: true, status: 'ACTIVE', createdAt: at, updatedAt: at });
    const old = String(entries[ENTRY.table('products')]).split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const oldStock = String(entries[ENTRY.table('inventories')]).split('\n').filter(Boolean).map((line) => JSON.parse(line));
    put('aluminiumFinishes', [{ id: 'f1', name: 'Silver', sellingRate: '280', sortOrder: 0, status: 'ACTIVE', revision: 1, createdAt: at, updatedAt: at }]);
    put('products', [...old, section('s1', 'Rail', '0'), section('s2', 'Top', '18')]);
    put('inventories', [...oldStock, { id: 'i1', productId: 's1', quantity: '40.5', pieceCount: 6, createdAt: at, updatedAt: at }, { id: 'i2', productId: 's2', quantity: '10', pieceCount: null, createdAt: at, updatedAt: at }]);
    put('inventoryTransactions', [{ id: 't1', productId: 's1', type: 'SALE', quantity: '-3.5', balanceAfter: '40.5', pieceCount: -1, pieceBalanceAfter: 6, createdByUserId: 'u1', createdAt: at }]);
    entries[ENTRY.manifest] = JSON.stringify({ ...manifest, version: 2 });
    const { tables, warnings } = await readBackup(await zipFile(entries), BIG);
    expect(warnings).toEqual([]);
    const own = tables.products.find((product) => product.finishId === 'f1' && !product.section)!;
    expect(own).toMatchObject({ name: 'Aluminium Silver', unit: 'KG', gstRate: '18.00', purchasePrice: '240.00', sellingPrice: '280', usesFinishRate: true });
    const stock = (id: unknown) => tables.inventories.find((row) => row.productId === id)?.quantity;
    expect([stock(own.id), stock('s1'), stock('s2')]).toEqual(['50.500', '96', '0']);
    expect(tables.inventoryTransactions.find((row) => row.id === 't1')).toMatchObject({ quantity: '-16', balanceAfter: '96', pieceCount: null });
    expect(tables.products.find((product) => product.id === 's1')).toMatchObject({ unit: 'FOOT', pieceLengthFeet: '16', usesFinishRate: false });
  });

  it('refuses a file that is not a zip, or a zip that is not a backup (BAK-02)', async () => {
    const notZip = join(dir, 'x.zip');
    await writeFile(notZip, 'hello');
    await expect(readBackup(notZip, BIG)).rejects.toThrow('not an Invento backup');
    await expect(readBackup(await zipFile({ 'photo.jpg': 'x' }), BIG)).rejects.toThrow('not an Invento backup');
    await expect(readBackup(await zipFile({ ...backupEntries(), [`files/${HASH}/run.sh`]: 'x' }), BIG)).rejects.toThrow('not an Invento backup');
  });

  it('refuses a changed file, a newer version and an oversized backup (BAK-03)', async () => {
    const tampered = backupEntries();
    tampered[ENTRY.table('products')] = JSON.stringify({ id: 'p1', name: 'Rice', sku: 'CHEAP' });
    await expect(readBackup(await zipFile(tampered), BIG)).rejects.toThrow('changed or damaged');
    await expect(readBackup(await zipFile(backupEntries(undefined, { version: BACKUP_VERSION + 1 })), BIG)).rejects.toThrow('newer version');
    await expect(readBackup(await zipFile(backupEntries()), 100)).rejects.toThrow('larger than this server accepts');
  });

  it('refuses records that point at records missing from the file (BAK-04)', async () => {
    const tables = sampleTables();
    tables.saleItems = [{ id: 'si1', saleId: 'sa1', productId: 'nope' }];
    await expect(readBackup(await zipFile(backupEntries(tables)), BIG)).rejects.toThrow('point at products');
  });

  it('hands every file over with its bytes (BAK-05)', async () => {
    const seen: string[] = [];
    await eachBackupFile(await zipFile(backupEntries()), BIG, async (meta, original, thumbnail) => {
      seen.push(`${meta.name}:${original}:${thumbnail}`);
    });
    expect(seen).toEqual(['rice.webp:original-bytes:thumb-bytes']);
  });
});

describe('checkRecords', () => {
  const manifest = (tables: Record<string, Row[]>) => ({ counts: Object.fromEntries(Object.entries(tables).map(([t, r]) => [t, r.length])) as Record<string, number>, missingFiles: ['/files/x/original'] });
  it('drops unknown columns with a warning and notes missing files (BAK-06)', () => {
    const tables = sampleTables();
    tables.products[0].colour = 'red';
    const warnings = checkRecords({ manifest: manifest(tables) as never, tables: tables as never, files: new Map() });
    expect(tables.products[0].colour).toBeUndefined();
    expect(warnings.join(' ')).toContain('products.colour');
    expect(warnings.join(' ')).toContain('1 image was missing');
  });
  it('refuses repeated ids, a missing required link and a count mismatch (BAK-07)', () => {
    const repeated = sampleTables();
    repeated.products.push({ ...repeated.products[0] });
    expect(() => checkRecords({ manifest: manifest(repeated) as never, tables: repeated as never, files: new Map() })).toThrow('repeated id');
    const unlinked = sampleTables();
    delete unlinked.saleItems[0].saleId;
    expect(() => checkRecords({ manifest: manifest(unlinked) as never, tables: unlinked as never, files: new Map() })).toThrow('saleId is missing');
    const counted = sampleTables();
    expect(() => checkRecords({ manifest: { counts: { ...manifest(counted).counts, products: 5 } } as never, tables: counted as never, files: new Map() })).toThrow('incomplete');
  });
});

describe('remapRecords', () => {
  it('gives every record a new id and rewrites every link (BAK-08)', () => {
    const { tables, walkIn } = remapRecords(sampleTables() as never, { businessId: 'new-shop', userId: 'u-new', walkInId: 'walkin_new' });
    const product = tables.products[0];
    expect(product.id).not.toBe('p1');
    expect(product.businessId).toBe('new-shop');
    expect(product.imageOriginal).toBe(`/files/${HASH}/original`);
    expect(tables.suppliers[0].productIds).toEqual([product.id]);
    expect(walkIn).toMatchObject({ id: 'walkin_new', name: 'Walk-in' });
    expect(tables.customers.map((c) => c.name)).toEqual(['Ravi']);
    const sale = tables.sales[0];
    expect(sale).toMatchObject({ customerId: 'walkin_new', createdByUserId: 'u-new', cancelledByUserId: null, documentNumber: 'INV/2026-27/0001' });
    expect(tables.saleItems[0]).toMatchObject({ saleId: sale.id, productId: product.id });
    expect(tables.saleItems[0].businessId).toBeUndefined();
    expect(tables.transactionPayments[0]).toMatchObject({ saleId: sale.id, purchaseId: null, createdByUserId: 'u-new' });
    expect(tables.activityLogs.map((a) => [a.actorId, a.entityId])).toEqual([
      ['u-new', sale.id],
      ['u-new', 'new-shop'],
    ]);
  });
  it('makes different ids each time, so a shop can be restored twice on one server (BAK-09)', () => {
    const first = remapRecords(sampleTables() as never, { businessId: 'a', userId: 'u', walkInId: 'w1' });
    const second = remapRecords(sampleTables() as never, { businessId: 'b', userId: 'u', walkInId: 'w2' });
    expect(first.tables.products[0].id).not.toBe(second.tables.products[0].id);
  });
});

describe('fileReferences', () => {
  it('finds references in columns, image lists and attachments (BAK-10)', () => {
    const other = 'b'.repeat(64);
    expect(fileReferences({ imageOriginal: `/files/${HASH}/original`, images: [{ url: `/files/${other}/original`, thumbnailUrl: `/files/${other}/thumbnail` }], note: '/files/short/original' }).sort()).toEqual([HASH, other]);
  });
});
