import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { globalValidationPipe } from '../src/common/pipes/validation.pipe.js';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor.js';

// Shop activity log over HTTP (docs/features/activity-log). Run only against an
// isolated, migrated test database; removes only its own fixtures.
describe.runIf(process.env.RUN_DATABASE_TESTS === '1')('Shop activity log (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  const users: string[] = [];
  const shops: string[] = [];
  const password = 'Activity-test-password-123!';
  const server = () => request(app.getHttpServer());
  const call = (method: 'get' | 'post' | 'patch', path: string, token: string, shop?: string) => {
    const req = server()[method](`/api${path}`).set('Authorization', `Bearer ${token}`);
    return shop ? req.set('X-Business-Id', shop) : req;
  };
  async function account(name: string) {
    const res = await server().post('/api/auth/register').send({ name, email: `${randomUUID()}@activity.test`, password }).expect(201);
    users.push(res.body.data.user.id);
    // Members can only be added once their email is verified (a code sent by email).
    await db.user.update({ where: { id: res.body.data.user.id }, data: { emailVerifiedAt: new Date() } });
    return { id: res.body.data.user.id as string, token: res.body.data.accessToken as string };
  }
  async function shopOf(token: string) {
    const res = await call('post', '/businesses', token).send({ name: 'Activity shop', slug: randomUUID() }).expect(201);
    shops.push(res.body.data.id);
    return res.body.data.id as string;
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(globalValidationPipe);
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.listen(0, '127.0.0.1');
    db = app.get(PrismaService);
  });
  afterAll(async () => {
    if (db) {
      // Payments restrict sale deletion; remove them first, then each shop cascades.
      await db.transactionPayment.deleteMany({ where: { businessId: { in: shops } } });
      await db.sale.deleteMany({ where: { businessId: { in: shops } } });
      for (const id of shops) await db.business.delete({ where: { id } });
      await db.platformAuditLog.deleteMany({ where: { actorId: { in: users } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
    }
    await app?.close();
  });

  it('logs a product, its stock and a sale, and lists them newest first (ACT-10, 13, 15, 31)', async () => {
    const owner = await account('Asha Owner');
    const shop = await shopOf(owner.token);
    const product = (await call('post', '/products', owner.token, shop).send({ name: 'Rice 1kg', sku: 'rice-001', unit: 'KG', purchasePrice: '40', sellingPrice: '50', minimumStock: '0' }).expect(201)).body.data;
    await call('patch', `/products/${product.id}`, owner.token, shop).send({ sellingPrice: '55' }).expect(200);
    await call('patch', `/products/${product.id}`, owner.token, shop).send({ sellingPrice: '55.00' }).expect(200);
    await call('post', '/inventory/opening-stock', owner.token, shop).send({ productId: product.id, quantity: '10' }).expect(201);
    const customers = (await call('get', '/customers', owner.token, shop).expect(200)).body.data as { id: string; isWalkIn: boolean | null }[];
    const walkIn = customers.find((c) => c.isWalkIn)!;
    const sale = { requestId: randomUUID(), customerId: walkIn.id, paymentMethod: 'CASH', amountPaid: '110.00', saleDate: new Date().toISOString().slice(0, 10), items: [{ productId: product.id, quantity: '2', sellingPrice: '55' }] };
    await call('post', '/sales', owner.token, shop).send(sale).expect(201);
    await call('post', '/sales', owner.token, shop).send(sale).expect(201); // replay: same bill, no second line

    const page = (await call('get', '/activity', owner.token, shop).expect(200)).body.data;
    expect(page.items.map((i: { action: string }) => i.action)).toEqual(['SALE_CREATED', 'STOCK_OPENING', 'PRODUCT_UPDATED', 'PRODUCT_CREATED']);
    expect(page.items[0]).toMatchObject({ entityType: 'sale', viaSupport: false, actor: { id: owner.id, name: 'Asha Owner' } });
    expect(page.items[0].summary).toMatch(/^INV\/\d{4}-\d{2}\/0001 · ₹110\.00 · /);
    expect(page.items[1].summary).toBe('Rice 1kg (RICE-001) · Opening stock 10 kg');
    expect(page.items[2].summary).toBe('Rice 1kg (RICE-001) · changed: selling price');
    expect(page.actors).toEqual([{ id: owner.id, name: 'Asha Owner' }]);
    expect(page.items[0]).not.toHaveProperty('businessId');

    const sales = (await call('get', '/activity?type=sale&limit=1', owner.token, shop).expect(200)).body.data;
    expect(sales.items).toHaveLength(1);
    expect(sales.nextCursor).toBeNull();
    await call('get', '/activity?type=member', owner.token, shop).expect(422);
  });

  it('keeps each shop separate and refuses members without audit.view (ACT-30, ACT-33)', async () => {
    const owner = await account('Shop A owner');
    const other = await account('Shop B owner');
    const shopA = await shopOf(owner.token);
    await shopOf(other.token);
    await call('post', '/customers', owner.token, shopA).send({ name: 'Only in A' }).expect(201);
    // Another shop's owner cannot read A's log by naming it.
    await call('get', '/activity', other.token, shopA).expect(403);

    const clerk = await account('Counter clerk');
    const invite = await call('post', `/businesses/${shopA}/access/members`, owner.token).send({ email: (await db.user.findUniqueOrThrow({ where: { id: clerk.id } })).email, role: 'SALESPERSON' });
    expect([200, 201]).toContain(invite.status);
    await call('get', '/activity', clerk.token, shopA).expect(403);
  });

  it('deletes only read rows in the migration clean-up (ACT-39)', async () => {
    const owner = await account('Audit owner');
    const shop = await shopOf(owner.token);
    const base = { actorId: owner.id, businessId: shop, targetType: 'business', targetId: shop, reason: 'test', previous: {} };
    await db.platformAuditLog.createMany({
      data: [
        { ...base, action: 'PLATFORM_DATA_READ', next: { route: '/x' } },
        { ...base, action: 'BUSINESS_SUPPORT_ACCESS', next: { method: 'GET' } },
        { ...base, action: 'BUSINESS_SUPPORT_ACCESS', next: { method: 'POST' } },
        { ...base, action: 'SUSPEND', next: {} },
      ],
    });
    const sql = readFileSync(new URL('../prisma/migrations/20261115000000_activity_log/migration.sql', import.meta.url), 'utf8');
    await db.$executeRawUnsafe(sql.slice(sql.indexOf('DELETE FROM')));
    const left = await db.platformAuditLog.findMany({ where: { actorId: owner.id, businessId: shop }, select: { action: true, next: true } });
    expect(left.map((r) => r.action).sort()).toEqual(['BUSINESS_OWNER_CREATED', 'BUSINESS_SUPPORT_ACCESS', 'SUSPEND']);
    expect(left.find((r) => r.action === 'BUSINESS_SUPPORT_ACCESS')?.next).toEqual({ method: 'POST' });
  });
});
