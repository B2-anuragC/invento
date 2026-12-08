import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { globalValidationPipe } from '../src/common/pipes/validation.pipe.js';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor.js';

// Opt in against a migrated development/test database, like the other e2e specs.
describe.runIf(process.env.RUN_DATABASE_TESTS === '1')('Bulk import (PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let userId: string;
  let businessId: string;
  const businessIds: string[] = [];

  beforeAll(async () => {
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

  function api(method: 'get' | 'post', path: string, tenant = businessId) {
    return request(app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${token}`).set('X-Business-Id', tenant);
  }

  beforeEach(async () => {
    const id = randomUUID();
    const auth = await request(app.getHttpServer()).post('/api/auth/register').send({ name: 'Import Test', email: `${id}@imports.test`, password: 'Test-password-123!' }).expect(201);
    token = auth.body.data.accessToken;
    userId = auth.body.data.user.id;
    const business = await api('post', '/businesses', 'unused').send({ name: 'Import Test', slug: id }).expect(201);
    businessId = business.body.data.id;
    businessIds.push(businessId);
  });

  afterEach(async () => {
    for (const id of businessIds.splice(0)) {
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
  });

  const product = (row: number, sku: string, extra: Record<string, unknown> = {}) => ({ row, name: `Product ${sku}`, sku, unit: 'KG', purchasePrice: '40', sellingPrice: '50', minimumStock: '0', ...extra });

  it('imports products with opening stock, skipping SKUs already there (IMP-E2E-01)', async () => {
    await api('post', '/products').send({ name: 'Existing', sku: 'OLD-1', unit: 'KG', purchasePrice: '1', sellingPrice: '2', minimumStock: '0' }).expect(201);
    const records = [product(2, 'rice-1', { openingStock: '10' }), product(3, 'OLD-1'), product(4, 'DAL-1')];
    const check = (await api('post', '/imports/products').send({ dryRun: true, records }).expect(200)).body.data;
    expect(check.results.map((r: { status: string }) => r.status)).toEqual(['ok', 'exists', 'ok']);
    expect(await prisma.product.count({ where: { businessId } })).toBe(1);

    const run = (await api('post', '/imports/products').send({ dryRun: false, records }).expect(200)).body.data;
    expect(run.results.map((r: { status: string }) => r.status)).toEqual(['created', 'exists', 'created']);
    const rice = await prisma.product.findFirstOrThrow({ where: { businessId, sku: 'RICE-1' }, include: { inventory: true } });
    expect(rice.inventory?.quantity.toString()).toBe('10');
    expect(await prisma.activityLog.count({ where: { businessId, action: 'PRODUCTS_IMPORTED' } })).toBe(1);
  });

  it('imports purchases then sales, adding parties once and never twice on a re-run (IMP-E2E-02)', async () => {
    await api('post', '/imports/products').send({ dryRun: false, records: [product(2, 'RICE-1', { openingStock: '0' })] }).expect(200);
    const purchase = { rows: [2], billRef: 'SUP-77', date: '2026-01-10', party: 'Sharma Wholesale', lines: [{ row: 2, sku: 'RICE-1', quantity: '10' }] };
    const bought = (await api('post', '/imports/purchases').send({ dryRun: false, records: [purchase] }).expect(200)).body.data;
    expect(bought.results[0]).toMatchObject({ status: 'created', message: 'Supplier Sharma Wholesale was added.' });
    const stocked = await prisma.inventory.findFirstOrThrow({ where: { businessId } });
    expect(stocked.quantity.toString()).toBe('10');

    const sales = [
      { rows: [2], billRef: 'S-1', date: '2026-01-12', party: 'Ravi', amountPaid: '0', lines: [{ row: 2, sku: 'RICE-1', quantity: '4' }] },
      { rows: [3], billRef: 'S-2', date: '2026-01-13', party: 'ravi', lines: [{ row: 3, sku: 'rice-1', quantity: '4', price: '55' }] },
      { rows: [4], billRef: 'S-3', date: '2026-01-14', lines: [{ row: 4, sku: 'RICE-1', quantity: '4' }] },
      { rows: [5], billRef: 'S-4', date: '2026-01-14', lines: [{ row: 5, sku: 'NOPE', quantity: '1' }] },
    ];
    const check = (await api('post', '/imports/sales').send({ dryRun: true, records: sales }).expect(200)).body.data;
    expect(check.results.map((r: { status: string }) => r.status)).toEqual(['ok', 'ok', 'error', 'error']);
    expect(check.results[2].message).toContain('not enough stock');
    expect(check.results[3].message).toContain('no product with SKU NOPE');

    const run = (await api('post', '/imports/sales').send({ dryRun: false, records: sales.slice(0, 2) }).expect(200)).body.data;
    expect(run.results.map((r: { status: string }) => r.status)).toEqual(['created', 'created']);
    const saved = await prisma.sale.findMany({ where: { businessId }, orderBy: { saleDate: 'asc' }, include: { customer: true } });
    expect(saved.map((s) => [s.invoiceNumber, s.amountPaid?.toString(), s.total.toString(), s.customer.name])).toEqual([
      ['S-1', '0', '200', 'Ravi'],
      ['S-2', '220', '220', 'Ravi'],
    ]);
    expect(saved.every((s) => s.documentNumber)).toBe(true);
    expect(await prisma.customer.count({ where: { businessId, name: 'Ravi' } })).toBe(1);

    const again = (await api('post', '/imports/sales').send({ dryRun: false, records: sales.slice(0, 2) }).expect(200)).body.data;
    expect(again.results.map((r: { status: string }) => r.status)).toEqual(['exists', 'exists']);
    expect(await prisma.sale.count({ where: { businessId } })).toBe(2);
  });

  it('rejects bad request bodies and other shops (IMP-E2E-03)', async () => {
    await api('post', '/imports/sales').send({ dryRun: true, records: [] }).expect(422);
    await api('post', '/imports/products').send({ dryRun: 'yes', records: [product(2, 'A')] }).expect(422);
    await api('post', '/imports/products', randomUUID()).send({ dryRun: true, records: [product(2, 'A')] }).expect(403);
  });
});
