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
  let railSilver: string;
  let topColor: string;
  let silverKg: string;

  const api = (method: 'get' | 'post' | 'put' | 'patch', path: string, bearer = token) => request(app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${bearer}`).set('X-Business-Id', businessId);
  const requestId = () => `req_${randomUUID()}`;
  const finish = async (name: string, sellingRate: string) => (await api('post', '/aluminium/finishes').send({ name, sellingRate }).expect(201)).body.data.id as string;
  const sectionBody = (section: string, finishId: string, extra = {}) => ({ name: section, sku: `S-${randomUUID().slice(0, 8)}`, unit: 'FOOT', purchasePrice: '0', sellingPrice: '0', minimumStock: '0', finishId, section, pieceLengthFeet: '16', ...extra });
  const section = async (name: string, finishId: string, extra = {}) => (await api('post', '/products').send(sectionBody(name, finishId, extra)).expect(201)).body.data.id as string;
  /** The finish's own KG product, which a bill line points at. */
  const kgOf = (finishId: string) => prisma.product.findFirstOrThrow({ where: { finishId, section: null } }).then((row) => row.id);
  type Row = { productId: string; pieces?: number; feet?: string; lengthFeet?: string };
  const top = (pieces?: number, feet?: string): Row[] => [{ productId: topSilver, pieces, feet }];
  const buy = (quantity: string, sections: Row[] | undefined, extra = {}) => api('post', '/purchases').send({ supplierId, purchaseDate: day(), chargeGst: false, items: [{ productId: silverKg, quantity, sections, purchasePrice: '250' }], ...extra });
  const sell = (quantity: string, sections: Row[] | undefined, extra = {}) => api('post', '/sales').send({ customerId, saleDate: day(), paymentMethod: 'CASH', chargeGst: false, items: [{ productId: silverKg, quantity, sections, sellingPrice: '280' }], ...extra });
  const stock = async (productId = topSilver) => Number((await prisma.inventory.findUnique({ where: { productId } }))?.quantity ?? 0);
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
    railSilver = await section('Rail', silver, { pieceLengthFeet: '12' });
    topColor = await section('3 Track Top', color);
    silverKg = await kgOf(silver);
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

  it('weighs a finish as one line and counts its sections in pieces and feet', async () => {
    await buy('100', [{ productId: topSilver, pieces: 10 }, { productId: railSilver, pieces: 5, lengthFeet: '15' }]).expect(201);
    expect([await stock(silverKg), await stock(), await stock(railSilver)]).toEqual([100, 160, 75]);

    // 2 full pieces and 5 cut feet out of 10 pieces of 16 ft leave 7 pieces and 11 ft.
    const sale = (await sell('12.5', [{ productId: topSilver, pieces: 2, feet: '5' }, { productId: railSilver }]).expect(201)).body.data;
    expect(sale.total).toBe('3500');
    expect(sale.items).toHaveLength(1);
    expect(sale.items[0].sections).toMatchObject([{ name: '3 Track Top', pieces: 2, feet: '5', stockFeet: '37' }, { name: 'Rail', pieces: 0, feet: '0' }]);
    expect([await stock(silverKg), await stock(), await stock(railSilver)]).toEqual([87.5, 123, 75]);

    const result = await account();
    expect(silverOf(result)).toMatchObject({ productId: silverKg, opening: '0.000', bought: '100.000', sold: '12.500', closing: '87.500', purchaseAmount: '25000.00', saleAmount: '3500.00', valueAtSelling: '24500.00' });
    expect(silverOf(result).sections).toMatchObject([{ section: '3 Track Top', lengthFeet: '16', bought: '160.000', sold: '37.000', closing: '123.000' }, { section: 'Rail', lengthFeet: '12', bought: '75.000', sold: '0.000' }]);
  });

  it('returns part of a line within what each section has left, then all the rest', async () => {
    await buy('100', top(10)).expect(201);
    const sale = (await sell('10', top(2, '5')).expect(201)).body.data;
    const back = (item: object) => api('post', `/sales/${sale.id}/returns`).send({ requestId: requestId(), items: [{ itemId: sale.items[0].id, ...item }] });
    await back({ quantity: '4', sections: top(3) }).expect(400);
    await back({ quantity: '4', sections: [{ productId: railSilver, pieces: 1 }] }).expect(400);
    const returned = (await back({ quantity: '4', sections: top(1) }).expect(201)).body.data;
    expect(returned.items[0]).toMatchObject({ returnedQuantity: '4', sections: [{ returnedFeet: '16' }] });
    expect(returned.returns[0].items[0].sections).toMatchObject([{ name: '3 Track Top', pieces: 1 }]);
    expect([await stock(silverKg), await stock()]).toEqual([94, 139]);
    await back({ quantity: '6' }).expect(201);
    expect([await stock(silverKg), await stock()]).toEqual([100, 160]);
    expect(silverOf(await account())).toMatchObject({ sold: '10.000', returnedIn: '10.000', closing: '100.000', saleAmount: '0.00' });
  });

  it('sends a purchase back, and refuses when the kg are gone', async () => {
    const purchase = (await buy('20', top(4)).expect(201)).body.data;
    await api('post', `/purchases/${purchase.id}/returns`).send({ requestId: requestId(), items: [{ itemId: purchase.items[0].id, quantity: '5', sections: top(1) }] }).expect(201);
    expect([await stock(silverKg), await stock()]).toEqual([15, 48]);
    await sell('14', top(1)).expect(201);
    await api('post', `/purchases/${purchase.id}/returns`).send({ requestId: requestId(), items: [{ itemId: purchase.items[0].id, quantity: '5' }] }).expect(409);
  });

  it('edits kg and sections on their own ways, and gives both back on cancelling', async () => {
    await buy('100', top(10)).expect(201);
    const sale = (await sell('10', top(5)).expect(201)).body.data;
    const edit = (quantity: string, sections?: Row[]) => api('put', `/sales/${sale.id}/items`).send({ requestId: requestId(), reason: 'Weighed again', chargeGst: false, items: [{ productId: silverKg, sellingPrice: '280', quantity, sections }] });
    await edit('12').expect(400);
    await edit('12', [{ productId: topSilver, pieces: 3 }, { productId: railSilver, feet: '4.5' }]).expect(200);
    expect([await stock(silverKg), await stock(), await stock(railSilver)]).toEqual([88, 112, -4.5]);
    await edit('12', top(4)).expect(200);
    expect([await stock(silverKg), await stock(), await stock(railSilver)]).toEqual([88, 96, 0]);
    await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'Wrong customer' }).expect(201);
    expect([await stock(silverKg), await stock()]).toEqual([100, 160]);
    expect(silverOf(await account())).toMatchObject({ sold: '0.000', closing: '100.000' });
  });

  it('refuses more kg than there are, also from two sales at once, but lets a section go below zero', async () => {
    await buy('15', top(1)).expect(201);
    await sell('16', top(1)).expect(400);
    const results = await Promise.all([sell('10', top(3)), sell('10', top(3))]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 400]);
    expect([await stock(silverKg), await stock()]).toEqual([5, -32]);
    // The count is put right by an adjustment worked out from what the person saw.
    const count = { productId: topSilver, type: 'ADJUSTMENT_IN', quantity: '48', expectedQuantity: '-32' };
    await api('post', '/inventory/adjustments').send(count).expect(201);
    await api('post', '/inventory/adjustments').send(count).expect(409);
    expect(await stock()).toBe(16);
  });

  it('bills a section only under its own finish', async () => {
    await buy('50', top(5)).expect(201);
    await sell('5', undefined).expect(400);
    await sell('5', []).expect(400);
    await sell('5', [{ productId: topColor, pieces: 1 }]).expect(400);
    await sell('5', [...top(1), ...top(2)]).expect(400);
    await sell('5', [{ productId: topSilver, pieces: 1, feet: '1.234' }]).expect(422);
    const direct = await api('post', '/sales').send({ customerId, saleDate: day(), paymentMethod: 'CASH', items: [{ productId: topSilver, quantity: '5', sellingPrice: '280' }] }).expect(400);
    expect(JSON.stringify(direct.body)).toContain('Update the app');
    const glass = (await api('post', '/products').send({ name: 'Glass', sku: 'GL-1', unit: 'SQUARE_FOOT', purchasePrice: '40', sellingPrice: '55', minimumStock: '0' }).expect(201)).body.data.id;
    await api('post', '/inventory/opening-stock').send({ productId: glass, quantity: '100' }).expect(201);
    await api('post', '/sales').send({ customerId, saleDate: day(), paymentMethod: 'CASH', items: [{ productId: glass, quantity: '5', sellingPrice: '55', sections: top(1) }] }).expect(400);
    const body = { requestId: requestId() };
    await sell('3', top(1), body).expect(201);
    await sell('3', top(1), body).expect(201);
    expect([await stock(silverKg), await stock()]).toEqual([47, 64]);
  });

  it('only shows a bill from before aluminium was weighed per finish', async () => {
    await buy('50', top(5)).expect(201);
    const sale = (await sell('5', top(1)).expect(201)).body.data;
    await prisma.saleItem.updateMany({ where: { saleId: sale.id }, data: { productId: topSilver, pieceCount: 1 } });
    await api('get', `/sales/${sale.id}`).expect(200);
    await api('post', `/sales/${sale.id}/cancel`).send({ reason: 'Wrong' }).expect(409);
    await api('post', `/sales/${sale.id}/returns`).send({ requestId: requestId(), items: [{ itemId: sale.items[0].id, quantity: '1' }] }).expect(409);
    await api('put', `/sales/${sale.id}/items`).send({ requestId: requestId(), reason: 'Weighed again', chargeGst: false, items: [{ productId: silverKg, sellingPrice: '280', quantity: '5', sections: top(1) }] }).expect(409);
  });

  it('keeps the KG product in step with its finish', async () => {
    const price = async (id: string) => (await api('get', `/products/${id}`)).body.data;
    const before = await price(silverKg);
    expect(before).toMatchObject({ name: 'Aluminium Silver', unit: 'KG', sellingPrice: '280', section: null });
    const changed = (await api('patch', `/aluminium/finishes/${silver}`).send({ sellingRate: '295.50' }).expect(200)).body.data;
    expect(changed.repriced).toEqual([{ id: silverKg, revision: before.revision + 1 }]);
    expect((await price(silverKg)).sellingPrice).toBe('295.5');
    // Its cost, GST and HSN are set on it; its price, name and unit follow the finish.
    expect((await api('patch', `/products/${silverKg}`).send({ purchasePrice: '240', gstRate: '18', hsnCode: '7604', sellingPrice: '1' }).expect(200)).body.data).toMatchObject({ purchasePrice: '240', gstRate: '18', sellingPrice: '295.5', usesFinishRate: true });
    await api('patch', `/products/${silverKg}`).send({ status: 'INACTIVE' }).expect(409);
    await api('patch', `/products/${silverKg}`).send({ finishId: null }).expect(409);
    await api('patch', `/aluminium/finishes/${silver}`).send({ name: 'Anodised' }).expect(200);
    expect((await price(silverKg)).name).toBe('Aluminium Anodised');
    const snapshot = (await api('get', '/sync/snapshot').expect(200)).body.data;
    expect(snapshot.aluminiumFinishes.map((f: { name: string }) => f.name)).toEqual(['Anodised', 'Color']);
  });

  it('puts a late bill on its own date and always agrees with stock', async () => {
    await api('post', '/inventory/adjustments').send({ productId: silverKg, type: 'ADJUSTMENT_IN', quantity: '50' }).expect(201);
    await buy('20', top(4), { purchaseDate: day(-3) }).expect(201);
    expect(silverOf(await account(day(-3), day(-3)))).toMatchObject({ bought: '20.000', opening: '0.000', closing: '20.000', stock: '70.000' });
    expect(silverOf(await account())).toMatchObject({ opening: '20.000', adjusted: '50.000', closing: '70.000' });
    await api('get', `/aluminium/account?from=${day()}&to=${day(-1)}`).expect(400);
    await api('get', '/aluminium/account?from=2026-02-31&to=2026-03-01').expect(400);
  });

  it('keeps sections and finishes unique and valid', async () => {
    await api('post', '/products').send(sectionBody('3 track  TOP', silver)).expect(409);
    await api('post', '/products').send(sectionBody('Handle', silver, { unit: 'KG' })).expect(400);
    await api('post', '/products').send(sectionBody('Handle', silver, { pieceLengthFeet: '0' })).expect(400);
    await api('post', '/products').send(sectionBody('Handle', 'no-such-finish')).expect(404);
    await api('post', '/products').send({ ...sectionBody('Handle', silver), finishId: undefined }).expect(400);
    await api('post', '/products').send({ ...sectionBody('Handle', silver), section: undefined }).expect(400);
    await api('post', '/aluminium/finishes').send({ name: 'silver ', sellingRate: '1' }).expect(409);
    await api('post', '/aluminium/finishes').send({ name: 'Zero', sellingRate: '0' }).expect(400);
    await api('patch', `/aluminium/finishes/${silver}`).send({ status: 'INACTIVE' }).expect(409);
    const id = `fin_${randomUUID()}`;
    for (let i = 0; i < 2; i++) expect((await api('post', '/aluminium/finishes').send({ id, name: 'Wooden', sellingRate: '350' }).expect(201)).body.data.id).toBe(id);
    expect(await prisma.product.count({ where: { finishId: id } })).toBe(1);
    await api('patch', `/aluminium/finishes/${id}`).send({ status: 'INACTIVE' }).expect(200);
    expect((await prisma.product.findFirstOrThrow({ where: { finishId: id } })).status).toBe('INACTIVE');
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

  it('buys in bundles, keeps them with the line, and edits and imports them', async () => {
    const inBundles = (...bundles: { kg: string; sections: Row[] }[]) => ({ items: [{ productId: silverKg, quantity: String(bundles.reduce((sum, bundle) => sum + Number(bundle.kg), 0)), bundles, purchasePrice: '250' }] });
    const first = { kg: '27.5', sections: top(12) };
    const second = { kg: '30', sections: [...top(10), { productId: railSilver, pieces: 2 }] };
    const purchase = (await buy('0', undefined, inBundles(first, second)).expect(201)).body.data;
    expect(purchase.items[0]).toMatchObject({ quantity: '57.5', sections: [{ pieces: 22, stockFeet: '352' }, { name: 'Rail', pieces: 2 }], bundles: [{ kg: '27.5', sections: [{ name: '3 Track Top', pieces: 12, lengthFeet: '16' }] }, { kg: '30', sections: [{ pieces: 10 }, { name: 'Rail', lengthFeet: '12' }] }] });
    expect([await stock(silverKg), await stock(), await stock(railSilver)]).toEqual([57.5, 352, 24]);
    await buy('0', undefined, { items: [{ ...inBundles(first, second).items[0], quantity: '57' }] }).expect(400);
    await buy('0', undefined, { items: [{ ...inBundles(first, second).items[0], sections: top(1) }] }).expect(400);
    await buy('0', undefined, inBundles(first, { kg: '5', sections: [] })).expect(422);
    await api('post', '/sales').send({ customerId, saleDate: day(), paymentMethod: 'CASH', chargeGst: false, items: [{ productId: silverKg, quantity: '57.5', bundles: [first, second], sellingPrice: '280' }] }).expect(422);

    const edited = (await api('put', `/purchases/${purchase.id}/items`).send({ requestId: requestId(), reason: 'Weighed again', chargeGst: false, ...inBundles(first, { ...second, kg: '32' }) }).expect(200)).body.data;
    expect(edited.items[0].bundles[1].kg).toBe('32');
    expect([await stock(silverKg), await stock()]).toEqual([59.5, 352]);

    // One bundle is the line itself.
    const single = (await buy('0', undefined, inBundles(first)).expect(201)).body.data;
    expect(single.items[0]).toMatchObject({ quantity: '27.5', bundles: null });

    const row = (number: number, section: string, pieces: number) => ({ row: number, section, pieces });
    const bill = (billRef: string, quantity: string) => ({ rows: [2, 3], billRef, date: day(), party: 'Jindal', lines: [{ row: 2, finish: 'Silver', quantity, price: '250', bundles: [{ row: 2, name: '1', kg: '10', sections: [row(2, 'Rail', 1)] }, { row: 3, name: '2', kg: '12.5', sections: [row(3, 'rail', 2)] }] }] });
    const imported = (await api('post', '/imports/purchases').send({ dryRun: false, records: [bill('BN1', '22.5'), bill('BN2', '22')] }).expect(200)).body.data;
    expect(imported.results.map((r: { status: string }) => r.status)).toEqual(['created', 'error']);
    expect([await stock(silverKg), await stock(railSilver)]).toEqual([109.5, 60]);
  });

  it('imports sections, then purchases and sales that name them', async () => {
    const sections = (await api('post', '/imports/aluminium-sections').send({ dryRun: false, records: [
      { row: 2, section: 'Interlock', finish: 'silver', lengthFeet: '15', openingPieces: 4, openingFeet: '3' },
      { row: 3, section: 'Interlock', finish: 'Gold' },
      { row: 4, section: 'rail', finish: 'Silver' },
    ] }).expect(200)).body.data;
    expect(sections.results.map((r: { status: string }) => r.status)).toEqual(['created', 'error', 'exists']);
    const interlock = sections.results[0].id;
    expect(await stock(interlock)).toBe(63);

    const line = { row: 2, finish: 'SILVER', quantity: '40', price: '250', sections: [{ row: 2, section: 'interlock', pieces: 2, lengthFeet: '12' }, { row: 3, section: 'Rail', pieces: 1 }] };
    const bought = { rows: [2, 3], billRef: 'P1', date: day(), party: 'Jindal', lines: [line] };
    const purchases = (await api('post', '/imports/purchases').send({ dryRun: false, records: [bought, { ...bought, billRef: 'P2', lines: [{ ...line, sections: [{ row: 5, section: 'Nope' }] }] }] }).expect(200)).body.data;
    expect(purchases.results.map((r: { status: string }) => r.status)).toEqual(['created', 'error']);
    expect(purchases.results[1].message).toContain('no section called Nope in Silver');
    expect([await stock(silverKg), await stock(interlock), await stock(railSilver)]).toEqual([40, 87, 12]);
    expect((await api('post', '/imports/purchases').send({ dryRun: false, records: [bought] })).body.data.results[0].status).toBe('exists');

    const sale = (quantity: string) => ({ rows: [2], billRef: `B${quantity}`, date: day(), lines: [{ row: 2, finish: 'Silver', quantity, sections: [{ row: 2, section: 'Interlock', feet: '5.5' }] }] });
    const sales = (await api('post', '/imports/sales').send({ dryRun: true, records: [sale('30'), sale('11')] }).expect(200)).body.data;
    expect(sales.results.map((r: { status: string }) => r.status)).toEqual(['ok', 'error']);
    expect((await api('post', '/imports/sales').send({ dryRun: false, records: [sale('30')] })).body.data.results[0].status).toBe('created');
    expect([await stock(silverKg), await stock(interlock)]).toEqual([10, 81.5]);

    const sku = (await prisma.product.findUniqueOrThrow({ where: { id: silverKg } })).sku;
    const wrong = (await api('post', '/imports/sales').send({ dryRun: true, records: [{ rows: [2], billRef: 'B9', date: day(), lines: [{ row: 2, sku, quantity: '1' }] }] })).body.data;
    expect(wrong.results[0].message).toContain('aluminium sales file');
  });
});
