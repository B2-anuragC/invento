import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { AccountFinish, AluminiumAccount } from '@invento/shared';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { globalValidationPipe } from '../src/common/pipes/validation.pipe.js';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter.js';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor.js';

const day = (offset = 0) => new Date(Date.now() + 19_800_000 + offset * 86_400_000).toISOString().slice(0, 10);

// Opt in against a migrated test database, like the other e2e specs.
describe.runIf(process.env.RUN_DATABASE_TESTS === '1')('Aluminium sections (PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let userId: string;
  let businessId: string;
  let customerId: string;
  let supplierId: string;
  let silver: string;
  let color: string;
  let topSilver: string;
  let topColor: string;

  const api = (method: 'get' | 'post' | 'put' | 'patch', path: string, bearer = token) => request(app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${bearer}`).set('X-Business-Id', businessId);
  const requestId = () => `req_${randomUUID()}`;
  const finish = async (name: string, sellingRate: string) => (await api('post', '/aluminium/finishes').send({ name, sellingRate }).expect(201)).body.data.id as string;
  const sectionBody = (section: string, finishId: string, extra = {}) => ({ name: section, sku: `S-${randomUUID().slice(0, 8)}`, unit: 'KG', purchasePrice: '250', sellingPrice: '1', minimumStock: '0', finishId, section, usesFinishRate: true, ...extra });
  const section = async (name: string, finishId: string, extra = {}, opening: object = { quantity: '0', pieceCount: 0 }) => {
    const id = (await api('post', '/products').send(sectionBody(name, finishId, extra)).expect(201)).body.data.id as string;
    await api('post', '/inventory/opening-stock').send({ productId: id, ...opening }).expect(201);
    return id;
  };
  const buy = (quantity: string, pieceCount?: number, extra = {}, productId = topSilver) => api('post', '/purchases').send({ supplierId, purchaseDate: day(), chargeGst: false, items: [{ productId, quantity, pieceCount, purchasePrice: '250' }], ...extra });
  const sell = (quantity: string, pieceCount?: number, extra = {}, productId = topSilver) => api('post', '/sales').send({ customerId, saleDate: day(), paymentMethod: 'CASH', chargeGst: false, items: [{ productId, quantity, pieceCount, sellingPrice: '280' }], ...extra });
  const stock = async (productId = topSilver) => {
    const row = (await api('get', `/inventory/${productId}`).expect(200)).body.data;
    return [Number(row.quantity), row.pieceCount];
  };
  const account = async (from = day(), to = day()) => (await api('get', `/aluminium/account?from=${from}&to=${to}`).expect(200)).body.data as AluminiumAccount;
  const silverOf = (value: AluminiumAccount) => value.finishes.find((entry) => entry.finishId === silver) as AccountFinish;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(globalValidationPipe);
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    const id = randomUUID();
    const auth = await request(app.getHttpServer()).post('/api/auth/register').send({ name: 'Alu Test', email: `${id}@alu.test`, password: 'Test-password-123!' }).expect(201);
    token = auth.body.data.accessToken;
    userId = auth.body.data.user.id;
    businessId = 'unused';
    businessId = (await api('post', '/businesses').send({ name: 'Alu Test', slug: id }).expect(201)).body.data.id;
    customerId = (await api('post', '/customers').send({ name: 'Fabricator' }).expect(201)).body.data.id;
    supplierId = (await api('post', '/suppliers').send({ name: 'Extruder' }).expect(201)).body.data.id;
    silver = await finish('Silver', '280');
    color = await finish('Color', '320');
    topSilver = await section('3 Track Top', silver);
    topColor = await section('3 Track Top', color);
  });

  afterEach(async () => {
    await prisma.syncOperation.deleteMany({ where: { businessId } });
    await prisma.transactionPayment.deleteMany({ where: { businessId } });
    await prisma.sale.deleteMany({ where: { businessId } });
    await prisma.purchase.deleteMany({ where: { businessId } });
    // Also proves that a business with finishes and sections can be deleted in one statement.
    await prisma.business.delete({ where: { id: businessId } });
    await prisma.user.delete({ where: { id: userId } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await app?.close();
  });

  it('keeps kg and pieces per finish through buying, selling and returning', async () => {
    await buy('100', 25).expect(201);
    const sale = (await sell('12.4', 3).expect(201)).body.data;
    expect(sale.items[0]).toMatchObject({ pieceCount: 3, returnedPieceCount: 0 });
    const itemId = sale.items[0].id;
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: requestId(), items: [{ itemId, quantity: '4.1', pieceCount: 4 }] }).expect(400);
    const returned = (await api('post', `/sales/${sale.id}/returns`).send({ requestId: requestId(), items: [{ itemId, quantity: '4.1', pieceCount: 1 }] }).expect(201)).body.data;
    expect(returned.items[0].returnedPieceCount).toBe(1);
    expect(await stock()).toEqual([91.7, 23]);
    expect(await stock(topColor)).toEqual([0, 0]);

    const result = await account();
    expect(silverOf(result)).toMatchObject({ opening: { kg: '0.000', pieces: 0 }, bought: { kg: '100.000', pieces: 25 }, sold: { kg: '12.400', pieces: 3 }, returnedIn: { kg: '4.100', pieces: 1 }, closing: { kg: '91.700', pieces: 23 }, purchaseAmount: '25000.00', saleAmount: '2324.00', valueAtCost: '22925.00', valueAtSelling: '25676.00' });
    expect(result.finishes.find((entry) => entry.finishId === color)?.bought.kg).toBe('0.000');

    // Everything else comes back: the pieces left come back with it even when not sent.
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: requestId(), items: [{ itemId, quantity: '8.3' }] }).expect(201);
    expect(await stock()).toEqual([100, 25]);
  });

  it('reprices only the sections that follow a finish rate, and no saved bill', async () => {
    const special = await section('Handle', silver, { usesFinishRate: false, sellingPrice: '305' });
    await buy('10', 2).expect(201);
    const sale = (await sell('1', 1).expect(201)).body.data;
    const before = (await api('get', `/products/${topSilver}`)).body.data;
    expect(before.sellingPrice).toBe('280');
    const changed = (await api('patch', `/aluminium/finishes/${silver}`).send({ sellingRate: '295.50' }).expect(200)).body.data;
    expect(changed).toMatchObject({ sellingRate: '295.50', repriced: [{ id: topSilver, revision: before.revision + 1 }] });
    const price = async (id: string) => (await api('get', `/products/${id}`)).body.data;
    expect(await price(topSilver)).toMatchObject({ sellingPrice: '295.5', revision: before.revision + 1 });
    expect((await price(special)).sellingPrice).toBe('305');
    expect((await price(topColor)).sellingPrice).toBe('320');
    expect((await api('get', `/sales/${sale.id}`)).body.data.items[0].sellingPrice).toBe('280');
    // An app that does not know about rates cannot pull a following section off the rate.
    expect((await api('patch', `/products/${topSilver}`).send({ sellingPrice: '1' }).expect(200)).body.data.sellingPrice).toBe('295.5');
    const snapshot = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(snapshot.aluminiumFinishes.map((f: { name: string }) => f.name)).toEqual(['Silver', 'Color']);
  });

  it('edits kg up and pieces down, pieces alone, and gives both back on cancelling', async () => {
    await buy('100', 25).expect(201);
    const sale = (await sell('10', 5).expect(201)).body.data;
    const edit = (item: object) => api('put', `/sales/${sale.id}/items`).send({ requestId: requestId(), reason: 'Weighed again', chargeGst: false, items: [{ productId: topSilver, sellingPrice: '280', ...item }] });
    await edit({ quantity: '12', pieceCount: 3 }).expect(200);
    expect(await stock()).toEqual([88, 22]);
    await edit({ quantity: '12', pieceCount: 4 }).expect(200);
    expect(await stock()).toEqual([88, 21]);
    // An older app sends no pieces: the bill keeps those it has.
    const kept = (await edit({ quantity: '11' }).expect(200)).body.data;
    expect(kept.items[0].pieceCount).toBe(4);
    expect(await stock()).toEqual([89, 21]);
    await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'Wrong customer' }).expect(201);
    expect(await stock()).toEqual([100, 25]);
    expect(silverOf(await account())).toMatchObject({ sold: { kg: '0.000', pieces: 0 }, closing: { kg: '100.000', pieces: 25 } });
  });

  it('refuses more kg or pieces than there are, also from two sales at once', async () => {
    await buy('100', 5).expect(201);
    const pieces = await sell('10', 6).expect(400);
    expect(JSON.stringify(pieces.body)).toContain('5 pieces left');
    await sell('101', 1).expect(400);
    const results = await Promise.all([sell('10', 4), sell('10', 4)]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 400]);
    expect(await stock()).toEqual([90, 1]);
    const purchase = (await buy('5', 2).expect(201)).body.data;
    await sell('1', 3).expect(201);
    await api('post', `/purchases/${purchase.id}/cancel`).send({ reason: 'Wrong' }).expect(409);
  });

  it('accepts bills without pieces, cut pieces, and repeats of one request', async () => {
    await buy('100', 25).expect(201);
    expect((await sell('2').expect(201)).body.data.items[0].pieceCount).toBeNull();
    expect(await stock()).toEqual([98, 25]);
    const body = { requestId: requestId() };
    await sell('3', 0, body).expect(201);
    await sell('3', 0, body).expect(201);
    expect(await stock()).toEqual([95, 25]);
    // Pieces belong to sections only.
    const glass = (await api('post', '/products').send({ name: 'Glass', sku: 'GL-1', unit: 'SQUARE_FOOT', purchasePrice: '40', sellingPrice: '55', minimumStock: '0' }).expect(201)).body.data.id;
    await api('post', '/inventory/opening-stock').send({ productId: glass, quantity: '100' }).expect(201);
    await sell('5', 1, {}, glass).expect(400);
    await sell('5.25', undefined, {}, glass).expect(201);
  });

  it('counts a plain kg product turned into a section', async () => {
    const plain = (await api('post', '/products').send({ name: 'Old handle', sku: 'OLD', unit: 'KG', purchasePrice: '200', sellingPrice: '260', minimumStock: '0' }).expect(201)).body.data.id;
    await api('post', '/inventory/opening-stock').send({ productId: plain, quantity: '40' }).expect(201);
    await api('patch', `/products/${plain}`).send({ finishId: silver, section: ' Handle ' }).expect(200);
    const refused = await sell('1', 1, {}, plain).expect(400);
    expect(JSON.stringify(refused.body)).toContain('no piece count yet');
    const count = { productId: plain, type: 'ADJUSTMENT_IN', quantity: '0', pieceDelta: 12, expectedPieceCount: 0 };
    await api('post', '/inventory/adjustments').send(count).expect(201);
    await api('post', '/inventory/adjustments').send(count).expect(409);
    // The kg went down while the pieces went up.
    await api('post', '/inventory/adjustments').send({ productId: plain, type: 'ADJUSTMENT_OUT', quantity: '0.5', pieceDelta: 1 }).expect(201);
    expect(await stock(plain)).toEqual([39.5, 13]);
    await api('post', '/inventory/adjustments').send({ ...count, quantity: '0', pieceDelta: undefined }).expect(400);
    expect(silverOf(await account()).closing).toEqual({ kg: '39.500', pieces: 13 });
  });

  it('puts a late bill on its own date and always agrees with stock', async () => {
    await api('post', '/inventory/adjustments').send({ productId: topSilver, type: 'ADJUSTMENT_IN', quantity: '50', pieceDelta: 10 }).expect(201);
    await buy('20', 4, { purchaseDate: day(-3) }).expect(201);
    const past = silverOf(await account(day(-3), day(-3)));
    expect(past).toMatchObject({ bought: { kg: '20.000', pieces: 4 }, opening: { kg: '0.000', pieces: 0 }, closing: { kg: '20.000', pieces: 4 }, stock: { kg: '70.000', pieces: 14 } });
    expect(silverOf(await account())).toMatchObject({ opening: { kg: '20.000' }, adjusted: { kg: '50.000', pieces: 10 }, closing: { kg: '70.000', pieces: 14 } });
    await api('get', `/aluminium/account?from=${day()}&to=${day(-1)}`).expect(400);
    await api('get', '/aluminium/account?from=2026-02-31&to=2026-03-01').expect(400);
  });

  it('keeps sections and finishes unique and valid', async () => {
    await api('post', '/products').send(sectionBody('3 track  TOP', silver)).expect(409);
    await api('post', '/products').send(sectionBody('Rail', silver, { unit: 'PIECE' })).expect(400);
    await api('post', '/products').send(sectionBody('Rail', 'no-such-finish')).expect(404);
    await api('post', '/products').send({ ...sectionBody('Rail', silver), finishId: undefined }).expect(400);
    await api('post', '/aluminium/finishes').send({ name: 'silver ', sellingRate: '1' }).expect(409);
    await api('post', '/aluminium/finishes').send({ name: 'Zero', sellingRate: '0' }).expect(400);
    await api('patch', `/aluminium/finishes/${silver}`).send({ status: 'INACTIVE' }).expect(409);
    const id = `fin_${randomUUID()}`;
    for (let i = 0; i < 2; i++) expect((await api('post', '/aluminium/finishes').send({ id, name: 'Wooden', sellingRate: '350' }).expect(201)).body.data.id).toBe(id);
    expect((await api('get', '/aluminium/finishes').expect(200)).body.data).toHaveLength(3);
  });

  it('hides another shop and refuses rate changes without pricing.manage', async () => {
    const other = randomUUID();
    const auth = await request(app.getHttpServer()).post('/api/auth/register').send({ name: 'Staff', email: `${other}@alu.test`, password: 'Test-password-123!' }).expect(201);
    const staff = auth.body.data;
    await api('get', '/aluminium/finishes', staff.accessToken).expect(403);
    await prisma.businessUser.create({ data: { businessId, userId: staff.user.id, role: 'SALESPERSON' } });
    await api('get', '/aluminium/finishes', staff.accessToken).expect(200);
    await api('patch', `/aluminium/finishes/${silver}`, staff.accessToken).send({ sellingRate: '1' }).expect(403);
    await prisma.businessUser.deleteMany({ where: { userId: staff.user.id } });
    await prisma.user.delete({ where: { id: staff.user.id } });
  });

  it('imports sections and bills with pieces', async () => {
    const product = { row: 2, name: 'Rail Silver', sku: 'RAIL-S', unit: 'KG', purchasePrice: '250', sellingPrice: '280', minimumStock: '0', finish: 'silver', section: 'Rail', openingStock: '30', openingPieces: 6 };
    const imported = (await api('post', '/imports/products').send({ dryRun: false, records: [product, { ...product, row: 3, sku: 'X', finish: 'Gold' }] })).body.data;
    expect(imported.results.map((r: { status: string }) => r.status)).toEqual(['created', 'error']);
    const id = imported.results[0].id;
    expect((await api('get', `/products/${id}`)).body.data).toMatchObject({ finishId: silver, section: 'Rail', usesFinishRate: true });
    const bill = (await api('post', '/imports/sales').send({ dryRun: false, records: [{ rows: [2], billRef: 'B1', date: day(), party: 'Ravi', lines: [{ row: 2, sku: 'RAIL-S', quantity: '5', pieces: 1 }] }] })).body.data;
    expect(bill.results[0].status).toBe('created');
    expect(await stock(id)).toEqual([25, 5]);
  });
});
