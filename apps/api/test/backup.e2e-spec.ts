import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { BACKUP_TABLES } from '@invento/shared';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FilesService } from '../src/files/files.service.js';
import { globalValidationPipe } from '../src/common/pipes/validation.pipe.js';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor.js';
import { TABLE_SPECS } from '../src/backup/backup-tables.js';

const binary = (res: request.Response, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

// Opt in against a migrated development/test database, like the other e2e specs.
describe.runIf(process.env.RUN_DATABASE_TESTS === '1')('Full shop backup (PostgreSQL)', { timeout: 60_000 }, () => {
  let root: string;
  const oldEnv = { upload: process.env.UPLOAD_STORAGE_PATH, temp: process.env.BACKUP_TEMP_PATH, migrate: process.env.UPLOAD_MIGRATE_LEGACY };
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let userId: string;
  let businessId: string;
  const userIds: string[] = [];

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'invento-backup-e2e-'));
    process.env.UPLOAD_STORAGE_PATH = join(root, 'uploads');
    process.env.BACKUP_TEMP_PATH = join(root, 'backups');
    process.env.UPLOAD_MIGRATE_LEGACY = 'false';
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    (app as NestExpressApplication).useBodyParser('json', { limit: '16mb' });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(globalValidationPipe);
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.$connect();
  });

  afterAll(async () => {
    if (prisma) await prisma.$disconnect();
    if (app) await app.close();
    await rm(root, { recursive: true, force: true });
    for (const [key, value] of [['UPLOAD_STORAGE_PATH', oldEnv.upload], ['BACKUP_TEMP_PATH', oldEnv.temp], ['UPLOAD_MIGRATE_LEGACY', oldEnv.migrate]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function register(name: string) {
    const id = randomUUID();
    const auth = await request(app.getHttpServer()).post('/api/auth/register').send({ name, email: `${id}@backup.test`, password: 'Test-password-123!' }).expect(201);
    userIds.push(auth.body.data.user.id);
    return { token: auth.body.data.accessToken as string, userId: auth.body.data.user.id as string, id };
  }

  function api(method: 'get' | 'post' | 'patch', path: string, tenant = businessId, bearer = token) {
    return request(app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${bearer}`).set('X-Business-Id', tenant);
  }

  beforeEach(async () => {
    const owner = await register('Backup Owner');
    token = owner.token;
    userId = owner.userId;
    businessId = (await api('post', '/businesses', 'unused').send({ name: 'Asha Stores', slug: `asha-${owner.id}` }).expect(201)).body.data.id;
  });

  afterEach(async () => {
    const shops = await prisma.businessUser.findMany({ where: { userId: { in: userIds } }, select: { businessId: true } });
    for (const { businessId: id } of shops) {
      await prisma.transactionPayment.deleteMany({ where: { businessId: id } });
      await prisma.sale.deleteMany({ where: { businessId: id } });
      await prisma.purchase.deleteMany({ where: { businessId: id } });
      await prisma.business.deleteMany({ where: { id } });
    }
    await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  });

  /** A shop with a bit of everything: images, stock, bills with returns, payments and a cancellation, aliases. */
  async function seedShop() {
    const png = (await sharp({ create: { width: 400, height: 300, channels: 3, background: '#176b50' } }).png().toBuffer()).toString('base64');
    const image = (await api('post', '/files').send({ name: 'rice.png', mimeType: 'image/png', base64: png, kind: 'product' }).expect(201)).body.data;
    const silver = (await api('post', '/aluminium/finishes').send({ name: 'Silver', sellingRate: '50' }).expect(201)).body.data.id as string;
    const add = async (body: object, quantity: string) => {
      const product = (await api('post', '/products').send({ purchasePrice: '40', sellingPrice: '50', minimumStock: '1', ...body }).expect(201)).body.data;
      await api('post', '/inventory/opening-stock').send({ productId: product.id, quantity }).expect(201);
      return product.id as string;
    };
    const rice = await add({ name: 'Product RICE', sku: 'RICE', unit: 'KG', imageOriginal: image.url, imageThumbnail: image.thumbnailUrl }, '100');
    const rail = await add({ name: 'Rail Silver', sku: 'RAIL', unit: 'FOOT', finishId: silver, section: 'Rail', pieceLengthFeet: '12' }, '120');
    // The finish's own KG product was made with the finish.
    const silverKg = (await prisma.product.findFirstOrThrow({ where: { businessId, finishId: silver, section: null } })).id;
    await api('post', '/inventory/adjustments').send({ productId: silverKg, type: 'ADJUSTMENT_IN', quantity: '100' }).expect(201);
    const products = [rice, silverKg];
    const sections = [{ productId: rail, pieces: 1, feet: '2.5' }];
    const supplier = (await api('post', '/suppliers').send({ name: 'Sharma Wholesale', phone: '9876543210' }).expect(201)).body.data;
    const face = (await sharp({ create: { width: 200, height: 200, channels: 3, background: '#aa3300' } }).png().toBuffer()).toString('base64');
    const photo = (await api('post', '/files').send({ name: 'ravi.png', mimeType: 'image/png', base64: face, kind: 'customer' }).expect(201)).body.data;
    const customer = (await api('post', '/customers').send({ name: 'Ravi', phone: '9123456780' }).expect(201)).body.data;
    await api('patch', `/customers/${customer.id}`).send({ imageOriginal: photo.url, imageThumbnail: photo.thumbnailUrl }).expect(200);
    const purchase = (await api('post', '/purchases').send({ requestId: randomUUID(), supplierId: supplier.id, purchaseDate: '2026-09-20', amountPaid: '0', items: [{ productId: products[0], quantity: '10', purchasePrice: '40' }] }).expect(201)).body.data;
    await api('post', `/purchases/${purchase.id}/payments`).send({ amount: '100', method: 'UPI', requestId: randomUUID() }).expect(201);
    const bundle = (kg: string) => ({ kg, sections: [{ productId: rail, pieces: 1 }] });
    await api('post', '/purchases').send({ requestId: randomUUID(), supplierId: supplier.id, purchaseDate: '2026-09-20', amountPaid: '0', items: [{ productId: silverKg, quantity: '7.5', bundles: [bundle('3'), bundle('4.5')], purchasePrice: '40' }] }).expect(201);
    const sale = (await api('post', '/sales').send({ requestId: randomUUID(), customerId: customer.id, paymentMethod: 'CASH', saleDate: '2026-09-21', amountPaid: '50', items: [{ productId: products[0], quantity: '4', sellingPrice: '50' }, { productId: products[1], quantity: '2', sections, sellingPrice: '60' }] }).expect(201)).body.data;
    await api('post', `/sales/${sale.id}/payments`).send({ amount: '20', method: 'CASH', requestId: randomUUID() }).expect(201);
    const full = (await api('get', `/sales/${sale.id}`).expect(200)).body.data;
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: full.items.find((item: { productId: string }) => item.productId === silverKg).id, quantity: '1', sections: [{ productId: rail, feet: '2.5' }] }] }).expect(201);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { businessId, isWalkIn: true } });
    const counter = (await api('post', '/sales').send({ requestId: randomUUID(), customerId: walkIn.id, paymentMethod: 'UPI', saleDate: '2026-09-22', amountPaid: '60', items: [{ productId: products[1], quantity: '1', sections, sellingPrice: '60' }] }).expect(201)).body.data;
    await api('post', `/sales/${counter.id}/cancel`).send({ reason: 'Entered twice' }).expect(201);
    await prisma.productAlias.create({ data: { businessId, productId: products[0], alias: 'Chawal', normalized: 'chawal', createdById: userId } });
    await prisma.supplier.update({ where: { id: supplier.id }, data: { productIds: [products[0]] } });
    await api('patch', `/businesses/${businessId}`, businessId).send({ invoicePrefix: 'ASH' }).expect(200);
    return { image, products };
  }

  function download(tenant = businessId, bearer = token) {
    return api('get', '/backup/export', tenant, bearer).buffer(true).parse(binary);
  }

  function upload(zip: Buffer, bearer = token) {
    return request(app.getHttpServer()).post('/api/backup/imports').set('Authorization', `Bearer ${bearer}`).attach('file', zip, 'backup.zip');
  }

  /** Everything that must match between a shop and its copy, without ids. */
  async function fingerprint(id: string) {
    const sales = await prisma.sale.findMany({ where: { businessId: id }, orderBy: { documentSeq: 'asc' }, include: { customer: true, items: { include: { product: true, sections: { include: { product: true } } }, orderBy: { lineTotal: 'asc' } }, returns: { include: { items: { include: { sections: true } } } }, payments: { orderBy: { amount: 'asc' } } } });
    const purchases = await prisma.purchase.findMany({ where: { businessId: id }, include: { supplier: true, items: true, payments: true } });
    const stock = await prisma.inventoryTransaction.findMany({ where: { businessId: id }, orderBy: [{ createdAt: 'asc' }, { balanceAfter: 'asc' }], include: { product: true } });
    const inventory = await prisma.inventory.findMany({ where: { businessId: id }, include: { product: true }, orderBy: { product: { sku: 'asc' } } });
    const counters = await prisma.documentCounter.findMany({ where: { businessId: id }, orderBy: [{ series: 'asc' }, { financialYear: 'asc' }] });
    const business = await prisma.business.findUniqueOrThrow({ where: { id } });
    const skuOf = new Map(inventory.map((row) => [row.productId, row.product.sku]));
    type Bundles = { kg: string; sections: { productId: string }[] }[] | null;
    return {
      bundles: purchases.map((p) => p.items.map((i) => (i.bundles as Bundles)?.map((bundle) => [bundle.kg, bundle.sections.map((row) => skuOf.get(row.productId))]))),
      invoicePrefix: business.invoicePrefix,
      sales: sales.map((s) => [s.documentNumber, s.customer.name, s.customer.isWalkIn, s.status, s.total.toString(), s.returnedTotal.toString(), s.amountPaid?.toString(), s.cancelReason, s.items.map((i) => [i.product.sku, i.quantity.toString(), i.lineTotal.toString()]), s.returns.map((r) => [r.documentNumber, r.total.toString()]), s.payments.map((p) => [p.amount.toString(), p.method, p.kind])]),
      purchases: purchases.map((p) => [p.documentNumber, p.supplier.name, p.total.toString(), p.items.length, p.payments.map((x) => x.amount.toString())]),
      stock: stock.map((t) => [t.product.sku, t.type, t.quantity.toString(), t.balanceAfter.toString()]),
      inventory: inventory.map((i) => [i.product.sku, i.quantity.toString(), i.product.section, i.product.pieceLengthFeet?.toString(), i.product.usesFinishRate]),
      sections: sales.map((s) => [s.items.flatMap((i) => i.sections.map((row) => [row.product.sku, row.pieces, row.feet.toString(), row.stockFeet.toString()])), s.returns.flatMap((r) => r.items.flatMap((i) => i.sections.map((row) => row.stockFeet.toString())))]),
      finishes: (await prisma.aluminiumFinish.findMany({ where: { businessId: id }, include: { products: { select: { sku: true }, orderBy: { sku: 'asc' } } } })).map((f) => [f.name, f.sellingRate.toString(), f.products]),
      counters: counters.map((c) => [c.series, c.financialYear, c.lastNumber]),
    };
  }

  it('exports a shop and restores an identical copy on the same server (BAK-E2E-01)', async () => {
    const { image } = await seedShop();
    const res = await download().expect(200);
    expect(res.headers['content-type']).toContain('application/zip');
    expect(res.headers['content-disposition']).toMatch(/invento-asha-.*\.zip/);
    expect(await prisma.activityLog.count({ where: { businessId, action: 'SHOP_EXPORTED' } })).toBe(1);

    const preview = (await upload(res.body).expect(200)).body.data;
    expect(preview.shop).toMatchObject({ name: 'Asha Stores', invoicePrefix: 'ASH' });
    expect(preview.counts).toMatchObject({ aluminiumFinishes: 1, products: 3, saleItemSections: 2, saleReturnItemSections: 1, sales: 2, purchases: 2, saleReturns: 1, productAliases: 1, files: 2 });
    expect(preview.warnings).toEqual([]);

    const slug = `copy-${randomUUID()}`;
    const restored = (await request(app.getHttpServer()).post(`/api/backup/imports/${preview.importId}/restore`).set('Authorization', `Bearer ${token}`).send({ target: 'new', name: 'Asha Copy', slug }).expect(200)).body.data;
    expect(restored).toMatchObject({ name: 'Asha Copy', slug });
    const copy = restored.businessId as string;
    expect(copy).not.toBe(businessId);

    for (const spec of TABLE_SPECS.filter((s) => s.table !== 'activityLogs' && s.table !== 'customers')) {
      const delegate = (prisma as unknown as Record<string, { count(a: object): Promise<number> }>)[spec.model];
      expect(await delegate.count({ where: spec.where(copy) }), spec.table).toBe(await delegate.count({ where: spec.where(businessId) }));
    }
    expect(await prisma.customer.count({ where: { businessId: copy } })).toBe(await prisma.customer.count({ where: { businessId } }));
    expect(await fingerprint(copy)).toEqual(await fingerprint(businessId));
    const supplier = await prisma.supplier.findFirstOrThrow({ where: { businessId: copy } });
    const rice = await prisma.product.findFirstOrThrow({ where: { businessId: copy, sku: 'RICE' } });
    expect(supplier.productIds).toEqual([rice.id]);
    expect(rice.imageOriginal).toBe(image.url);
    expect(await prisma.productAlias.count({ where: { businessId: copy, productId: rice.id } })).toBe(1);
    expect(await prisma.activityLog.count({ where: { businessId: copy, action: 'SHOP_RESTORED', actorId: userId } })).toBe(1);

    // Images open in the copy, and the copy keeps numbering where the original stopped.
    expect((await api('get', image.url, copy).expect(200)).body.length).toBeGreaterThan(0);
    await api('get', image.thumbnailUrl, copy).expect(200);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { businessId: copy, isWalkIn: true } });
    const next = (await api('post', '/sales', copy).send({ requestId: randomUUID(), customerId: walkIn.id, paymentMethod: 'CASH', saleDate: '2026-09-23', amountPaid: '50', items: [{ productId: rice.id, quantity: '1', sellingPrice: '50' }] }).expect(201)).body.data;
    const last = await prisma.sale.findFirstOrThrow({ where: { businessId }, orderBy: { documentSeq: 'desc' } });
    expect(next.documentNumber).toMatch(/^ASH/);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: next.id } })).documentSeq).toBe(last.documentSeq! + 1);

    // An upload is used once.
    await request(app.getHttpServer()).post(`/api/backup/imports/${preview.importId}/restore`).set('Authorization', `Bearer ${token}`).send({ target: 'new', name: 'Again', slug: `again-${randomUUID()}` }).expect(404);
  });

  it('is for owners only, and only restores into an empty shop (BAK-E2E-02)', async () => {
    await seedShop();
    const zip = (await download().expect(200)).body as Buffer;

    const admin = await register('Backup Admin');
    await prisma.businessUser.create({ data: { businessId, userId: admin.userId, role: 'ADMIN' } });
    await download(businessId, admin.token).expect(403);
    const stranger = await register('Stranger');
    await download(businessId, stranger.token).expect(403);

    const preview = (await upload(zip).expect(200)).body.data;
    // Another person cannot use someone else's upload.
    await request(app.getHttpServer()).post(`/api/backup/imports/${preview.importId}/restore`).set('Authorization', `Bearer ${stranger.token}`).send({ target: 'new', name: 'Mine', slug: `mine-${randomUUID()}` }).expect(404);
    // The original has data; an empty shop of the owner takes the backup.
    await request(app.getHttpServer()).post(`/api/backup/imports/${preview.importId}/restore`).set('Authorization', `Bearer ${token}`).send({ target: 'existing', businessId }).expect(409);
    const empty = (await api('post', '/businesses', 'unused').send({ name: 'Empty Shop', slug: `empty-${randomUUID()}` }).expect(201)).body.data.id;
    const restored = (await request(app.getHttpServer()).post(`/api/backup/imports/${preview.importId}/restore`).set('Authorization', `Bearer ${token}`).send({ target: 'existing', businessId: empty }).expect(200)).body.data;
    expect(restored.businessId).toBe(empty);
    expect(await prisma.sale.count({ where: { businessId: empty } })).toBe(2);

    // Not a backup at all.
    expect((await upload(Buffer.from('not a zip')).expect(400)).body.error.message).toContain('not an Invento backup');
  });

  it('leaves no shop and no files behind when a restore fails (BAK-E2E-03)', async () => {
    await seedShop();
    const zip = (await download().expect(200)).body as Buffer;
    const preview = (await upload(zip).expect(200)).body.data;
    const shopsBefore = await prisma.business.count();
    const foldersBefore = (await readdir(join(root, 'uploads'))).sort();
    const files = app.get(FilesService);
    const original = files.restore.bind(files);
    // The first image is written, the second fails: the restore must take the first one back out.
    let calls = 0;
    const spy = vi.spyOn(files, 'restore').mockImplementation(async (...args) => {
      if (++calls === 2) throw new Error('disk full');
      return original(...args);
    });
    try {
      await request(app.getHttpServer()).post(`/api/backup/imports/${preview.importId}/restore`).set('Authorization', `Bearer ${token}`).send({ target: 'new', name: 'Broken', slug: `broken-${randomUUID()}` }).expect(500);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(2);
    expect(await prisma.business.count()).toBe(shopsBefore);
    const leftovers = [];
    for (const folder of await readdir(join(root, 'uploads'))) if (!foldersBefore.includes(folder)) leftovers.push(...(await readdir(join(root, 'uploads', folder))));
    expect(leftovers).toEqual([]);
    // The upload stays usable after a failure.
    await request(app.getHttpServer()).post(`/api/backup/imports/${preview.importId}/restore`).set('Authorization', `Bearer ${token}`).send({ target: 'new', name: 'Fixed', slug: `fixed-${randomUUID()}` }).expect(200);
  });

  it('carries every table of the format (BAK-E2E-04)', () => {
    expect(TABLE_SPECS.map((s) => s.table)).toEqual([...BACKUP_TABLES]);
  });
});
