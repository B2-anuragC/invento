import { DEFAULT_ROLE_PERMISSIONS } from '@invento/shared';
import { BadRequestException, ForbiddenException, HttpException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import sharp from 'sharp';
import type { BillFinding, BillReading } from './bill-reader.js';
import { SaleScansService, normaliseBox, resizedSize } from './sale-scans.service.js';

const IMAGE = '/files/' + 'a'.repeat(64) + '/original';

const reading = (extra: Partial<BillReading> = {}): BillReading => ({
  isSaleBill: true,
  lines: [
    { text: 'chawal 2kg @50 100', name: 'chawal', quantity: 2, unit: 'KG', rate: 50, amount: 100, box: { x: 10, y: 20, width: 180, height: 30 }, readConfidence: 0.97, catalogIndex: 0, catalogConfidence: 0.95 },
    { text: 'sugar 1 45', name: 'Sugar', quantity: 1, unit: null, rate: null, amount: 45, box: { x: 10, y: 60, width: 500, height: 30 }, readConfidence: 0.99, catalogIndex: 1, catalogConfidence: 0.99 },
  ],
  written: { date: '2026-12-01', customerName: ' Ravi ', total: 145 },
  ...extra,
});

async function setup(options: { role?: string; configured?: boolean; reading?: BillReading; finding?: BillFinding; fileKind?: string; aliases?: unknown[]; paper?: string } = {}) {
  const role = options.role ?? 'OWNER';
  const photo = await sharp({ create: { width: 400, height: 300, channels: 3, background: options.paper ?? '#ffffff' } }).webp().toBuffer();
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ isActive: true, isPlatformAdmin: false })) },
    businessUser: { findUnique: vi.fn(async () => ({ role, isActive: true, business: { isActive: true }, roleDefinition: { permissions: [...(DEFAULT_ROLE_PERMISSIONS[role] ?? [])] } })) },
    business: { findUnique: vi.fn(async () => ({ status: 'ACTIVE' })) },
    product: {
      findMany: vi.fn(async () => [
        { id: 'rice', name: 'Rice', sku: 'RICE-1', unit: 'KG', sellingPrice: new Prisma.Decimal('50'), sellingOptions: [] },
        { id: 'sugar', name: 'Sugar', sku: 'SUG-1', unit: 'KG', sellingPrice: new Prisma.Decimal('45'), sellingOptions: [{ id: 'bad' }] },
      ]),
    },
    sale: { create: vi.fn() },
  };
  const files = {
    reference: vi.fn(async (_b: string, value: string, kind: string) => {
      if ((options.fileKind ?? 'sale') !== kind) throw new BadRequestException('This file belongs to a different upload type.');
      return { name: 'bill.webp', mimeType: 'image/webp', url: value, thumbnailUrl: value.replace('original', 'thumbnail') };
    }),
    read: vi.fn(async () => ({ data: photo, manifest: {}, mimeType: 'image/webp' })),
  };
  const reader = { configured: options.configured ?? true, read: vi.fn(async () => options.reading ?? reading()), find: vi.fn(async () => options.finding ?? { bills: [] }) };
  const aliases = { forBusiness: vi.fn(async () => options.aliases ?? []) };
  const service = new SaleScansService(prisma as never, files as never, reader as never, aliases as never);
  return { service, prisma, files, reader, aliases };
}

describe('resizedSize and normaliseBox', () => {
  it('leaves images inside the limits alone and shrinks larger ones', () => {
    expect(resizedSize(1600, 1200)).toEqual({ width: 1600, height: 1200 });
    const big = resizedSize(4000, 3000);
    expect(Math.ceil(big.width / 28) * Math.ceil(big.height / 28)).toBeLessThanOrEqual(4784);
    expect(big.width / big.height).toBeCloseTo(4 / 3, 1);
    const tall = resizedSize(3000, 4000);
    expect(tall).toEqual({ width: big.height, height: big.width });
  });
  it('turns pixels into clamped fractions', () => {
    expect(normaliseBox({ x: 40, y: 30, width: 200, height: 60 }, { width: 400, height: 300 })).toEqual({ x: 0.1, y: 0.1, width: 0.5, height: 0.2 });
    expect(normaliseBox({ x: -10, y: 280, width: 500, height: 100 }, { width: 400, height: 300 })).toEqual({ x: 0, y: 0.9333, width: 1, height: 0.0667 });
    expect(normaliseBox({ x: 500, y: 10, width: 10, height: 10 }, { width: 400, height: 300 })).toBeNull();
  });
});

describe('SaleScansService.scan', () => {
  it('proposes matched lines with boxes and writes nothing', async () => {
    const { service, prisma, reader } = await setup();
    const scan = await service.scan('user-1', 'business-1', IMAGE);
    expect(reader.read).toHaveBeenCalledWith(
      expect.objectContaining({ width: 400, height: 300, mimeType: 'image/webp' }),
      [{ name: 'Rice', unit: 'KG', price: '50.00' }, { name: 'Sugar', unit: 'KG', price: '45.00' }],
    );
    expect(scan.image).toEqual({ url: IMAGE, width: 400, height: 300 });
    expect(scan.lines).toHaveLength(2);
    expect(scan.lines[0]).toMatchObject({ name: 'chawal', quantity: '2', unit: 'KG', rate: '50', amount: '100', match: { productId: 'rice', source: 'ai' }, box: { x: 0.025, y: 0.0667, width: 0.45, height: 0.1 } });
    expect(scan.lines[1]).toMatchObject({ match: { productId: 'sugar', source: 'exact' }, rate: null, amount: '45' });
    expect(scan.lines[1].box?.width).toBeCloseTo(0.975);
    expect(scan.written).toEqual({ date: '2026-12-01', customerName: 'Ravi', total: '145' });
    expect(scan.warnings).toEqual([]);
    expect(prisma.sale.create).not.toHaveBeenCalled();
  });

  it('matches a name the shop taught it and tells the reader that name', async () => {
    const aliases = [{ id: 'a1', businessId: 'business-1', productId: 'rice', sellingOptionId: null, alias: 'Chawal', normalized: 'chawal', source: 'SCAN', timesConfirmed: 3, lastUsedAt: new Date(), createdById: 'user-1', createdAt: new Date(), updatedAt: new Date() }];
    const { service, reader } = await setup({ aliases });
    const scan = await service.scan('user-1', 'business-1', IMAGE);
    expect(reader.read).toHaveBeenCalledWith(expect.anything(), [{ name: 'Rice', unit: 'KG', price: '50.00', aliases: ['Chawal'] }, { name: 'Sugar', unit: 'KG', price: '45.00' }]);
    expect(scan.lines[0].match).toEqual({ productId: 'rice', source: 'alias' });
  });

  it('warns when the lines do not add up to the written total', async () => {
    const { service } = await setup({ reading: reading({ written: { date: 'yesterday', customerName: null, total: 200 } }) });
    const scan = await service.scan('user-1', 'business-1', IMAGE);
    expect(scan.written.date).toBeNull();
    expect(scan.warnings[0]).toContain('₹145.00');
  });

  it('caps confidence for a line missing its quantity or price', async () => {
    const base = reading();
    const { service } = await setup({ reading: { ...base, lines: [{ ...base.lines[1], name: 'Sugar', quantity: null }] } });
    const scan = await service.scan('user-1', 'business-1', IMAGE);
    expect(scan.lines[0].confidence).toBeLessThan(0.7);
  });

  it('refuses a photo that is not a bill', async () => {
    const { service } = await setup({ reading: reading({ isSaleBill: false, lines: [] }) });
    await expect(service.scan('user-1', 'business-1', IMAGE)).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('needs sales.create', async () => {
    const { service, reader } = await setup({ role: 'VIEWER' });
    await expect(service.scan('user-1', 'business-1', IMAGE)).rejects.toBeInstanceOf(ForbiddenException);
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('only reads sale photos of this business', async () => {
    const { service, reader } = await setup({ fileKind: 'product' });
    await expect(service.scan('user-1', 'business-1', IMAGE)).rejects.toBeInstanceOf(BadRequestException);
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('answers 503 when no API key is set', async () => {
    const { service } = await setup({ configured: false });
    await expect(service.scan('user-1', 'business-1', IMAGE)).rejects.toMatchObject({ status: 503 });
  });

  it('blanks the page outside the chosen part before reading, and keeps its size', async () => {
    const { service, reader } = await setup({ paper: '#000000' });
    const whole = await service.scan('user-1', 'business-1', IMAGE);
    const scan = await service.scan('user-1', 'business-1', IMAGE, Date.now(), { x: 0.5, y: 0, width: 0.5, height: 1 });
    const sent = (reader.read.mock.calls[1] as unknown as [{ data: Buffer; width: number; height: number }])[0];
    expect(sent).toMatchObject({ width: 400, height: 300 });
    const { data, info } = await sharp(sent.data).raw().toBuffer({ resolveWithObject: true });
    const red = (x: number, y: number) => data[(y * info.width + x) * info.channels];
    expect(red(50, 150)).toBeGreaterThan(240);
    expect(red(350, 150)).toBeLessThan(15);
    expect(scan.image).toEqual({ url: IMAGE, width: 400, height: 300 });
    expect(scan.lines[0].box).toEqual(whole.lines[0].box);
  });

  it('refuses a part too small to hold a bill, before reading anything', async () => {
    const { service, reader } = await setup();
    await expect(service.scan('user-1', 'business-1', IMAGE, Date.now(), { x: 0, y: 0, width: 0.01, height: 1 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.scan('user-1', 'business-1', IMAGE, Date.now(), { x: 'a' })).rejects.toBeInstanceOf(BadRequestException);
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('limits each person to 20 scans a minute', async () => {
    const { service } = await setup();
    for (let i = 0; i < 20; i++) await service.scan('user-1', 'business-1', IMAGE, 1_000 + i);
    const error = await service.scan('user-1', 'business-1', IMAGE, 2_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    await expect(service.scan('user-2', 'business-1', IMAGE, 2_000)).resolves.toBeDefined();
    await expect(service.scan('user-1', 'business-1', IMAGE, 70_000)).resolves.toBeDefined();
  });
});

describe('SaleScansService.bills', () => {
  const finding: BillFinding = { bills: [
    { box: { x: 20, y: 160, width: 360, height: 120 }, customerName: 'Ramesh', date: '2026-12-30', total: 12400, items: 8 },
    { box: { x: 20, y: 15, width: 360, height: 120 }, customerName: null, date: null, total: null, items: 2 },
  ] };

  it('outlines each bill on the page, top to bottom, and reads no items', async () => {
    const { service, reader, prisma } = await setup({ finding });
    const found = await service.bills('user-1', 'business-1', IMAGE);
    expect(found.image).toEqual({ url: IMAGE, width: 400, height: 300 });
    expect(found.bills.map((bill) => bill.box)).toEqual([{ x: 0.05, y: 0.05, width: 0.9, height: 0.4 }, { x: 0.05, y: 0.5333, width: 0.9, height: 0.4 }]);
    expect(found.bills[1]).toMatchObject({ customerName: 'Ramesh', date: '2026-12-30', total: '12400', items: 8 });
    expect(reader.read).not.toHaveBeenCalled();
    expect(prisma.product.findMany).not.toHaveBeenCalled();
  });

  it('needs sales.create and a sale photo of this business', async () => {
    const viewer = await setup({ role: 'VIEWER', finding });
    await expect(viewer.service.bills('user-1', 'business-1', IMAGE)).rejects.toBeInstanceOf(ForbiddenException);
    const other = await setup({ fileKind: 'product', finding });
    await expect(other.service.bills('user-1', 'business-1', IMAGE)).rejects.toBeInstanceOf(BadRequestException);
    expect(viewer.reader.find).not.toHaveBeenCalled();
    expect(other.reader.find).not.toHaveBeenCalled();
  });

  it('counts towards the same per-minute limit as reading', async () => {
    const { service } = await setup({ finding });
    for (let i = 0; i < 20; i++) await service.bills('user-1', 'business-1', IMAGE, 1_000 + i);
    await expect(service.scan('user-1', 'business-1', IMAGE, 2_000)).rejects.toMatchObject({ status: 429 });
  });
});
