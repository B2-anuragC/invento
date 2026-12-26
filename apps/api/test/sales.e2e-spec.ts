import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { globalValidationPipe } from '../src/common/pipes/validation.pipe.js';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor.js';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { planStockAdjustment } from '@invento/shared';

function testPdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 300] /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

// Opt in against a migrated development/test database. Each test creates and
// removes only its own tenant and user fixtures; no shared data is reset.
describe.runIf(process.env.RUN_DATABASE_TESTS === '1')('Customers and sales (PostgreSQL)', () => {
  let uploadRoot: string;
  const oldUploadPath = process.env.UPLOAD_STORAGE_PATH;
  const oldMigrationFlag = process.env.UPLOAD_MIGRATE_LEGACY;
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let refreshToken: string;
  let userId: string;
  let businessId: string;
  let customerId: string;
  let products: string[];
  const businessIds: string[] = [];

  beforeAll(async () => {
    uploadRoot = await mkdtemp(join(tmpdir(), 'invento-upload-e2e-'));
    process.env.UPLOAD_STORAGE_PATH = uploadRoot;
    process.env.UPLOAD_MIGRATE_LEGACY = 'false';
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    (app as NestExpressApplication).useBodyParser('json', { limit: '4mb' });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(globalValidationPipe);
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.$connect();
  });

  function api(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, tenant = businessId) {
    return request(app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${token}`).set('X-Business-Id', tenant);
  }

  function input(quantity = '20', productId = products[0]) {
    return { customerId, saleDate: '2026-09-20', paymentMethod: 'CASH', invoiceNumber: 'SALE-TEST', items: [{ productId, quantity, sellingPrice: '50.00' }] };
  }

  beforeEach(async () => {
    const id = randomUUID();
    const auth = await request(app.getHttpServer()).post('/api/auth/register').send({ name: 'Sales Test', email: `${id}@sales.test`, password: 'Test-password-123!' }).expect(201);
    token = auth.body.data.accessToken;
    refreshToken = auth.body.data.refreshToken;
    userId = auth.body.data.user.id;
    const business = await api('post', '/businesses', 'unused').send({ name: 'Sales Test', slug: id }).expect(201);
    businessId = business.body.data.id;
    businessIds.push(businessId);
    const customer = await api('post', '/customers').send({ name: 'Customer Test' }).expect(201);
    customerId = customer.body.data.id;
    products = [];
    for (let index = 0; index < 3; index++) {
      const product = await api('post', '/products').send({ name: `Product ${index}`, sku: `SKU-${index}`, unit: 'KG', purchasePrice: '40', sellingPrice: '50', minimumStock: '0' }).expect(201);
      products.push(product.body.data.id);
      await api('post', '/inventory/opening-stock').send({ productId: products[index], quantity: '100' }).expect(201);
    }
    products.sort((a, b) => a.localeCompare(b));
  });

  afterEach(async () => {
    // Remove dependent fixtures in FK order, scoped exclusively to this test.
    for (const id of businessIds.splice(0)) {
      await prisma.syncOperation.deleteMany({ where: { businessId: id } });
      await prisma.transactionPayment.deleteMany({ where: { businessId: id } });
      await prisma.sale.deleteMany({ where: { businessId: id } });
      await prisma.purchase.deleteMany({ where: { businessId: id } });
      await prisma.business.delete({ where: { id } });
    }
    if (userId) await prisma.user.delete({ where: { id: userId } });
  });

  afterAll(async () => {
    if (prisma) await prisma.$disconnect();
    if (app) await app.close();
    if (uploadRoot) await rm(uploadRoot, { recursive: true, force: true });
    if (oldUploadPath === undefined) delete process.env.UPLOAD_STORAGE_PATH; else process.env.UPLOAD_STORAGE_PATH = oldUploadPath;
    if (oldMigrationFlag === undefined) delete process.env.UPLOAD_MIGRATE_LEGACY; else process.env.UPLOAD_MIGRATE_LEGACY = oldMigrationFlag;
  });

  it('uploads protected product and customer images and stores only references', async () => {
    const base64 = (await sharp({ create: { width: 2200, height: 1100, channels: 3, background: '#176b50' } }).png().toBuffer()).toString('base64');
    const productFile = (await api('post', '/files').send({ name: 'product.png', mimeType: 'image/png', base64, kind: 'product' }).expect(201)).body.data;
    expect(productFile).not.toHaveProperty('base64');
    const saved = (await api('patch', `/products/${products[0]}`).send({ imageOriginal: productFile.url, imageThumbnail: productFile.thumbnailUrl }).expect(200)).body.data;
    expect(saved.imageOriginal).toBe(productFile.url);
    expect(saved.imageThumbnail).toBe(productFile.thumbnailUrl);
    const thumbnail = await api('get', productFile.thumbnailUrl).expect(200);
    expect((await sharp(thumbnail.body).metadata()).width).toBe(320);
    const original = await api('get', productFile.url).expect(200);
    expect((await sharp(original.body).metadata()).width).toBe(1600);
    await request(app.getHttpServer()).get(`/api${productFile.url}`).expect(401);
    const list = (await api('get', '/products').expect(200)).body.data.find((record: { id: string }) => record.id === products[0]);
    expect(list.imageThumbnail).toBe(productFile.thumbnailUrl);
    expect(list).not.toHaveProperty('imageOriginal');
    const customerFile = (await api('post', '/files').send({ name: 'customer.png', mimeType: 'image/png', base64, kind: 'customer' }).expect(201)).body.data;
    const customer = (await api('patch', `/customers/${customerId}`).send({ imageOriginal: customerFile.url, imageThumbnail: customerFile.thumbnailUrl }).expect(200)).body.data;
    expect(customer.imageOriginal).toBe(customerFile.url);
    await api('patch', `/customers/${customerId}`).send({ imageOriginal: productFile.url, imageThumbnail: productFile.thumbnailUrl }).expect(400);
    await api('patch', `/customers/${customerId}`).send({ imageOriginal: null, imageThumbnail: null }).expect(200);
  });

  it('stores an optional reference photo atomically and preserves it on retry', async () => {
    const referenceImage = `data:image/jpeg;base64,${(await sharp({ create: { width: 100, height: 80, channels: 3, background: 'white' } }).jpeg().toBuffer()).toString('base64')}`;
    const input = { requestId: randomUUID(), customerId, paymentMethod: 'CASH', saleDate: new Date().toISOString(), referenceImage, items: [{ productId: products[1], quantity: '1', sellingPrice: '50' }] };
    const saved = await api('post', '/sales').send(input).expect(201);
    expect(saved.body.data.referenceImage).toMatch(/^\/files\/[a-f0-9]{64}\/original$/);
    const stored = await api('get', saved.body.data.referenceImage).expect(200);
    expect(stored.headers['content-type']).toContain('image/webp');
    await api('get', saved.body.data.referenceImage.replace('/original', '/thumbnail')).expect(200);
    const read = await api('get', `/sales/${saved.body.data.id}`).expect(200);
    expect(read.body.data.referenceImage).toBe(saved.body.data.referenceImage);
    const retry = await api('post', '/sales').send(input).expect(201);
    expect(retry.body.data.id).toBe(saved.body.data.id);
    const list = await api('get', '/sales').expect(200);
    expect(list.body.data.find((sale: { id: string }) => sale.id === saved.body.data.id).referenceImage).toBeUndefined();
    await api('post', '/sales').send({ ...input, requestId: randomUUID(), referenceImage: 'data:image/jpeg;base64,aGVsbG8=' }).expect(400);
    await api('post', '/sales').send({ ...input, requestId: randomUUID(), referenceImage: 'https://example.com/bill.jpg' }).expect(422);
  });

  it('names the bill line in validation failures', async () => {
    const refused = await api('post', '/sales').send({ requestId: randomUUID(), customerId, paymentMethod: 'CASH', saleDate: new Date().toISOString(), items: [{ productId: products[1], quantity: '1', sellingPrice: '50' }, { productId: products[1], quantity: 'two', sellingPrice: '50' }] }).expect(422);
    expect(refused.body.error.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'items.1.quantity' })]));
  });

  it('sells compatible units and custom boxes with exact stock deductions', async () => {
    await api('patch', `/products/${products[0]}`).send({ sellingOptions: [{ id: 'half', name: 'Half kilogram', unit: 'GRAM', quantity: '500', sellingPrice: '30' }] }).expect(200);
    const weightSale = (await api('post', '/sales').send({ ...input('2'), items: [{ productId: products[0], quantity: '2', sellingPrice: '1', sellingOptionId: 'half' }] }).expect(201)).body.data;
    expect(weightSale.total).toBe('60');
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe('99');
    const product = (await api('post', '/products').send({ name: 'Mixed egg packs', sku: 'MIXED-EGGS', unit: 'PIECE', purchasePrice: '5', sellingPrice: '10', minimumStock: '0', sellingOptions: [
      { id: 'dozen', name: 'Dozen', unit: 'DOZEN', quantity: '1', sellingPrice: '100' },
      { id: 'smallbox', name: 'Small box', unit: 'BOX', piecesPerUnit: 6, quantity: '1', sellingPrice: '55' },
    ] }).expect(201)).body.data;
    await api('post', '/inventory/opening-stock').send({ productId: product.id, quantity: '100' }).expect(201);
    const sale = await api('post', '/sales').send({ ...input(), items: [{ productId: product.id, quantity: '2', sellingPrice: '1', sellingOptionId: 'dozen' }] }).expect(201);
    expect(sale.body.data.total).toBe('200');
    await api('post', '/sales').send({ ...input(), items: [{ productId: product.id, quantity: '3', sellingPrice: '1', sellingOptionId: 'smallbox' }] }).expect(201);
    expect((await api('get', `/inventory/${product.id}`).expect(200)).body.data.quantity).toBe('58');
    await api('post', '/sales').send({ ...input(), items: [{ productId: product.id, quantity: '0.5', sellingPrice: '1', sellingOptionId: 'dozen' }] }).expect(400);
    await api('patch', `/products/${product.id}`).send({ sellingOptions: [{ id: 'invalid', name: 'Missing box size', unit: 'BOX', quantity: '1', sellingPrice: '20' }] }).expect(400);
    await api('patch', `/products/${products[0]}`).send({ sellingOptions: [{ id: 'invalid', name: 'Custom unit', unit: 'PIECE', quantity: '1', sellingPrice: '20' }] }).expect(200);
  });

  it('uploads offline catalog/contact/stock changes exactly once and detects stale revisions', async () => {
    const command = { operationId: randomUUID(), entityId: randomUUID(), entity: 'products', action: 'create', payload: { name: 'Offline product', sku: 'OFFLINE-001', unit: 'KG', purchasePrice: '40', sellingPrice: '50', minimumStock: '0' } };
    const responses = await Promise.all([api('post', '/sync/push').send(command), api('post', '/sync/push').send(command)]);
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    expect(responses[0].body.data.record.id).toBe(command.entityId);
    expect(await prisma.product.count({ where: { businessId, sku: 'OFFLINE-001' } })).toBe(1);
    await api('post', '/sync/push').send({ ...command, payload: { ...command.payload, name: 'Changed replay' } }).expect(409);
    const edit = { operationId: randomUUID(), entityId: command.entityId, entity: 'products', action: 'update', baseRevision: 1, payload: { name: 'Edited offline' } };
    expect((await api('post', '/sync/push').send(edit).expect(201)).body.data.record.revision).toBe(2);
    await api('patch', `/products/${command.entityId}`).send({ name: 'Edited elsewhere' }).expect(200);
    await api('post', '/sync/push').send({ ...edit, operationId: randomUUID(), baseRevision: 2, payload: { name: 'Stale edit' } }).expect(409);
    expect((await api('get', `/products/${command.entityId}`).expect(200)).body.data.name).toBe('Edited elsewhere');
    const opening = { operationId: randomUUID(), entityId: randomUUID(), entity: 'opening-stock', action: 'create', payload: { productId: command.entityId, quantity: '0.8' } };
    await api('post', '/sync/push').send(opening).expect(201);
    await api('post', '/sync/push').send(opening).expect(201);
    expect(await prisma.inventoryTransaction.count({ where: { businessId, productId: command.entityId } })).toBe(1);
    await api('post', '/sync/push').send({ ...opening, operationId: randomUUID() }).expect(409);
    for (const entity of ['customers', 'suppliers']) {
      const contact = { operationId: randomUUID(), entityId: randomUUID(), entity, action: 'create', payload: { name: 'Offline contact' } };
      await api('post', '/sync/push').send(contact).expect(201);
      await api('post', '/sync/push').send(contact).expect(201);
      await api('post', '/sync/push').send({ operationId: randomUUID(), entityId: contact.entityId, entity, action: 'update', baseRevision: 1, payload: { phone: '9876543210' } }).expect(201);
    }
    await api('post', '/sync/push').send({ ...command, operationId: randomUUID(), entityId: randomUUID(), payload: { ...command.payload, unknown: 'unsafe' } }).expect(422);
    const snapshot = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(snapshot.products.find((product: any) => product.id === command.entityId).name).toBe('Edited elsewhere');
    expect(snapshot.inventory.find((stock: any) => stock.productId === command.entityId).quantity).toBe('0.8');
    // Through the API the setting also takes purchase prices out of the Member role (businesses.service updatePricingAccess).
    await api('patch', `/businesses/${businessId}/pricing-access`).send({ membersCanViewPurchasePrice: false }).expect(200);
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'MEMBER' } });
    const restricted = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(restricted.products.every((product: any) => product.purchasePrice === undefined)).toBe(true);
    await api('post', '/sync/push').send(command).expect(403);
    await api('get', '/sync/snapshot', 'other-business').expect(403);
  });

  it('sends only records changed since the last download, and gives restricted roles only invoice contact fields', async () => {
    const sale = (await api('post', '/sales').send({ ...input('1'), amountPaid: '0', requestId: randomUUID() }).expect(201)).body.data;
    const full = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(full.delta).toBe(false);
    expect(full.sales.some((entry: any) => entry.id === sale.id)).toBe(true);
    // Age everything past the cursor's overlap, as if the last download was a while ago.
    for (const table of ['products', 'customers', 'suppliers', 'sales', 'purchases', 'inventories'])
      await prisma.$executeRawUnsafe(`UPDATE "${table}" SET "updatedAt" = (now() at time zone 'utc') - interval '1 hour' WHERE "businessId" = $1`, businessId);
    const cursor = new Date(Date.now() - 30 * 60_000).toISOString();
    const quiet = (await api('get', `/sync/snapshot?since=${encodeURIComponent(cursor)}`).expect(200)).body.data;
    expect(quiet).toMatchObject({ delta: true, sales: [], products: [], customers: [], inventory: [] });
    expect(quiet.access.permissions.length).toBeGreaterThan(0);
    expect(typeof quiet.cursor).toBe('string');
    await api('post', `/sales/${sale.id}/payments`).send({ amount: '10.00', method: 'CASH', requestId: randomUUID() }).expect(201);
    const changed = (await api('get', `/sync/snapshot?since=${encodeURIComponent(cursor)}`).expect(200)).body.data;
    expect(changed.sales.map((entry: any) => entry.id)).toEqual([sale.id]);
    expect(changed.products).toEqual([]);
    // A cursor that is not a date is refused; one from too long ago gets everything.
    await api('get', '/sync/snapshot?since=yesterday').expect(400);
    const stale = (await api('get', `/sync/snapshot?since=${encodeURIComponent('2020-01-01T00:00:00.000Z')}`).expect(200)).body.data;
    expect(stale.delta).toBe(false);
    // A role without customers.view sees the buyer's name on bills, not their phone or address.
    await prisma.customer.update({ where: { id: customerId }, data: { phone: '9876543210', address: 'Somewhere' } });
    const key = `CASHIER_${randomUUID().slice(0, 6).toUpperCase()}`;
    await prisma.businessRole.create({ data: { businessId, key, name: 'Cashier', permissions: ['sales.view', 'sales.create'] } });
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: key } });
    const cashier = (await api('get', '/sync/snapshot').expect(200)).body.data;
    const buyer = cashier.sales.find((entry: any) => entry.id === sale.id).customer;
    expect(buyer.name).toBeTruthy();
    expect(buyer.phone).toBeUndefined();
    expect(buyer.address).toBeUndefined();
  });

  it('snapshots GST and serializes payments and retried sales without repeating stock changes', async () => {
    await api('patch', `/products/${products[0]}`).send({ gstRate: '18' }).expect(200);
    const saleInput = { ...input('0.8'), amountPaid: '10', dueDate: '2026-09-30', requestId: randomUUID() };
    const [first, retry] = await Promise.all([
      api('post', '/sales').send(saleInput).expect(201),
      api('post', '/sales').send(saleInput).expect(201),
    ]);
    const sale = first.body.data;
    expect(retry.body.data.id).toBe(sale.id);
    expect(sale).toMatchObject({ subtotal: '40', taxTotal: '7.2', total: '47.2', amountPaid: '10' });
    expect(sale.items[0]).toMatchObject({ gstRate: '18', taxAmount: '7.2' });
    expect(sale.payments).toHaveLength(1);
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe('99.2');
    await api('patch', `/products/${products[0]}`).send({ gstRate: '5' }).expect(200);
    expect((await api('get', `/sales/${sale.id}`).expect(200)).body.data.items[0].gstRate).toBe('18');
    const payment = { amount: '20', method: 'UPI', requestId: randomUUID() };
    const responses = await Promise.all([api('post', `/sales/${sale.id}/payments`).send(payment), api('post', `/sales/${sale.id}/payments`).send(payment)]);
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    const paid = (await api('get', `/sales/${sale.id}`).expect(200)).body.data;
    expect(paid.amountPaid).toBe('30');
    expect(paid.payments).toHaveLength(2);
    const race = await Promise.all([1, 2].map(() => api('post', `/sales/${sale.id}/payments`).send({ amount: '10', method: 'CASH', requestId: randomUUID() })));
    expect(race.map((response) => response.status).sort()).toEqual([201, 400]);
    expect((await api('get', `/sales/${sale.id}`).expect(200)).body.data.amountPaid).toBe('40');
    await api('post', '/sales').send({ ...saleInput, requestId: randomUUID(), amountPaid: '100' }).expect(400);
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe('99.2');
    const supplier = (await api('post', '/suppliers').send({ name: 'Accounting supplier' }).expect(201)).body.data;
    const purchaseInput = { supplierId: supplier.id, purchaseDate: '2026-09-20', amountPaid: '0', dueDate: '2026-10-01', requestId: randomUUID(), items: [{ productId: products[0], quantity: '2', purchasePrice: '40' }] };
    const purchase = (await api('post', '/purchases').send(purchaseInput).expect(201)).body.data;
    expect(purchase).toMatchObject({ subtotal: '80', taxTotal: '4', total: '84', amountPaid: '0' });
    expect((await api('post', '/purchases').send(purchaseInput).expect(201)).body.data.id).toBe(purchase.id);
    await api('post', `/purchases/${purchase.id}/payments`).send({ amount: '84', method: 'CASH', requestId: randomUUID() }).expect(201);
    expect((await api('get', `/purchases/${purchase.id}`).expect(200)).body.data.amountPaid).toBe('84');
    const historical = (await api('post', '/sales').send(input('1')).expect(201)).body.data;
    await api('post', `/sales/${historical.id}/payments`).send({ amount: '1', method: 'CASH', requestId: randomUUID() }).expect(400);
    const confirmed = (await api('post', `/sales/${historical.id}/payments`).send({ amount: '1', openingAmountPaid: '10', method: 'CASH', requestId: randomUUID() }).expect(201)).body.data;
    expect(confirmed.amountPaid).toBe('11');
    expect(confirmed.payments.map((entry: any) => entry.kind).sort()).toEqual(['OPENING_BALANCE', 'PAYMENT']);
  });

  it('completes the non-AI workflow and verifies dashboard metrics against known amounts', async () => {
    const now = new Date().toISOString();
    const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
    const supplier = await api('post', '/suppliers').send({ name: 'Dashboard Supplier' }).expect(201);
    await api('post', '/purchases').send({ supplierId: supplier.body.data.id, purchaseDate: now, items: [{ productId: products[0], quantity: '50', purchasePrice: '40' }] }).expect(201);
    await api('post', '/sales').send({ ...input(), saleDate: now }).expect(201);
    await api('post', '/sales').send({ ...input('200'), saleDate: now }).expect(400);
    await api('patch', `/products/${products[0]}`).send({ minimumStock: '140' }).expect(200);
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe('130');
    const ledger = (await api('get', `/inventory/${products[0]}/history`).expect(200)).body.data;
    expect(ledger.map((row: any) => row.type).sort()).toEqual(['OPENING_STOCK', 'PURCHASE', 'SALE']);
    const summary = (await api('get', '/dashboard/summary').expect(200)).body.data;
    expect(summary).toMatchObject({ date: today, timezone: 'Asia/Kolkata', todaySales: '1000', todayPurchases: '2000', saleCount: 1, purchaseCount: 1, productCount: 3, lowStockCount: 1 });
    expect(summary.recentTransactions).toHaveLength(5);
    expect(summary.recentTransactions.some((row: any) => row.type === 'SALE' && row.quantity === '-20')).toBe(true);
    const range = `from=${today}&to=${today}`;
    expect((await api('get', `/dashboard/sales?${range}`).expect(200)).body.data).toMatchObject({ total: '1000', count: 1, days: [{ date: today, total: '1000', count: 1 }] });
    expect((await api('get', `/dashboard/purchases?${range}`).expect(200)).body.data).toMatchObject({ total: '2000', count: 1 });
    expect((await api('get', `/dashboard/top-products?${range}`).expect(200)).body.data.items).toMatchObject([{ productId: products[0], quantity: '20', revenue: '1000' }]);
    expect((await api('get', '/dashboard/low-stock').expect(200)).body.data).toMatchObject([{ productId: products[0], quantity: '130', minimumStock: '140' }]);
    const other = await api('post', '/businesses').send({ name: 'Empty business', slug: randomUUID() }).expect(201);
    businessIds.push(other.body.data.id);
    expect((await api('get', '/dashboard/summary', other.body.data.id).expect(200)).body.data).toMatchObject({ todaySales: '0', todayPurchases: '0', productCount: 0, lowStockCount: 0, recentTransactions: [] });
    for (const path of ['sales', 'purchases']) {
      expect((await api('get', `/dashboard/${path}?${range}`, other.body.data.id).expect(200)).body.data).toMatchObject({ total: '0', count: 0, days: [{ date: today, total: '0', count: 0 }] });
    }
    expect((await api('get', `/dashboard/top-products?${range}`, other.body.data.id).expect(200)).body.data.items).toEqual([]);
    expect((await api('get', '/dashboard/low-stock', other.body.data.id).expect(200)).body.data).toEqual([]);
  });

  it('uses inclusive India dates, excludes incomplete transactions, and ranks by revenue', async () => {
    const supplier = await api('post', '/suppliers').send({ name: 'Boundary supplier' }).expect(201);
    const entries = [
      ['2026-09-19T18:29:59.999Z', '1'], ['2026-09-19T18:30:00.000Z', '2'],
      ['2026-09-20T18:29:59.999Z', '3'], ['2026-09-20T18:30:00.000Z', '4'],
    ];
    for (const [date, quantity] of entries) {
      await api('post', '/purchases').send({ supplierId: supplier.body.data.id, purchaseDate: date, items: [{ productId: products[0], quantity, purchasePrice: '10' }] }).expect(201);
      await api('post', '/sales').send({ ...input(quantity), saleDate: date }).expect(201);
    }
    const excludedSale = await api('post', '/sales').send({ ...input('1'), saleDate: '2026-09-20' }).expect(201);
    await prisma.sale.update({ where: { id: excludedSale.body.data.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledByUserId: userId, cancelReason: 'Excluded from reports' } });
    const excludedPurchase = await api('post', '/purchases').send({ supplierId: supplier.body.data.id, purchaseDate: '2026-09-20', items: [{ productId: products[0], quantity: '1', purchasePrice: '10' }] }).expect(201);
    await prisma.purchase.update({ where: { id: excludedPurchase.body.data.id }, data: { status: 'DRAFT' } });
    const range = 'from=2026-09-20&to=2026-09-20';
    expect((await api('get', `/dashboard/sales?${range}`).expect(200)).body.data).toMatchObject({ total: '250', count: 2 });
    expect((await api('get', `/dashboard/purchases?${range}`).expect(200)).body.data).toMatchObject({ total: '50', count: 2 });
    await api('post', '/sales').send({ ...input('1', products[1]), saleDate: '2026-09-20', items: [{ productId: products[1], quantity: '1', sellingPrice: '300' }] }).expect(201);
    await api('delete', `/products/${products[1]}`).expect(200);
    const top = (await api('get', `/dashboard/top-products?${range}&limit=1`).expect(200)).body.data.items;
    expect(top).toMatchObject([{ productId: products[1], revenue: '300', quantity: '1' }]);
    const days = (await api('get', '/dashboard/sales?from=2026-09-19&to=2026-09-22').expect(200)).body.data.days;
    expect(days.map((day: any) => day.total)).toEqual(['50', '550', '200', '0']);
  });

  it('includes uninitialized low stock, excludes equal thresholds and inactive products, and paginates', async () => {
    await api('patch', `/products/${products[0]}`).send({ minimumStock: '101' }).expect(200);
    await api('patch', `/products/${products[1]}`).send({ minimumStock: '100' }).expect(200);
    await api('patch', `/products/${products[2]}`).send({ minimumStock: '101', status: 'INACTIVE' }).expect(200);
    const uninitialized = await api('post', '/products').send({ name: 'Uninitialized', sku: 'NO-STOCK', unit: 'KG', purchasePrice: '1', sellingPrice: '2', minimumStock: '1' }).expect(201);
    const rows = (await api('get', '/dashboard/low-stock').expect(200)).body.data;
    expect(rows.map((row: any) => row.productId).sort()).toEqual([products[0], uninitialized.body.data.id].sort());
    expect(rows.find((row: any) => row.productId === uninitialized.body.data.id).quantity).toBe('0');
    expect((await api('get', '/dashboard/low-stock?limit=1&offset=1').expect(200)).body.data).toEqual([rows[1]]);
    expect((await api('get', '/dashboard/summary').expect(200)).body.data).toMatchObject({ productCount: 3, lowStockCount: 2 });
  });

  it('validates dashboard queries and enforces active membership on every endpoint', async () => {
    for (const query of ['from=2026-02-30', 'from=invalid', 'to=2026-09-20T00:00:00Z']) await api('get', `/dashboard/sales?${query}`).expect(422);
    for (const query of ['from=2026-09-21&to=2026-09-20', 'from=2025-01-01&to=2026-09-20']) await api('get', `/dashboard/sales?${query}`).expect(400);
    for (const query of ['limit=0', 'limit=101', 'limit=1.5', 'offset=-1', 'offset=100001']) await api('get', `/dashboard/low-stock?${query}`).expect(422);
    await api('get', '/dashboard/top-products?limit=101').expect(422);
    await api('get', '/dashboard/sales?businessId=other').expect(422);
    await request(app.getHttpServer()).get('/api/dashboard/summary').set('Authorization', `Bearer ${token}`).expect(400);
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'MEMBER' } });
    for (const path of ['summary', 'sales', 'purchases', 'low-stock', 'top-products']) {
      await api('get', `/dashboard/${path}`).expect(200);
      await api('get', `/dashboard/${path}`, 'not-a-member').expect(403);
      await request(app.getHttpServer()).get(`/api/dashboard/${path}`).expect(401);
    }
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { isActive: false } });
    for (const path of ['summary', 'sales', 'purchases', 'low-stock', 'top-products']) await api('get', `/dashboard/${path}`).expect(403);
  });

  it('rejects a disabled user with an existing access token on all protected modules', async () => {
    await prisma.user.update({ where: { id: userId }, data: { isActive: false } });
    for (const path of ['/auth/me', `/businesses/${businessId}`, '/products', '/inventory', '/suppliers', '/purchases', '/customers', '/sales', '/dashboard/summary']) { const response = await api('get', path); expect(response.status, path).toBe(401); }
    await api('post', '/sales').send(input()).expect(401);
    await request(app.getHttpServer()).post('/api/auth/refresh').send({ refreshToken }).expect(401);
    expect(await prisma.sale.count({ where: { businessId } })).toBe(0);
  });

  it('rounds purchase lines before summing and rolls back a multi-item stock overflow', async () => {
    const supplier = await api('post', '/suppliers').send({ name: 'Rounding supplier' }).expect(201);
    const purchase = await api('post', '/purchases').send({ supplierId: supplier.body.data.id, purchaseDate: '2026-09-20', items: products.slice(0, 2).map((productId) => ({ productId, quantity: '0.125', purchasePrice: '0.12' })) }).expect(201);
    expect(purchase.body.data.total).toBe('0.04');
    expect(purchase.body.data.items.map((item: any) => item.lineTotal)).toEqual(['0.02', '0.02']);
    await api('post', '/inventory/adjustments').send({ productId: products[1], type: 'ADJUSTMENT_IN', quantity: '999999899.874' }).expect(201);
    const before = await prisma.inventory.findMany({ where: { businessId }, orderBy: { id: 'asc' } });
    const ledgerCount = await prisma.inventoryTransaction.count({ where: { businessId } });
    await api('post', '/purchases').send({ supplierId: supplier.body.data.id, purchaseDate: '2026-09-20', items: products.slice(0, 2).map((productId) => ({ productId, quantity: '1', purchasePrice: '1' })) }).expect(400);
    expect(await prisma.purchase.count({ where: { businessId } })).toBe(1);
    expect(await prisma.purchaseItem.count({ where: { purchase: { businessId } } })).toBe(2);
    expect(await prisma.inventory.findMany({ where: { businessId }, orderBy: { id: 'asc' } })).toEqual(before);
    expect(await prisma.inventoryTransaction.count({ where: { businessId } })).toBe(ledgerCount);
    await api('post', '/purchases').send({ supplierId: supplier.body.data.id, purchaseDate: '2026-09-20', items: [{ productId: products[0], quantity: '999999999', purchasePrice: '9999999999' }] }).expect(400);
  });

  it('rejects null updates, oversized amounts, and owner demotion without server errors', async () => {
    const supplier = await api('post', '/suppliers').send({ name: 'Validation supplier' }).expect(201);
    for (const path of [`/suppliers/${supplier.body.data.id}`, `/products/${products[0]}`, `/businesses/${businessId}`]) await api('patch', path).send({ name: '   ' }).expect(422);
    for (const field of ['name', 'phone', 'email', 'contactName', 'address', 'status']) await api('patch', `/suppliers/${supplier.body.data.id}`).send({ [field]: null }).expect(422);
    for (const field of ['name', 'barcode', 'purchasePrice', 'sellingPrice', 'minimumStock', 'status']) await api('patch', `/products/${products[0]}`).send({ [field]: null }).expect(422);
    for (const field of ['name', 'email', 'phone', 'address']) await api('patch', `/businesses/${businessId}`).send({ [field]: null }).expect(422);
    await api('patch', `/products/${products[0]}`).send({ purchasePrice: '10000000000' }).expect(422);
    await api('patch', `/products/${products[0]}`).send({ minimumStock: '1000000000' }).expect(422);
    await api('patch', `/businesses/${businessId}/users/${userId}`).send({ role: 'MEMBER' }).expect(403);
    expect((await prisma.businessUser.findUniqueOrThrow({ where: { businessId_userId: { businessId, userId } } })).role).toBe('OWNER');
  });

  it('serializes opposite-order multi-product purchases and sales without deadlocks or overselling', async () => {
    const supplier = await api('post', '/suppliers').send({ name: 'Concurrent supplier' }).expect(201);
    const purchaseItems = products.slice(0, 2).map((productId) => ({ productId, quantity: '10', purchasePrice: '1' }));
    const purchase = (items: typeof purchaseItems) => api('post', '/purchases').send({ supplierId: supplier.body.data.id, purchaseDate: '2026-09-20', items });
    expect((await Promise.all([purchase(purchaseItems), purchase([...purchaseItems].reverse())])).map((response) => response.status)).toEqual([201, 201]);
    const saleItems = products.slice(0, 2).map((productId) => ({ productId, quantity: '80', sellingPrice: '1' }));
    const sale = (items: typeof saleItems) => api('post', '/sales').send({ ...input(), items });
    expect((await Promise.all([sale(saleItems), sale([...saleItems].reverse())])).map((response) => response.status).sort()).toEqual([201, 400]);
    for (const productId of products.slice(0, 2)) expect((await api('get', `/inventory/${productId}`).expect(200)).body.data.quantity).toBe('40');
  });

  it('verifies login, safe identity responses, logout, and duplicate business conflicts', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const login = await request(app.getHttpServer()).post('/api/auth/login').send({ email: user.email, password: 'Test-password-123!' }).expect(201);
    expect(login.body.data.user).not.toHaveProperty('passwordHash');
    await api('patch', '/auth/me').send({ name: ' ' }).expect(422);
    const updatedProfile = await api('patch', '/auth/me').send({ name: 'Updated Sales Test', phone: '5551234567' }).expect(200);
    expect(updatedProfile.body.data).toMatchObject({ id: userId, name: 'Updated Sales Test', phone: '5551234567' });
    expect(updatedProfile.body.data).not.toHaveProperty('passwordHash');
    const me = await api('get', '/auth/me').expect(200);
    expect(me.body.data).toMatchObject({ id: userId, isActive: true });
    expect(me.body.data).toMatchObject({ name: 'Updated Sales Test', phone: '5551234567' });
    expect(me.body.data).not.toHaveProperty('passwordHash');
    const members = await api('get', `/businesses/${businessId}/users`).expect(200);
    expect(members.body.data[0].user).not.toHaveProperty('passwordHash');
    await request(app.getHttpServer()).post('/api/auth/login').send({ email: user.email, password: 'Wrong-password-123!' }).expect(401);
    await request(app.getHttpServer()).post('/api/auth/logout').send({ refreshToken: login.body.data.refreshToken }).expect(201);
    await request(app.getHttpServer()).post('/api/auth/refresh').send({ refreshToken: login.body.data.refreshToken }).expect(401);
    const business = await prisma.business.findUniqueOrThrow({ where: { id: businessId } });
    const duplicate = await api('post', '/businesses').send({ name: 'Duplicate', slug: business.slug }).expect(409);
    expect(JSON.stringify(duplicate.body)).not.toContain('Prisma');
  });

  it('saves supplier catalogs and purchase files and excludes unassigned products', async () => {
    await api('patch', `/products/${products[0]}`).send({ category: 'Glass' }).expect(200);
    const supplier = (await api('post', '/suppliers').send({ name: 'Glass supplier', categories: ['Glass'], productIds: [products[1]] }).expect(201)).body.data;
    expect(supplier.categories).toEqual(['Glass']);
    expect(supplier.productIds).toEqual([products[1]]);
    const attachment = { name: 'supplier-invoice.pdf', mimeType: 'application/pdf', base64: testPdf().toString('base64') };
    const payload = { requestId: randomUUID(), supplierId: supplier.id, purchaseDate: '2026-10-12', attachment, items: [{ productId: products[0], quantity: '1', purchasePrice: '5' }] };
    const saved = (await api('post', '/purchases').send(payload).expect(201)).body.data;
    expect(saved.attachment.url).toMatch(/^\/files\/[a-f0-9]{64}\/original$/);
    expect(saved.attachment).not.toHaveProperty('base64');
    await api('get', saved.attachment.thumbnailUrl).expect(200);
    expect((await api('get', `/purchases/${saved.id}`).expect(200)).body.data.attachment).toEqual(saved.attachment);
    expect((await api('post', '/purchases').send(payload).expect(201)).body.data.id).toBe(saved.id);
    expect((await api('get', '/purchases').expect(200)).body.data[0].attachment).toBeUndefined();
    await api('post', '/purchases').send({ ...payload, requestId: randomUUID(), items: [{ productId: products[1], quantity: '1', purchasePrice: '5' }] }).expect(201);
    await api('post', '/purchases').send({ ...payload, requestId: randomUUID(), items: [{ productId: products[2], quantity: '1', purchasePrice: '5' }] }).expect(400);
    await api('patch', `/suppliers/${supplier.id}`).send({ productIds: [randomUUID()] }).expect(400);
    await api('post', '/purchases').send({ ...payload, requestId: randomUUID(), attachment: { ...attachment, base64: 'not base64!' } }).expect(422);
    await api('patch', `/suppliers/${supplier.id}`).send({ categories: [], productIds: [] }).expect(200);
    await api('post', '/purchases').send({ ...payload, requestId: randomUUID(), attachment: undefined, items: [{ productId: products[2], quantity: '1', purchasePrice: '5' }] }).expect(201);
    await api('patch', `/businesses/${businessId}/pricing-access`).send({ membersCanViewPurchasePrice: false }).expect(200);
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'MEMBER' } });
    expect((await api('get', `/purchases/${saved.id}`).expect(200)).body.data.attachment).toBeUndefined();
  });

  it('enforces ownership and manager permissions in the older inventory and purchase APIs', async () => {
    const supplier = await api('post', '/suppliers').send({ name: 'Scoped supplier' }).expect(201);
    const payload = { supplierId: supplier.body.data.id, purchaseDate: '2026-09-20', items: [{ productId: products[0], quantity: '1', purchasePrice: '1' }] };
    const purchase = await api('post', '/purchases').send(payload).expect(201);
    const other = await api('post', '/businesses').send({ name: 'Other tenant', slug: randomUUID() }).expect(201);
    const otherId = other.body.data.id;
    businessIds.push(otherId);
    for (const path of [`/products/${products[0]}`, `/inventory/${products[0]}`, `/inventory/${products[0]}/history`, `/suppliers/${supplier.body.data.id}`, `/purchases/${purchase.body.data.id}`]) await api('get', path, otherId).expect(404);
    await api('patch', `/suppliers/${supplier.body.data.id}`, otherId).send({ name: 'Forbidden' }).expect(404);
    await api('patch', `/purchases/${purchase.body.data.id}`, otherId).send({ note: 'Forbidden' }).expect(404);
    await api('post', '/purchases', otherId).send(payload).expect(404);
    for (const path of ['/products', '/inventory', '/suppliers', '/purchases']) expect((await api('get', path, otherId).expect(200)).body.data).toEqual([]);
    await api('post', '/purchases').send({ ...payload, purchaseDate: '2026-02-30' }).expect(422);
    await api('post', '/sales').send({ ...input(), saleDate: '2026-02-30' }).expect(422);
    await api('patch', `/purchases/${purchase.body.data.id}`).send({ items: [] }).expect(422);
    await api('patch', `/purchases/${purchase.body.data.id}`).send({ purchaseDate: null }).expect(422);
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'MEMBER' } });
    await api('post', '/purchases').send(payload).expect(403);
    await api('post', '/inventory/adjustments').send({ productId: products[0], type: 'DAMAGE', quantity: '1' }).expect(403);
    await api('patch', `/products/${products[0]}`).send({ name: 'Forbidden' }).expect(403);
    await api('delete', `/suppliers/${supplier.body.data.id}`).expect(403);
    await api('patch', `/businesses/${businessId}`).send({ name: 'Forbidden' }).expect(403);
    await api('get', `/businesses/${otherId}/users`).expect(200);
  });

  it('publishes all dashboard operations and query constraints in OpenAPI', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().addBearerAuth().build());
    for (const path of ['summary', 'sales', 'purchases', 'low-stock', 'top-products']) {
      const operation = document.paths[`/api/dashboard/${path}`].get!;
      expect(operation.security).toEqual([{ bearer: [] }]);
      expect(operation.parameters).toContainEqual(expect.objectContaining({ name: 'X-Business-Id', required: true }));
    }
    expect(document.paths['/api/dashboard/sales'].get!.parameters).toContainEqual(expect.objectContaining({ name: 'from' }));
    expect(document.paths['/api/dashboard/low-stock'].get!.parameters).toContainEqual(expect.objectContaining({ name: 'limit' }));
  });

  it('allows only one concurrent refresh and rejects replay of the consumed token', async () => {
    const refresh = () => request(app.getHttpServer()).post('/api/auth/refresh').send({ refreshToken });
    const results = await Promise.all([refresh(), refresh()]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 401]);
    await refresh().expect(401);
    expect(await prisma.refreshToken.count({ where: { userId, revokedAt: null } })).toBe(1);
    const replacement = results.find((result) => result.status === 201)!.body.data.refreshToken;
    await request(app.getHttpServer()).post('/api/auth/refresh').send({ refreshToken: replacement }).expect(201);
    expect(await prisma.refreshToken.count({ where: { userId, revokedAt: null } })).toBe(1);
  });

  it('verifies 100 + 50 - 20 = 130, rejects oversell, and preserves immutable items', async () => {
    const supplier = await api('post', '/suppliers').send({ name: 'Supplier Test' }).expect(201);
    await api('post', '/purchases').send({ supplierId: supplier.body.data.id, purchaseDate: '2026-09-20', items: [{ productId: products[0], quantity: '50', purchasePrice: '40' }] }).expect(201);
    const sale = await api('post', '/sales').send(input()).expect(201);
    expect(sale.body.data.total).toBe('1000');
    expect(sale.body.data.paymentMethod).toBe('CASH');
    await api('post', '/sales').send(input('200')).expect(400);
    const stock = await api('get', `/inventory/${products[0]}`).expect(200);
    expect(stock.body.data.quantity).toBe('130');
    const ledger = await api('get', `/inventory/${products[0]}/history`).expect(200);
    expect(ledger.body.data.filter((entry: { type: string }) => entry.type === 'SALE')).toMatchObject([{ quantity: '-20', balanceAfter: '130', note: `Sale ${sale.body.data.id}` }]);
    await api('patch', `/sales/${sale.body.data.id}`).send({ items: input().items }).expect(422);
    await api('patch', `/sales/${sale.body.data.id}`).send({ customerId, total: '1', status: 'CANCELLED' }).expect(422);
    await api('patch', `/sales/${sale.body.data.id}`).send({ note: 'Receipt issued', invoiceNumber: 'UPDATED' }).expect(200);
    const detail = await api('get', `/sales/${sale.body.data.id}`).expect(200);
    expect(detail.body.data).toMatchObject({ note: 'Receipt issued', invoiceNumber: 'UPDATED', total: '1000' });
    const history = await api('get', `/sales?customerId=${customerId}`).expect(200);
    expect(history.body.data).toHaveLength(1);
  });

  it('adjusts stock by count, addition and removal, never below zero, and refuses a count when stock moved', async () => {
    const adjust = (body: Record<string, string>) => api('post', '/inventory/adjustments').send({ productId: products[0], ...body });
    await adjust({ type: 'ADJUSTMENT_OUT', quantity: '3.5', note: 'Counted 96.5', expectedQuantity: '100' }).expect(201);
    await adjust({ type: 'ADJUSTMENT_IN', quantity: '1', expectedQuantity: '100' }).expect(409);
    await adjust({ type: 'DAMAGE', quantity: '96.501' }).expect(400);
    await adjust({ type: 'EXPIRED', quantity: '1.5', note: 'Past date' }).expect(201);
    await adjust({ type: 'ADJUSTMENT_IN', quantity: '5', note: 'Count correction' }).expect(201);
    await adjust({ type: 'ADJUSTMENT_IN', quantity: '1', expectedQuantity: '1.2345' }).expect(422);
    const stock = await api('get', `/inventory/${products[0]}`).expect(200);
    expect(stock.body.data.quantity).toBe('100');
    const ledger = await api('get', `/inventory/${products[0]}/history`).expect(200);
    expect(ledger.body.data.map((entry: { type: string; quantity: string; balanceAfter: string; note: string | null }) => [entry.type, entry.quantity, entry.balanceAfter, entry.note])).toEqual([
      ['ADJUSTMENT_IN', '5', '100', 'Count correction'],
      ['EXPIRED', '-1.5', '95', 'Past date'],
      ['ADJUSTMENT_OUT', '-3.5', '96.5', 'Counted 96.5'],
      ['OPENING_STOCK', '100', '100', null],
    ]);
  });

  it('counts a dozen product in whole pieces after a single piece was sold', async () => {
    const product = (await api('post', '/products').send({ name: 'Glass knobs', sku: 'KNOB-DOZEN', unit: 'DOZEN', purchasePrice: '100', sellingPrice: '150', minimumStock: '0' }).expect(201)).body.data;
    await api('post', '/inventory/opening-stock').send({ productId: product.id, quantity: '2' }).expect(201);
    await api('post', '/sales').send({ ...input(), items: [{ productId: product.id, quantity: '1', sellingPrice: '15', unit: 'PIECE' }] }).expect(201);
    const count = async (quantity: string, reason: 'COUNT_CORRECTION' | 'DAMAGE' = 'COUNT_CORRECTION') => {
      const shown = (await api('get', `/inventory/${product.id}`).expect(200)).body.data.quantity;
      const plan = planStockAdjustment({ productId: product.id, mode: 'count', quantity, reason, currentStock: shown, unit: 'DOZEN', piecesPerUnit: product.piecesPerUnit });
      if (!plan.ok) throw new Error(plan.error);
      return { shown, plan, response: await api('post', '/inventory/adjustments').send(plan.request) };
    };

    // 23 pieces: the count is checked and saved in pieces.
    const first = await count('2');
    expect(first.shown).toBe('1.9166666666666666667');
    expect(first.plan.request).toMatchObject({ quantity: '1', unit: 'PIECE', expectedQuantity: '23' });
    expect(first.response.status).toBe(201);
    expect(first.response.body.data.balanceAfter).toBe('2');
    // A stale count of 23 pieces is still refused, and says so in pieces.
    const stale = await api('post', '/inventory/adjustments').send(first.plan.request).expect(409);
    expect(stale.body.error.message).toMatch(/it is now 24 pieces/);

    await api('post', '/sales').send({ ...input(), items: [{ productId: product.id, quantity: '1', sellingPrice: '15', unit: 'PIECE' }] }).expect(201);
    expect((await count('0', 'DAMAGE')).response.status).toBe(201);
    expect((await prisma.inventory.findUniqueOrThrow({ where: { productId: product.id } })).quantity.toString()).toBe('0');
    const ledger = await api('get', `/inventory/${product.id}/history`).expect(200);
    expect(ledger.body.data.slice(0, 1).map((entry: { type: string; quantity: string; note: string }) => [entry.type, entry.quantity, entry.note])).toEqual([['DAMAGE', '-1.9166666666666666667', 'Counted 0']]);
  });

  it('rolls back the sale, first item and ledger when item two of three oversells', async () => {
    const before = await prisma.inventory.findMany({ where: { businessId }, orderBy: { productId: 'asc' } });
    const sale = input();
    sale.items = products.map((productId, index) => ({ productId, quantity: index === 1 ? '200' : '10', sellingPrice: '5.00' }));
    await api('post', '/sales').send(sale).expect(400);
    expect(await prisma.sale.count({ where: { businessId } })).toBe(0);
    expect(await prisma.saleItem.count({ where: { productId: { in: products } } })).toBe(0);
    expect(await prisma.inventoryTransaction.count({ where: { businessId, type: 'SALE' } })).toBe(0);
    const after = await prisma.inventory.findMany({ where: { businessId }, orderBy: { productId: 'asc' } });
    expect(after).toEqual(before);
  });

  it('serializes competing sales so only one can consume the available balance', async () => {
    const results = await Promise.all([api('post', '/sales').send(input('80')), api('post', '/sales').send(input('80'))]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 400]);
    const stock = await prisma.inventory.findUniqueOrThrow({ where: { productId: products[0] } });
    expect(stock.quantity.toString()).toBe('20');
    expect(await prisma.sale.count({ where: { businessId } })).toBe(1);
    expect(await prisma.inventoryTransaction.count({ where: { businessId, type: 'SALE' } })).toBe(1);
  });

  it('enforces customer lifecycle and preserves historical sales', async () => {
    const sale = await api('post', '/sales').send(input()).expect(201);
    await api('patch', `/customers/${customerId}`).send({ name: 'Renamed Customer' }).expect(200);
    await api('delete', `/customers/${customerId}`).expect(200);
    // Only the built-in walk-in customer stays active.
    expect((await api('get', '/customers').expect(200)).body.data.map((customer: any) => customer.isWalkIn)).toEqual([true]);
    expect((await api('get', '/customers?status=INACTIVE').expect(200)).body.data).toHaveLength(1);
    expect((await api('get', `/customers/${customerId}`).expect(200)).body.data.status).toBe('INACTIVE');
    await api('post', '/sales').send(input()).expect(409);
    expect((await api('get', `/sales/${sale.body.data.id}`).expect(200)).body.data.customer.status).toBe('INACTIVE');
    await api('patch', `/customers/${customerId}`).send({ status: 'ACTIVE' }).expect(200);
    await api('post', '/sales').send(input()).expect(201);
  });

  it('rejects cross-tenant references and unauthorized reads/writes', async () => {
    const other = await api('post', '/businesses').send({ name: 'Other Test', slug: randomUUID() }).expect(201);
    const otherId = other.body.data.id;
    businessIds.push(otherId);
    const sale = await api('post', '/sales').send(input()).expect(201);
    await api('get', `/customers/${customerId}`, otherId).expect(404);
    await api('patch', `/customers/${customerId}`, otherId).send({ name: 'Wrong tenant' }).expect(404);
    await api('delete', `/customers/${customerId}`, otherId).expect(404);
    await api('get', `/sales/${sale.body.data.id}`, otherId).expect(404);
    await api('patch', `/sales/${sale.body.data.id}`, otherId).send({ note: 'Wrong tenant' }).expect(404);
    await api('post', '/sales', otherId).send(input()).expect(404);
    const otherCustomer = await api('post', '/customers', otherId).send({ name: 'Other Customer' }).expect(201);
    await api('post', '/sales').send({ ...input(), customerId: otherCustomer.body.data.id }).expect(404);
    await api('post', '/sales', otherId).send({ ...input(), customerId: otherCustomer.body.data.id }).expect(404);
    await api('get', '/customers', 'not-a-member').expect(403);
    await request(app.getHttpServer()).get('/api/sales').expect(401);
    await request(app.getHttpServer()).get('/api/customers').set('Authorization', `Bearer ${token}`).expect(400);
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'MEMBER' } });
    await api('get', '/sales').expect(200);
    await api('get', '/customers').expect(200);
    await api('post', '/sales').send(input()).expect(403);
    await api('patch', `/sales/${sale.body.data.id}`).send({ note: 'Denied' }).expect(403);
    await api('post', '/customers').send({ name: 'Denied' }).expect(403);
    await api('delete', `/customers/${customerId}`).expect(403);
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { isActive: false } });
    await api('get', '/sales').expect(403);
    await api('get', '/customers').expect(403);
  });

  it('validates payment method, item values, duplicates and product status', async () => {
    await api('post', '/sales').send({ ...input(), paymentMethod: 'INVALID' }).expect(422);
    await api('post', '/sales').send({ ...input(), items: [] }).expect(422);
    await api('post', '/sales').send(input('0')).expect(400);
    await api('post', '/sales').send(input('-1')).expect(422);
    await api('post', '/sales').send({ ...input(), items: [{ ...input().items[0], sellingPrice: '0' }] }).expect(400);
    await api('post', '/sales').send({ ...input(), items: [...input().items, ...input().items] }).expect(400);
    await api('delete', `/products/${products[0]}`).expect(200);
    await api('post', '/sales').send(input()).expect(409);
    expect(await prisma.sale.count({ where: { businessId } })).toBe(0);
  });

  it('numbers sales and purchases per financial year with no gaps, under concurrency and retries', async () => {
    const first = (await api('post', '/sales').send(input('1')).expect(201)).body.data;
    expect(first).toMatchObject({ documentNumber: 'INV/2026-27/0001', financialYear: '2026-27', documentSeq: 1, invoiceNumber: 'SALE-TEST' });

    // A sale that fails on stock rolls back and uses no number.
    const failed = await api('post', '/sales').send(input('100000'));
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect((await api('post', '/sales').send(input('1')).expect(201)).body.data.documentNumber).toBe('INV/2026-27/0002');

    // Concurrent sales receive distinct, consecutive numbers.
    const concurrent = await Promise.all(Array.from({ length: 6 }, () => api('post', '/sales').send({ ...input('1'), requestId: randomUUID() })));
    expect(concurrent.map((response) => response.status)).toEqual(Array(6).fill(201));
    expect(concurrent.map((response) => response.body.data.documentSeq).sort((a: number, b: number) => a - b)).toEqual([3, 4, 5, 6, 7, 8]);

    // The same request sent twice at once creates one sale with one number.
    const requestId = randomUUID();
    const retried = await Promise.all([api('post', '/sales').send({ ...input('1'), requestId }), api('post', '/sales').send({ ...input('1'), requestId })]);
    expect(retried.map((response) => response.body.data.documentNumber)).toEqual(['INV/2026-27/0009', 'INV/2026-27/0009']);

    // Each financial year has its own series, split at midnight IST on 1 April.
    expect((await api('post', '/sales').send({ ...input('1'), saleDate: '2026-03-31T18:29:00Z' }).expect(201)).body.data.documentNumber).toBe('INV/2025-26/0001');

    // A new prefix continues the same sequence; invalid prefixes are rejected.
    await api('patch', `/businesses/${businessId}`).send({ invoicePrefix: 'gs' }).expect(200);
    expect((await api('post', '/sales').send(input('1')).expect(201)).body.data.documentNumber).toBe('GS/2026-27/0010');
    await api('patch', `/businesses/${businessId}`).send({ invoicePrefix: 'GSTX' }).expect(400);

    // Lists include and search the number.
    expect((await api('get', '/sales?search=0002').expect(200)).body.data.map((sale: { documentNumber: string }) => sale.documentNumber)).toEqual(['INV/2026-27/0002']);

    // A numbered sale keeps its financial year; future dates are rejected.
    await api('patch', `/sales/${first.id}`).send({ saleDate: '2026-03-31T18:00:00Z' }).expect(400);
    expect((await api('patch', `/sales/${first.id}`).send({ saleDate: '2026-10-01', invoiceNumber: 'REF-1' }).expect(200)).body.data).toMatchObject({ documentNumber: 'INV/2026-27/0001', invoiceNumber: 'REF-1' });
    await api('post', '/sales').send({ ...input('1'), saleDate: new Date(Date.now() + 3 * 86400000).toISOString() }).expect(400);

    // Purchases have their own series and keep the supplier's invoice number.
    const supplier = (await api('post', '/suppliers').send({ name: 'Numbering supplier' }).expect(201)).body.data;
    const purchase = (await api('post', '/purchases').send({ supplierId: supplier.id, invoiceNumber: 'SUP-77', purchaseDate: '2026-09-20', items: [{ productId: products[1], quantity: '1', purchasePrice: '10' }] }).expect(201)).body.data;
    expect(purchase).toMatchObject({ documentNumber: 'PUR/2026-27/0001', invoiceNumber: 'SUP-77' });

    // Counters hold exactly the numbers that were issued.
    const counters = await prisma.documentCounter.findMany({ where: { businessId }, orderBy: [{ series: 'asc' }, { financialYear: 'asc' }] });
    expect(counters.map((counter) => [counter.series, counter.financialYear, counter.lastNumber])).toEqual([['PURCHASE', '2026-27', 1], ['SALE', '2025-26', 1], ['SALE', '2026-27', 10]]);
  });

  it('stores the GST profile of the shop, customers and suppliers and shares it with devices', async () => {
    await api('patch', `/businesses/${businessId}`).send({ gstin: '27aapfu0939f1zv', address: 'Shop 4, Main Road, Pune', phone: '+91 98765 43210' }).expect(200);
    expect((await api('get', `/businesses/${businessId}`).expect(200)).body.data).toMatchObject({ gstin: '27AAPFU0939F1ZV', stateCode: '27' });
    await api('patch', `/businesses/${businessId}`).send({ stateCode: '29' }).expect(400);
    await api('patch', `/businesses/${businessId}`).send({ gstin: '27AAPFU0939F1ZW' }).expect(422);
    await api('patch', `/businesses/${businessId}`).send({ email: '' }).expect(200);

    const customer = (await api('post', '/customers').send({ name: 'GST customer', gstin: '27 aapfu0939f1zv' }).expect(201)).body.data;
    expect(customer.gstin).toBe('27AAPFU0939F1ZV');
    expect((await api('patch', `/customers/${customer.id}`).send({ gstin: '' }).expect(200)).body.data.gstin).toBeNull();
    await api('post', '/customers').send({ name: 'Mistyped GSTIN', gstin: '27AAPFU0939F1ZW' }).expect(422);
    const supplier = (await api('post', '/suppliers').send({ name: 'GST supplier', gstin: '27AAPFU0939F1ZV' }).expect(201)).body.data;
    expect(supplier.gstin).toBe('27AAPFU0939F1ZV');

    // Contacts created offline are validated the same way when they sync.
    const offline = { operationId: randomUUID(), entityId: randomUUID(), entity: 'customers', action: 'create', payload: { name: 'Offline GST customer', gstin: '27aapfu0939f1zv' } };
    expect((await api('post', '/sync/push').send(offline).expect(201)).body.data.record.gstin).toBe('27AAPFU0939F1ZV');
    await api('post', '/sync/push').send({ ...offline, operationId: randomUUID(), entityId: randomUUID(), payload: { name: 'Bad', gstin: 'GSTIN' } }).expect(422);

    const snapshot = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(snapshot.business).toMatchObject({ gstin: '27AAPFU0939F1ZV', stateCode: '27', address: 'Shop 4, Main Road, Pune', phone: '+91 98765 43210', email: null, invoicePrefix: 'INV', purchasePrefix: 'PUR' });
  });

  it('copies GST details and HSN codes onto each sale so issued invoices never change', async () => {
    // HSN codes are optional, stored as digits, and validated directly and when synced from a device.
    expect((await api('patch', `/products/${products[0]}`).send({ hsnCode: ' 7005 29 ', gstRate: '18' }).expect(200)).body.data.hsnCode).toBe('700529');
    await api('patch', `/products/${products[1]}`).send({ hsnCode: '70052' }).expect(422);
    const offlineProduct = { operationId: randomUUID(), entityId: randomUUID(), entity: 'products', action: 'create', payload: { name: 'Offline glass', sku: 'GLASS-OFF', unit: 'KG', purchasePrice: '40', sellingPrice: '50', minimumStock: '0', hsnCode: '70052910' } };
    expect((await api('post', '/sync/push').send(offlineProduct).expect(201)).body.data.record.hsnCode).toBe('70052910');
    await api('post', '/sync/push').send({ ...offlineProduct, operationId: randomUUID(), entityId: randomUUID(), payload: { ...offlineProduct.payload, sku: 'GLASS-BAD', hsnCode: 'HSN' } }).expect(422);

    // A shop without a GSTIN issues bills of supply.
    expect((await api('post', '/sales').send(input('1')).expect(201)).body.data).toMatchObject({ sellerGstin: null, buyerGstin: null, taxType: 'UNREGISTERED' });

    await api('patch', `/businesses/${businessId}`).send({ gstin: '27AAPFU0939F1ZV' }).expect(200);
    const counter = (await api('post', '/sales').send(input('1')).expect(201)).body.data;
    expect(counter).toMatchObject({ sellerGstin: '27AAPFU0939F1ZV', sellerStateCode: '27', buyerGstin: null, placeOfSupply: '27', taxType: 'INTRA_STATE' });
    expect(counter.items[0]).toMatchObject({ hsnCode: '700529', gstRate: '18', taxAmount: '9' });

    const buyer = (await api('post', '/customers').send({ name: 'Karnataka builder', gstin: '29AAPFU0939F1ZR' }).expect(201)).body.data;
    const interState = (await api('post', '/sales').send({ ...input('1'), customerId: buyer.id }).expect(201)).body.data;
    expect(interState).toMatchObject({ buyerGstin: '29AAPFU0939F1ZR', placeOfSupply: '29', taxType: 'INTER_STATE', taxTotal: '9', total: '59' });

    // Later profile edits leave issued invoices unchanged everywhere they are read.
    await api('patch', `/businesses/${businessId}`).send({ gstin: '' }).expect(200);
    await api('patch', `/customers/${buyer.id}`).send({ gstin: '' }).expect(200);
    await api('patch', `/products/${products[0]}`).send({ hsnCode: '' }).expect(200);
    const issued = { sellerGstin: '27AAPFU0939F1ZV', sellerStateCode: '27', buyerGstin: '29AAPFU0939F1ZR', placeOfSupply: '29', taxType: 'INTER_STATE' };
    const reread = (await api('get', `/sales/${interState.id}`).expect(200)).body.data;
    expect(reread).toMatchObject(issued);
    expect(reread.items[0].hsnCode).toBe('700529');
    expect((await api('get', '/sales').expect(200)).body.data.find((sale: any) => sale.id === interState.id)).toMatchObject({ ...issued, items: [expect.objectContaining({ hsnCode: '700529' })] });
    const snapshot = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(snapshot.sales.find((sale: any) => sale.id === interState.id)).toMatchObject({ ...issued, items: [expect.objectContaining({ hsnCode: '700529' })] });
    expect(snapshot.products.find((product: any) => product.id === products[0]).hsnCode).toBeNull();
  });

  it('applies a bill discount before GST and reports revenue net of it', async () => {
    await api('patch', `/products/${products[0]}`).send({ gstRate: '18' }).expect(200);
    await api('patch', `/products/${products[1]}`).send({ gstRate: '5' }).expect(200);
    const now = new Date().toISOString();
    const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
    const items = [{ productId: products[0], quantity: '20', sellingPrice: '50.00' }, { productId: products[1], quantity: '4', sellingPrice: '50.00' }];

    // 10% of 1200 is 120: 100 off the 18% line and 20 off the 5% line.
    const sale = (await api('post', '/sales').send({ ...input(), saleDate: now, items, discountPercent: '10' }).expect(201)).body.data;
    expect(sale).toMatchObject({ subtotal: '1200', discountTotal: '120', discountPercent: '10', taxTotal: '171', total: '1251' });
    expect(sale.items.find((item: any) => item.productId === products[0])).toMatchObject({ lineTotal: '1000', discountAmount: '100', taxAmount: '162' });
    expect(sale.items.find((item: any) => item.productId === products[1])).toMatchObject({ lineTotal: '200', discountAmount: '20', taxAmount: '9' });
    expect((await api('get', '/sales').expect(200)).body.data[0]).toMatchObject({ discountTotal: '120', discountPercent: '10' });

    // Over the subtotal, over 100% and both ways are refused; a malformed value fails validation.
    await api('post', '/sales').send({ ...input(), items, discountAmount: '1200.01' }).expect(400);
    await api('post', '/sales').send({ ...input(), items, discountPercent: '101' }).expect(400);
    await api('post', '/sales').send({ ...input(), items, discountAmount: '10', discountPercent: '5' }).expect(400);
    await api('post', '/sales').send({ ...input(), items, discountPercent: '5.555' }).expect(422);

    // A queued bill is confirmed against the discounted total.
    await api('post', '/sales').send({ ...input(), items, discountAmount: '0.01', expectedTotal: '1389.99', requestId: randomUUID() }).expect(201);

    const range = `from=${today}&to=${today}`;
    const top = (await api('get', `/dashboard/top-products?${range}`).expect(200)).body.data.items;
    expect(top.find((row: any) => row.productId === products[0]).revenue).toBe('900');
    expect(top.find((row: any) => row.productId === products[1]).revenue).toBe('180');
  });

  it('charges GST on sales and purchases only when chosen, and stores the choice on the bill', async () => {
    await api('patch', `/products/${products[0]}`).send({ gstRate: '18' }).expect(200);
    const now = new Date().toISOString();
    const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);

    // A shop without a GSTIN cannot charge GST on a sale; without GST it sells as before.
    const refused = await api('post', '/sales').send({ ...input('1'), chargeGst: true }).expect(400);
    expect(refused.body.error.message).toContain('GSTIN');
    await api('post', '/sales').send({ ...input('1'), chargeGst: 'false' }).expect(422);
    await api('post', '/purchases').send({ supplierId: 'none', purchaseDate: '2026-09-20', chargeGst: 1, items: [{ productId: products[0], quantity: '1', purchasePrice: '1' }] }).expect(422);
    expect((await api('post', '/sales').send({ ...input('1'), chargeGst: false }).expect(201)).body.data).toMatchObject({ chargeGst: false, taxTotal: '0', total: '50', taxType: 'UNREGISTERED' });

    await api('patch', `/businesses/${businessId}`).send({ gstin: '27AAPFU0939F1ZV' }).expect(200);
    const noGst = (await api('post', '/sales').send({ ...input('2'), saleDate: now, chargeGst: false, expectedTotal: '100.00', requestId: randomUUID() }).expect(201)).body.data;
    expect(noGst).toMatchObject({ chargeGst: false, subtotal: '100', taxTotal: '0', total: '100', taxType: 'INTRA_STATE', sellerGstin: '27AAPFU0939F1ZV' });
    expect(noGst.documentNumber).toMatch(/^INV\//);
    expect(noGst.items[0]).toMatchObject({ gstRate: '0', taxAmount: '0' });
    const withGst = (await api('post', '/sales').send({ ...input('2'), saleDate: now, chargeGst: true }).expect(201)).body.data;
    expect(withGst).toMatchObject({ chargeGst: true, taxTotal: '18', total: '118' });
    // A bill queued by an older app (no choice sent) is charged as before and its total still matches.
    expect((await api('post', '/sales').send({ ...input('2'), saleDate: now, expectedTotal: '118.00', requestId: randomUUID() }).expect(201)).body.data).toMatchObject({ chargeGst: true, taxTotal: '18' });

    const supplier = (await api('post', '/suppliers').send({ name: 'GST Supplier' }).expect(201)).body.data;
    const purchase = { supplierId: supplier.id, purchaseDate: now, items: [{ productId: products[0], quantity: '10', purchasePrice: '40' }] };
    const plainPurchase = (await api('post', '/purchases').send({ ...purchase, chargeGst: false }).expect(201)).body.data;
    expect(plainPurchase).toMatchObject({ chargeGst: false, taxTotal: '0', total: '400', items: [expect.objectContaining({ gstRate: '0', taxAmount: '0' })] });
    expect((await api('post', '/purchases').send(purchase).expect(201)).body.data).toMatchObject({ chargeGst: true, taxTotal: '72', total: '472' });

    // The choice is read back everywhere bills are listed, and totals follow it.
    expect((await api('get', '/sales').expect(200)).body.data.find((sale: any) => sale.id === noGst.id)).toMatchObject({ chargeGst: false, taxTotal: '0' });
    expect((await api('get', `/sales/${noGst.id}`).expect(200)).body.data.chargeGst).toBe(false);
    expect((await api('get', '/purchases').expect(200)).body.data.find((row: any) => row.id === plainPurchase.id)).toMatchObject({ chargeGst: false, taxTotal: '0' });
    const snapshot = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(snapshot.sales.find((sale: any) => sale.id === noGst.id).chargeGst).toBe(false);
    expect(snapshot.purchases.find((row: any) => row.id === plainPurchase.id).chargeGst).toBe(false);
    const range = `from=${today}&to=${today}`;
    expect((await api('get', `/dashboard/sales?${range}`).expect(200)).body.data).toMatchObject({ total: '336', count: 3 });
    expect((await api('get', `/dashboard/purchases?${range}`).expect(200)).body.data).toMatchObject({ total: '872', count: 2 });

    // The database refuses tax on a bill that charges no GST.
    await expect(prisma.sale.update({ where: { id: noGst.id }, data: { taxTotal: '1' } })).rejects.toThrow('sales_no_gst_no_tax');
  });

  it('gives every shop one walk-in customer for paid counter sales', async () => {
    const customers = (await api('get', '/customers').expect(200)).body.data;
    const walkIn = customers.find((customer: any) => customer.isWalkIn);
    expect(walkIn).toMatchObject({ id: `walkin_${businessId}`, name: 'Walk-in customer', status: 'ACTIVE', isWalkIn: true });
    expect(customers.filter((customer: any) => customer.isWalkIn)).toHaveLength(1);
    expect(customers.find((customer: any) => customer.id === customerId).isWalkIn).toBeNull();

    // Built in: no edits, no deactivation, also when sent from a device.
    await api('patch', `/customers/${walkIn.id}`).send({ name: 'Cash' }).expect(409);
    await api('delete', `/customers/${walkIn.id}`).expect(409);
    await api('post', '/sync/push').send({ operationId: randomUUID(), entityId: walkIn.id, entity: 'customers', action: 'update', baseRevision: 1, payload: { gstin: '27AAPFU0939F1ZV' } }).expect(409);
    await api('post', '/customers').send({ name: 'Sneaky', isWalkIn: true }).expect(422);

    // Paid in full only; a counter sale in the shop's state.
    await api('patch', `/businesses/${businessId}`).send({ gstin: '27AAPFU0939F1ZV' }).expect(200);
    await api('post', '/sales').send({ ...input('1'), customerId: walkIn.id }).expect(400);
    await api('post', '/sales').send({ ...input('1'), customerId: walkIn.id, amountPaid: '10' }).expect(400);
    const sale = (await api('post', '/sales').send({ ...input('1'), customerId: walkIn.id, amountPaid: '50' }).expect(201)).body.data;
    expect(sale).toMatchObject({ amountPaid: '50', buyerGstin: null, placeOfSupply: '27', taxType: 'INTRA_STATE' });

    expect((await api('get', '/sync/snapshot').expect(200)).body.data.customers.filter((customer: any) => customer.isWalkIn)).toHaveLength(1);
  });

  it('keeps the time a cancellation was done on the phone, and refuses one in the future or before the bill', async () => {
    const billDay = new Date(Date.now() - 3 * 60 * 60_000);
    const sale = (await api('post', '/sales').send({ ...input('1'), saleDate: billDay.toISOString(), paymentMethod: 'CASH', amountPaid: '15' }).expect(201)).body.data;
    await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'r', cancelledAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }).expect(400);
    await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'r', cancelledAt: new Date(billDay.getTime() - 3 * 86_400_000).toISOString() }).expect(400);
    const doneAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const cancelled = (await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'Done offline', cancelledAt: doneAt }).expect(201)).body.data;
    expect(new Date(cancelled.cancelledAt).toISOString()).toBe(doneAt);
    expect(cancelled.payments.find((payment: any) => payment.kind === 'REFUND')).toMatchObject({ amount: '15' });
    expect(new Date(cancelled.payments.find((payment: any) => payment.kind === 'REFUND').paidAt).toISOString()).toBe(doneAt);
  });

  it('cancels sales and purchases: stock reversed, payments refunded, numbers kept', async () => {
    const now = new Date().toISOString();
    const stock = async () => (await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity;
    const sale = (await api('post', '/sales').send({ ...input('20'), saleDate: now, paymentMethod: 'UPI', amountPaid: '300' }).expect(201)).body.data;
    expect(await stock()).toBe('80');

    await api('post', `/sales/${sale.id}/cancel`).send({ reason: '  ' }).expect(422);
    const cancelled = (await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'Customer returned the goods' }).expect(201)).body.data;
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'Customer returned the goods', amountPaid: '0', documentNumber: sale.documentNumber });
    expect(cancelled.cancelledAt).toBeTruthy();
    expect(cancelled.payments.map((payment: any) => [payment.kind, payment.amount, payment.method])).toEqual([['PAYMENT', '300', 'UPI'], ['REFUND', '300', 'UPI']]);
    expect(await stock()).toBe('100');
    expect((await api('get', `/inventory/${products[0]}/history`).expect(200)).body.data.map((row: any) => row.type)).toContain('RETURN_IN');

    // A retry changes nothing; a cancelled bill takes no edits or payments and leaves the totals.
    await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'Again' }).expect(201);
    expect((await api('get', `/sales/${sale.id}`).expect(200)).body.data.payments).toHaveLength(2);
    expect(await stock()).toBe('100');
    await api('patch', `/sales/${sale.id}`).send({ note: 'late note' }).expect(409);
    await api('post', `/sales/${sale.id}/payments`).send({ amount: '1', method: 'CASH', requestId: randomUUID() }).expect(409);
    expect((await api('get', '/dashboard/summary').expect(200)).body.data).toMatchObject({ todaySales: '0', saleCount: 0 });

    // A purchase whose stock was sold cannot be cancelled; it can once that sale is cancelled.
    const supplier = (await api('post', '/suppliers').send({ name: 'Cancel supplier' }).expect(201)).body.data;
    const purchase = (await api('post', '/purchases').send({ supplierId: supplier.id, purchaseDate: now, items: [{ productId: products[0], quantity: '10', purchasePrice: '40' }] }).expect(201)).body.data;
    const bigSale = (await api('post', '/sales').send({ ...input('105'), saleDate: now }).expect(201)).body.data;
    expect(await stock()).toBe('5');
    expect((await api('post', `/purchases/${purchase.id}/cancel`).send({ reason: 'Wrong supplier' }).expect(409)).body.error.message).toMatch(/already been sold/);
    expect(await stock()).toBe('5');
    await api('post', `/sales/${bigSale.id}/cancel`).send({ reason: 'Entered by mistake' }).expect(201);
    const cancelledPurchase = (await api('post', `/purchases/${purchase.id}/cancel`).send({ reason: 'Wrong supplier' }).expect(201)).body.data;
    expect(cancelledPurchase).toMatchObject({ status: 'CANCELLED', documentNumber: purchase.documentNumber, payments: [] });
    expect(await stock()).toBe('100');
    await api('post', `/purchases/${purchase.id}/payments`).send({ amount: '1', method: 'CASH', requestId: randomUUID() }).expect(409);
    expect((await api('get', '/sync/snapshot').expect(200)).body.data.sales.filter((row: any) => row.status === 'CANCELLED')).toHaveLength(2);
  });

  it('keeps a return date sent with the return (a shop moved from a phone), within the bill date and today', async () => {
    const sale = (await api('post', '/sales').send({ ...input('2'), saleDate: '2026-04-10T05:00:00.000Z' }).expect(201)).body.data;
    const item = sale.items[0].id;
    const dated = (await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), returnDate: '2026-05-01T06:30:00.000Z', items: [{ itemId: item, quantity: '1' }] }).expect(201)).body.data;
    expect(dated.returns[0]).toMatchObject({ returnDate: '2026-05-01T06:30:00.000Z', financialYear: '2026-27' });
    expect((await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), returnDate: '2026-04-09T05:00:00.000Z', items: [{ itemId: item, quantity: '1' }] }).expect(400)).body.error.message).toBe('The return date cannot be before the bill date.');
    expect((await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), returnDate: new Date(Date.now() + 3 * 86_400_000).toISOString(), items: [{ itemId: item, quantity: '1' }] }).expect(400)).body.error.message).toMatch(/Return date is in the future/);
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), returnDate: '1 May', items: [{ itemId: item, quantity: '1' }] }).expect(422);
  });

  it('records sales returns as credit notes: stock back, discount and GST reversed, owed amount first, then a refund', async () => {
    await api('patch', `/businesses/${businessId}`).send({ gstin: '27AAPFU0939F1ZV' }).expect(200);
    await api('patch', `/products/${products[0]}`).send({ gstRate: '18' }).expect(200);
    const now = new Date().toISOString();
    const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
    const stock = async (id = products[0]) => (await api('get', `/inventory/${id}`).expect(200)).body.data.quantity;
    // 299.99 less a 10.00 discount (3.33 and 6.67), 18% GST on 96.66 = 17.40: 307.39, of which 300 was paid.
    const sale = (await api('post', '/sales').send({ ...input(), saleDate: now, paymentMethod: 'UPI', amountPaid: '300', chargeGst: true, discountAmount: '10', items: [{ productId: products[0], quantity: '3', sellingPrice: '33.33' }, { productId: products[1], quantity: '4', sellingPrice: '50' }] }).expect(201)).body.data;
    expect(sale).toMatchObject({ total: '307.39', returnedTotal: '0', netTotal: '307.39' });
    const [glass, other] = [products[0], products[1]].map((id) => sale.items.find((item: any) => item.productId === id));
    expect(glass).toMatchObject({ discountAmount: '3.33', taxAmount: '17.4', returnedQuantity: '0' });

    // One of three: 33.33 less 1.11 discount plus 5.80 GST = 38.02. It clears the 7.39 still owed and refunds 30.63 by UPI.
    const requestId = randomUUID();
    const first = (await api('post', `/sales/${sale.id}/returns`).send({ requestId, items: [{ itemId: glass.id, quantity: '1' }], reason: 'Cracked pane' }).expect(201)).body.data;
    expect(first).toMatchObject({ total: '307.39', returnedTotal: '38.02', netTotal: '269.37', amountPaid: '269.37', documentNumber: sale.documentNumber });
    expect(first.returns).toHaveLength(1);
    expect(first.returns[0]).toMatchObject({ subtotal: '33.33', discountTotal: '1.11', taxTotal: '5.8', total: '38.02', refundAmount: '30.63', refundMethod: 'UPI', reason: 'Cracked pane' });
    expect(first.returns[0].documentNumber).toMatch(/^CN\/\d{4}-\d{2}\/0001$/);
    expect(first.returns[0].items[0]).toMatchObject({ saleItemId: glass.id, quantity: '1', stockQuantity: '1', lineTotal: '33.33', discountAmount: '1.11', gstRate: '18', taxAmount: '5.8' });
    expect(first.items.find((item: any) => item.id === glass.id).returnedQuantity).toBe('1');
    expect(first.payments.map((payment: any) => [payment.kind, payment.amount, payment.method])).toEqual([['PAYMENT', '300', 'UPI'], ['REFUND', '30.63', 'UPI']]);
    expect(await stock()).toBe('98');
    const history = (await api('get', `/inventory/${products[0]}/history`).expect(200)).body.data;
    expect(history[0]).toMatchObject({ type: 'RETURN_IN', quantity: '1', note: `Credit note ${first.returns[0].documentNumber}` });

    // A retry records nothing more; the same request id on another bill is refused.
    await api('post', `/sales/${sale.id}/returns`).send({ requestId, items: [{ itemId: glass.id, quantity: '1' }] }).expect(201);
    expect(await stock()).toBe('98');
    const another = (await api('post', '/sales').send({ ...input('1'), saleDate: now }).expect(201)).body.data;
    await api('post', `/sales/${another.id}/returns`).send({ requestId, items: [{ itemId: another.items[0].id, quantity: '1' }] }).expect(409);

    // Never more than sold less returned; lines of another bill, bad quantities and unknown fields are refused.
    expect((await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: glass.id, quantity: '3' }] }).expect(400)).body.error.message).toMatch(/Only 2 can be returned/);
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: another.items[0].id, quantity: '1' }] }).expect(400);
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: glass.id, quantity: '0.0001' }] }).expect(422);
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [] }).expect(422);
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: glass.id, quantity: '1' }], refund: '5' }).expect(422);

    // The rest: what is left of each amount, so the two notes add up to the bill. Nothing is owed, so all 269.37 is refunded, in cash as chosen.
    const rest = (await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), refundMethod: 'CASH', items: [{ itemId: glass.id, quantity: '2' }, { itemId: other.id, quantity: '4' }] }).expect(201)).body.data;
    expect(rest).toMatchObject({ returnedTotal: '307.39', netTotal: '0', amountPaid: '0' });
    expect(rest.returns[1]).toMatchObject({ subtotal: '266.66', discountTotal: '8.89', taxTotal: '11.6', total: '269.37', refundAmount: '269.37', refundMethod: 'CASH' });
    expect(rest.returns[1].documentNumber).toMatch(/\/0002$/);
    expect(rest.items.map((item: any) => item.returnedQuantity).sort()).toEqual(['3', '4']);
    expect(await stock()).toBe('99'); // one is on the other bill
    expect(await stock(products[1])).toBe('100');

    // A fully returned bill takes no payment and cannot be cancelled; the dashboard and lists count it at its net amount.
    await api('post', `/sales/${sale.id}/payments`).send({ amount: '1', method: 'CASH', requestId: randomUUID() }).expect(400);
    expect((await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'Undo' }).expect(409)).body.error.message).toMatch(/has returns/);
    const listed = (await api('get', '/sales').expect(200)).body.data.find((row: any) => row.id === sale.id);
    expect(listed).toMatchObject({ returnedTotal: '307.39', netTotal: '0' });
    expect(listed.returns.map((note: any) => [note.documentNumber, note.total])).toEqual([[first.returns[0].documentNumber, '38.02'], [rest.returns[1].documentNumber, '269.37']]);
    expect((await api('get', '/dashboard/summary').expect(200)).body.data).toMatchObject({ todaySales: '59', saleCount: 2 });
    expect((await api('get', `/dashboard/sales?from=${today}&to=${today}`).expect(200)).body.data).toMatchObject({ total: '59', count: 2 });
    const top = (await api('get', `/dashboard/top-products?from=${today}&to=${today}`).expect(200)).body.data.items;
    expect(top.map((row: any) => [row.productId, row.quantity, row.revenue])).toEqual([[products[0], '1', '50']]);
    const snapshot = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(snapshot.sales.find((row: any) => row.id === sale.id)).toMatchObject({ netTotal: '0', returns: [expect.objectContaining({ total: '38.02' }), expect.objectContaining({ total: '269.37' })] });

    // A cancelled bill cannot be returned.
    await api('post', `/sales/${another.id}/cancel`).send({ reason: 'Mistake' }).expect(201);
    expect((await api('post', `/sales/${another.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: another.items[0].id, quantity: '1' }] }).expect(409)).body.error.message).toMatch(/cancelled bill/);

    // The database keeps the amount paid within the net amount.
    await expect(prisma.sale.update({ where: { id: sale.id }, data: { amountPaid: '1' } })).rejects.toThrow('sales_paid_bounds');
  });

  it('returns a pack or loose pieces of one product, in whole pieces', async () => {
    const product = (await api('post', '/products').send({ name: 'Door handle', sku: 'HANDLE-R', unit: 'PIECE', purchasePrice: '120', sellingPrice: '180', minimumStock: '0', sellingOptions: [
      { id: 'pack', name: 'Pack of 10', unit: 'PACK', piecesPerUnit: 10, quantity: '1', sellingPrice: '1700' },
    ] }).expect(201)).body.data;
    await api('post', '/inventory/opening-stock').send({ productId: product.id, quantity: '12' }).expect(201);
    const sale = (await api('post', '/sales').send({ ...input(), amountPaid: '0', items: [
      { productId: product.id, quantity: '1', sellingPrice: '1700', sellingOptionId: 'pack' },
      { productId: product.id, quantity: '2', sellingPrice: '180', unit: 'PIECE' },
    ] }).expect(201)).body.data;
    const pack = sale.items.find((item: any) => item.sellingOptionId === 'pack');
    const loose = sale.items.find((item: any) => item.unit === 'PIECE');
    expect([pack.stockQuantity, loose.stockQuantity]).toEqual(['10', '2']);
    expect((await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: loose.id, quantity: '0.5' }] }).expect(400)).body.error.message).toMatch(/whole pieces/);
    // On credit: the return only lowers what the customer owes, and no refund is paid.
    const returned = (await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: pack.id, quantity: '1' }] }).expect(201)).body.data;
    expect(returned).toMatchObject({ netTotal: '360', amountPaid: '0', payments: [] });
    expect(returned.returns[0]).toMatchObject({ total: '1700', refundAmount: '0', refundMethod: null });
    expect((await api('get', `/inventory/${product.id}`).expect(200)).body.data.quantity).toBe('10');
    await api('post', `/sales/${sale.id}/payments`).send({ amount: '360.01', method: 'CASH', requestId: randomUUID() }).expect(400);
    await api('post', `/sales/${sale.id}/payments`).send({ amount: '360', method: 'CASH', requestId: randomUUID() }).expect(201);
  });

  it('records purchase returns as debit notes, refused when the stock is no longer there', async () => {
    await api('patch', `/products/${products[0]}`).send({ gstRate: '18' }).expect(200);
    const now = new Date().toISOString();
    const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
    const supplier = (await api('post', '/suppliers').send({ name: 'Return supplier' }).expect(201)).body.data;
    // 10 × 40 + 18% = 472, of which 100 was paid.
    const purchase = (await api('post', '/purchases').send({ supplierId: supplier.id, purchaseDate: now, amountPaid: '100', items: [{ productId: products[0], quantity: '10', purchasePrice: '40' }] }).expect(201)).body.data;
    expect(purchase).toMatchObject({ total: '472', netTotal: '472' });

    // 2.5 back: 100 + 18 GST = 118, all taken off the 372 still owed.
    const returned = (await api('post', `/purchases/${purchase.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: purchase.items[0].id, quantity: '2.5' }] }).expect(201)).body.data;
    expect(returned).toMatchObject({ returnedTotal: '118', netTotal: '354', amountPaid: '100' });
    expect(returned.returns[0]).toMatchObject({ subtotal: '100', taxTotal: '18', total: '118', refundAmount: '0' });
    expect(returned.returns[0].documentNumber).toMatch(/^DN\/\d{4}-\d{2}\/0001$/);
    expect(returned.items[0].returnedQuantity).toBe('2.5');
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe('107.5');

    // Once the stock is sold, it cannot go back; nothing changes and no number is used.
    await api('post', '/sales').send({ ...input('107'), saleDate: now }).expect(201);
    expect((await api('post', `/purchases/${purchase.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: purchase.items[0].id, quantity: '1' }] }).expect(409)).body.error.message).toMatch(/^Not enough .* in stock to return/);
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe('0.5');
    const second = (await api('post', `/purchases/${purchase.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: purchase.items[0].id, quantity: '0.5' }] }).expect(201)).body.data;
    expect(second.returns[1].documentNumber).toMatch(/\/0002$/);
    expect((await api('get', `/dashboard/purchases?from=${today}&to=${today}`).expect(200)).body.data).toMatchObject({ total: '330.4', count: 1 });
    expect((await api('get', '/sync/snapshot').expect(200)).body.data.purchases.find((row: any) => row.id === purchase.id).returns).toHaveLength(2);
    const listed = (await api('get', '/purchases').expect(200)).body.data.find((row: any) => row.id === purchase.id);
    expect(listed.returns.map((note: any) => [note.documentNumber, note.total])).toEqual([[returned.returns[0].documentNumber, '118'], [second.returns[1].documentNumber, '23.6']]);
  });

  it('lets only owners and admins record returns, and only on their own shop\'s bills', async () => {
    const supplier = (await api('post', '/suppliers').send({ name: 'Return access supplier' }).expect(201)).body.data;
    const sale = (await api('post', '/sales').send({ ...input(), items: [{ productId: products[0], quantity: '2', sellingPrice: '10' }] }).expect(201)).body.data;
    const purchase = (await api('post', '/purchases').send({ supplierId: supplier.id, purchaseDate: new Date().toISOString(), items: [{ productId: products[0], quantity: '2', purchasePrice: '5' }] }).expect(201)).body.data;
    const saleReturn = () => ({ requestId: randomUUID(), items: [{ itemId: sale.items[0].id, quantity: '1' }] });
    const purchaseReturn = () => ({ requestId: randomUUID(), items: [{ itemId: purchase.items[0].id, quantity: '1' }] });

    // Another shop of the same owner cannot reach these bills.
    const other = await api('post', '/businesses').send({ name: 'Return tenant', slug: randomUUID() }).expect(201);
    businessIds.push(other.body.data.id);
    await api('post', `/sales/${sale.id}/returns`, other.body.data.id).send(saleReturn()).expect(404);
    await api('post', `/purchases/${purchase.id}/returns`, other.body.data.id).send(purchaseReturn()).expect(404);

    // Managers and members may not return; nothing is recorded.
    for (const role of ['MANAGER', 'MEMBER'] as const) {
      await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role } });
      await api('post', `/sales/${sale.id}/returns`).send(saleReturn()).expect(403);
      await api('post', `/purchases/${purchase.id}/returns`).send(purchaseReturn()).expect(403);
    }
    expect(await prisma.saleReturn.count({ where: { saleId: sale.id } })).toBe(0);
    expect(await prisma.purchaseReturn.count({ where: { purchaseId: purchase.id } })).toBe(0);

    // An admin may.
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'ADMIN' } });
    await api('post', `/sales/${sale.id}/returns`).send(saleReturn()).expect(201);
    await api('post', `/purchases/${purchase.id}/returns`).send(purchaseReturn()).expect(201);
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'OWNER' } });
  });

  it('edits the items of a sale: priced like a new sale, stock moved by the difference, overpayment refunded, number and date kept', async () => {
    await api('patch', `/businesses/${businessId}`).send({ gstin: '27AAPFU0939F1ZV' }).expect(200);
    await api('patch', `/products/${products[0]}`).send({ gstRate: '18', hsnCode: '700529' }).expect(200);
    const now = new Date().toISOString();
    const stock = async (id = products[0]) => (await api('get', `/inventory/${id}`).expect(200)).body.data.quantity;
    // 10 × 50 + 18% = 590, paid in full by UPI.
    const sale = (await api('post', '/sales').send({ ...input('10'), saleDate: now, paymentMethod: 'UPI', amountPaid: '590', chargeGst: true }).expect(201)).body.data;
    expect(sale).toMatchObject({ total: '590', revision: 1, editedAt: null });
    expect(await stock()).toBe('90');

    // Four of the first product and three of the second, 10% off, GST still charged: priced exactly as the same new sale.
    const edit = { requestId: randomUUID(), revision: 1, reason: 'Customer took fewer sheets', chargeGst: true, discountPercent: '10', refundMethod: 'CASH', items: [{ productId: products[0], quantity: '4', sellingPrice: '50' }, { productId: products[1], quantity: '3', sellingPrice: '60' }] };
    const edited = (await api('put', `/sales/${sale.id}/items`).send(edit).expect(200)).body.data;
    const same = (await api('post', '/sales').send({ ...input(), saleDate: now, chargeGst: true, discountPercent: '10', items: edit.items }).expect(201)).body.data;
    const amounts = (bill: any) => ({ subtotal: bill.subtotal, discountTotal: bill.discountTotal, discountPercent: bill.discountPercent, taxTotal: bill.taxTotal, total: bill.total, chargeGst: bill.chargeGst, taxType: bill.taxType, items: bill.items.map((item: any) => [item.productId, item.quantity, item.sellingPrice, item.lineTotal, item.discountAmount, item.gstRate, item.taxAmount, item.hsnCode, item.stockQuantity]).sort() });
    expect(amounts(edited)).toEqual(amounts(same));
    // 200 + 180 = 380, less 38 = 342, GST 18% on 180 = 32.40: 374.40. 590 was paid, so 215.60 goes back in cash.
    expect(edited).toMatchObject({ total: '374.4', amountPaid: '374.4', documentNumber: sale.documentNumber, saleDate: sale.saleDate, revision: 2, editReason: 'Customer took fewer sheets', editedByUserId: userId, paymentMethod: 'UPI', customerId });
    expect(edited.editedAt).toBeTruthy();
    expect(edited.payments.map((payment: any) => [payment.kind, payment.amount, payment.method])).toEqual([['PAYMENT', '590', 'UPI'], ['REFUND', '215.6', 'CASH']]);
    expect([await stock(), await stock(products[1])]).toEqual(['92', '94']); // the same new sale took 4 and 3 more
    const history = (await api('get', `/inventory/${products[0]}/history`).expect(200)).body.data;
    expect(history.find((row: any) => row.note === `Edited sale ${sale.id}`)).toMatchObject({ type: 'RETURN_IN', quantity: '6' });

    // A retry changes nothing; a stale revision, a shortage and a walk-in total above what was paid are refused.
    await api('put', `/sales/${sale.id}/items`).send(edit).expect(200);
    expect((await api('get', `/sales/${sale.id}`).expect(200)).body.data).toMatchObject({ revision: 2, payments: [expect.anything(), expect.anything()] });
    expect((await api('put', `/sales/${sale.id}/items`).send({ ...edit, requestId: randomUUID() }).expect(409)).body.error.message).toMatch(/changed while you were editing/);
    expect((await api('put', `/sales/${sale.id}/items`).send({ ...edit, requestId: randomUUID(), revision: 2, items: [{ productId: products[0], quantity: '101', sellingPrice: '50' }] }).expect(409)).body.error.message).toMatch(/^Not enough Product \d in stock/);
    expect((await api('put', `/sales/${sale.id}/items`).send({ ...edit, requestId: randomUUID(), revision: 2, expectedTotal: '1.00' }).expect(409)).body.error.message).toMatch(/Prices changed/);
    expect([await stock(), await stock(products[1])]).toEqual(['92', '94']);

    // Raising the total keeps what was paid and leaves the rest due; GST off makes it a bill of supply.
    const raised = (await api('put', `/sales/${sale.id}/items`).send({ requestId: randomUUID(), reason: 'Added handles', chargeGst: false, items: [{ productId: products[0], quantity: '10', sellingPrice: '50' }] }).expect(200)).body.data;
    expect(raised).toMatchObject({ total: '500', taxTotal: '0', discountTotal: '0', discountPercent: null, chargeGst: false, amountPaid: '374.4', revision: 3 });
    expect(raised.payments).toHaveLength(2);
    expect([await stock(), await stock(products[1])]).toEqual(['86', '97']);

    // Cancelling an edited sale puts back exactly what it holds now.
    await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'Mistake' }).expect(201);
    expect([await stock(), await stock(products[1])]).toEqual(['96', '97']);
    expect((await api('put', `/sales/${sale.id}/items`).send({ ...edit, requestId: randomUUID(), revision: 3 }).expect(409)).body.error.message).toBe('A cancelled bill cannot be edited.');

    // A walk-in sale must stay paid in full.
    const walkIn = (await api('get', '/customers').expect(200)).body.data.find((row: any) => row.isWalkIn);
    const counter = (await api('post', '/sales').send({ ...input('1'), customerId: walkIn.id, saleDate: now, amountPaid: '50', chargeGst: false }).expect(201)).body.data;
    expect((await api('put', `/sales/${counter.id}/items`).send({ requestId: randomUUID(), reason: 'More', chargeGst: false, items: [{ productId: products[2], quantity: '2', sellingPrice: '50' }] }).expect(400)).body.error.message).toMatch(/walk-in sale must stay paid in full/);
    await api('put', `/sales/${counter.id}/items`).send({ requestId: randomUUID(), reason: 'Cheaper', chargeGst: false, items: [{ productId: products[2], quantity: '1', sellingPrice: '40' }] }).expect(200);

    // A payment recorded while the form was open (it does not raise the revision) changes the refund: the edit is refused, not refunded unseen.
    const credit = (await api('post', '/sales').send({ ...input('2'), saleDate: now, amountPaid: '0', chargeGst: false }).expect(201)).body.data;
    expect(credit).toMatchObject({ total: '100', amountPaid: '0', revision: 1 });
    await api('post', `/sales/${credit.id}/payments`).send({ amount: '100', method: 'UPI', requestId: randomUUID() }).expect(201);
    const lower = { requestId: randomUUID(), revision: 1, reason: 'One sheet less', chargeGst: false, expectedTotal: '50.00', items: [{ productId: products[0], quantity: '1', sellingPrice: '50' }] };
    expect((await api('put', `/sales/${credit.id}/items`).send({ ...lower, expectedRefund: '0.00' }).expect(409)).body.error.message).toMatch(/payment was recorded on this bill while you were editing/);
    expect((await api('get', `/sales/${credit.id}`).expect(200)).body.data).toMatchObject({ revision: 1, amountPaid: '100', payments: [expect.objectContaining({ kind: 'PAYMENT' })] });
    const settled = (await api('put', `/sales/${credit.id}/items`).send({ ...lower, requestId: randomUUID(), expectedRefund: '50.00', refundMethod: 'CASH' }).expect(200)).body.data;
    expect(settled).toMatchObject({ total: '50', amountPaid: '50', revision: 2 });
    expect(settled.payments.map((payment: any) => [payment.kind, payment.amount, payment.method])).toEqual([['PAYMENT', '100', 'UPI'], ['REFUND', '50', 'CASH']]);
  });

  it('edits the items of a purchase, refused only when stock it added is really gone', async () => {
    await api('patch', `/products/${products[0]}`).send({ gstRate: '18' }).expect(200);
    const now = new Date().toISOString();
    const stock = async (id = products[0]) => (await api('get', `/inventory/${id}`).expect(200)).body.data.quantity;
    const supplier = (await api('post', '/suppliers').send({ name: 'Edit supplier' }).expect(201)).body.data;
    // 10 × 40 + 18% = 472, all paid.
    const purchase = (await api('post', '/purchases').send({ supplierId: supplier.id, purchaseDate: now, amountPaid: '472', paymentMethod: 'BANK_TRANSFER', items: [{ productId: products[0], quantity: '10', purchasePrice: '40' }] }).expect(201)).body.data;
    await api('post', '/sales').send({ ...input('105'), saleDate: now }).expect(201);
    expect(await stock()).toBe('5');

    // Down to 6: only 4 go out again, which is there.
    const body = (quantity: string, extra = {}) => ({ requestId: randomUUID(), reason: 'Supplier sent fewer', chargeGst: true, items: [{ productId: products[0], quantity, purchasePrice: '40' }], ...extra });
    const edited = (await api('put', `/purchases/${purchase.id}/items`).send(body('6')).expect(200)).body.data;
    expect(edited).toMatchObject({ total: '283.2', amountPaid: '283.2', revision: 2, documentNumber: purchase.documentNumber, purchaseDate: purchase.purchaseDate, editReason: 'Supplier sent fewer' });
    expect(edited.payments.map((payment: any) => [payment.kind, payment.amount, payment.method])).toEqual([['PAYMENT', '472', 'BANK_TRANSFER'], ['REFUND', '188.8', 'BANK_TRANSFER']]);
    expect(await stock()).toBe('1');
    // Down to 4 would take 2 more out, but only 1 is left.
    expect((await api('put', `/purchases/${purchase.id}/items`).send(body('4')).expect(409)).body.error.message).toMatch(/already been sold or used/);
    expect(await stock()).toBe('1');

    // Without GST, and another product added.
    const regrouped = (await api('put', `/purchases/${purchase.id}/items`).send(body('6', { chargeGst: false, items: [{ productId: products[0], quantity: '6', purchasePrice: '40' }, { productId: products[1], quantity: '2', purchasePrice: '30' }] })).expect(200)).body.data;
    expect(regrouped).toMatchObject({ chargeGst: false, subtotal: '300', taxTotal: '0', total: '300', amountPaid: '283.2', revision: 3 });
    expect(await stock(products[1])).toBe('102');
    await api('put', `/purchases/${purchase.id}/items`).send(body('6', { items: [{ productId: products[0], quantity: '6', purchasePrice: '40' }, { productId: products[0], quantity: '1', purchasePrice: '40' }] })).expect(400);
  });

  it('lets only owners and admins edit bill items, never on bills with returns or of another shop', async () => {
    const supplier = (await api('post', '/suppliers').send({ name: 'Edit access supplier' }).expect(201)).body.data;
    const sale = (await api('post', '/sales').send({ ...input('2') }).expect(201)).body.data;
    const purchase = (await api('post', '/purchases').send({ supplierId: supplier.id, purchaseDate: new Date().toISOString(), items: [{ productId: products[0], quantity: '2', purchasePrice: '5' }] }).expect(201)).body.data;
    const saleEdit = (extra = {}) => ({ requestId: randomUUID(), reason: 'Fix', chargeGst: false, items: [{ productId: products[0], quantity: '1', sellingPrice: '50' }], ...extra });
    const purchaseEdit = () => ({ requestId: randomUUID(), reason: 'Fix', chargeGst: false, items: [{ productId: products[0], quantity: '1', purchasePrice: '5' }] });

    await api('put', `/sales/${sale.id}/items`).send(saleEdit({ reason: '  ' })).expect(422);
    await api('put', `/sales/${sale.id}/items`).send(saleEdit({ total: '1' })).expect(422);
    await api('put', `/sales/${sale.id}/items`).send({ ...saleEdit(), chargeGst: undefined }).expect(422);
    const other = await api('post', '/businesses').send({ name: 'Edit tenant', slug: randomUUID() }).expect(201);
    businessIds.push(other.body.data.id);
    await api('put', `/sales/${sale.id}/items`, other.body.data.id).send(saleEdit()).expect(404);
    await api('put', `/purchases/${purchase.id}/items`, other.body.data.id).send(purchaseEdit()).expect(404);
    for (const role of ['MANAGER', 'MEMBER'] as const) {
      await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role } });
      await api('put', `/sales/${sale.id}/items`).send(saleEdit()).expect(403);
      await api('put', `/purchases/${purchase.id}/items`).send(purchaseEdit()).expect(403);
    }
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'ADMIN' } });
    await api('put', `/purchases/${purchase.id}/items`).send(purchaseEdit()).expect(200);
    await prisma.businessUser.update({ where: { businessId_userId: { businessId, userId } }, data: { role: 'OWNER' } });
    expect((await api('get', `/sales/${sale.id}`).expect(200)).body.data.revision).toBe(1);

    await api('post', `/sales/${sale.id}/returns`).send({ requestId: randomUUID(), items: [{ itemId: sale.items[0].id, quantity: '1' }] }).expect(201);
    expect((await api('put', `/sales/${sale.id}/items`).send(saleEdit()).expect(409)).body.error.message).toMatch(/has returns/);
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe('100');
  });

  it('serializes concurrent edits of one bill: one wins, a stale one is refused, a repeated request applies once', async () => {
    const sale = (await api('post', '/sales').send({ ...input('10'), amountPaid: '500' }).expect(201)).body.data;
    const edit = (quantity: string, requestId = randomUUID()) => ({ requestId, revision: 1, reason: 'Concurrent', chargeGst: false, items: [{ productId: products[0], quantity, sellingPrice: '50' }] });
    const results = await Promise.all([api('put', `/sales/${sale.id}/items`).send(edit('4')), api('put', `/sales/${sale.id}/items`).send(edit('7'))]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const winner = results.find((result) => result.status === 200)!.body.data;
    const quantity = winner.items[0].quantity;
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe(String(100 - Number(quantity)));
    expect(winner.payments.filter((payment: any) => payment.kind === 'REFUND')).toHaveLength(1);

    const again = edit('2');
    const repeated = await Promise.all([1, 2, 3].map(() => api('put', `/sales/${sale.id}/items`).send({ ...again, revision: 2 })));
    expect(repeated.map((result) => result.status)).toEqual([200, 200, 200]);
    const final = (await api('get', `/sales/${sale.id}`).expect(200)).body.data;
    expect(final).toMatchObject({ revision: 3, total: '100', amountPaid: '100' });
    expect(final.payments.filter((payment: any) => payment.kind === 'REFUND')).toHaveLength(2);
    expect((await api('get', `/inventory/${products[0]}`).expect(200)).body.data.quantity).toBe('98');
  });

  it('records when a payment was made, within the bill date and today', async () => {
    const sale = (await api('post', '/sales').send({ ...input('2'), saleDate: '2026-09-20T06:00:00Z', amountPaid: '0' }).expect(201)).body.data;
    const pay = (paidAt: string) => api('post', `/sales/${sale.id}/payments`).send({ amount: '10', method: 'UPI', requestId: randomUUID(), paidAt });
    expect((await pay('2026-09-19T12:00:00+05:30').expect(400)).body.error.message).toMatch(/before the bill date/);
    expect((await pay(new Date(Date.now() + 3 * 86_400_000).toISOString()).expect(400)).body.error.message).toMatch(/in the future/);
    await pay('20-09-2026').expect(422);
    await pay('2026-09-20T12:00:00+05:30').expect(201);
    await pay('2026-10-02T12:00:00+05:30').expect(201);
    const payments = (await api('get', `/sales/${sale.id}`).expect(200)).body.data.payments;
    expect(payments.map((payment: any) => payment.paidAt)).toEqual(['2026-09-20T06:30:00.000Z', '2026-10-02T06:30:00.000Z']);
  });

  it('sells a pack and loose pieces of one product on separate lines', async () => {
    const product = (await api('post', '/products').send({ name: 'Door handle', sku: 'HANDLE-1', unit: 'PIECE', purchasePrice: '120', sellingPrice: '180', minimumStock: '0', sellingOptions: [
      { id: 'pack', name: 'Pack of 10', unit: 'PACK', piecesPerUnit: 10, quantity: '1', sellingPrice: '1700' },
    ] }).expect(201)).body.data;
    await api('post', '/inventory/opening-stock').send({ productId: product.id, quantity: '12' }).expect(201);
    const lines = (loose: string) => [
      { productId: product.id, quantity: '1', sellingPrice: '1700', sellingOptionId: 'pack' },
      { productId: product.id, quantity: loose, sellingPrice: '180', unit: 'PIECE' },
    ];

    const oversell = await api('post', '/sales').send({ ...input(), items: lines('3') });
    expect(oversell.status).toBeGreaterThanOrEqual(400);
    expect((await api('get', `/inventory/${product.id}`).expect(200)).body.data.quantity).toBe('12');

    const sale = (await api('post', '/sales').send({ ...input(), items: lines('2') }).expect(201)).body.data;
    expect(sale.items).toHaveLength(2);
    expect(sale.total).toBe('2060');
    expect((await api('get', `/inventory/${product.id}`).expect(200)).body.data.quantity).toBe('0');

    await api('post', '/sales').send({ ...input(), items: [lines('1')[0], lines('1')[0]] }).expect(400);
  });
});
