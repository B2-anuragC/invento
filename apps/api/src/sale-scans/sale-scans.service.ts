import { BadRequestException, HttpException, HttpStatus, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { ProductStatus } from '@prisma/client';
import { aliasNamesByProduct, buildFoundBills, buildScanProposal, CATALOGUE_LIMIT, NOT_A_SALE_BILL_MESSAGE, normaliseBox, regionPixels, validRegion, type BillReading, type BillsOnPhoto, type MatchAlias, type MatchProduct, type SaleBillScan, type ScanBox } from '@invento/shared';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { requireBusinessPermission } from '../auth/business-access.js';
import { FilesService } from '../files/files.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BillReader, type BillImage } from './bill-reader.js';
import { ProductAliasesService } from '../product-aliases/product-aliases.service.js';

export { CATALOGUE_LIMIT, normaliseBox };

const RATE_LIMIT = { scans: 20, windowMs: 60_000 };

// Claude's image limits for Opus 4.7 and later (docs: vision coordinates).
const MAX_EDGE = 2576;
const MAX_TOKENS = 4784;

/** The size Claude resizes an image to, so pixel boxes can be mapped back. */
export function resizedSize(width: number, height: number): { width: number; height: number } {
  const fits = (w: number, h: number) => Math.ceil(w / 28) * 28 <= MAX_EDGE && Math.ceil(h / 28) * 28 <= MAX_EDGE && Math.ceil(w / 28) * Math.ceil(h / 28) <= MAX_TOKENS;
  if (fits(width, height)) return { width, height };
  if (height > width) { const swapped = resizedSize(height, width); return { width: swapped.height, height: swapped.width }; }
  const aspect = width / height;
  let lo = 1; let hi = width;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, Math.max(roundHalfEven(mid / aspect), 1))) lo = mid; else hi = mid;
  }
  return { width: lo, height: Math.max(roundHalfEven(lo / aspect), 1) };
}
function roundHalfEven(value: number) {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

type SellingOption = { id?: unknown; name?: unknown; unit?: unknown };

@Injectable()
export class SaleScansService {
  private readonly recent = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly reader: BillReader,
    private readonly aliases: ProductAliasesService,
  ) {}

  /** The uploaded bill photo of this business, once the person may scan and the reader is set up. */
  private async photo(userId: string, businessId: string, imageUrl: string, now: number): Promise<{ url: string; data: Buffer }> {
    await requireBusinessPermission(this.prisma, userId, businessId, 'sales.create');
    if (!this.reader.configured) throw new HttpException('Bill scanning is not set up on this server.', HttpStatus.SERVICE_UNAVAILABLE);
    this.limit(userId, now);

    const stored = await this.files.reference(businessId, imageUrl, 'sale');
    const id = /^\/files\/([a-f0-9]{64})\/original$/.exec(stored.url)?.[1];
    if (!id) throw new BadRequestException('Upload the bill photo before scanning it.');
    return { url: stored.url, data: (await this.files.read(businessId, id, 'original')).data };
  }

  /**
   * Finds the separate bills on an uploaded photo, before any of them is read,
   * so the person chooses which one to scan. Reads no items and writes nothing.
   */
  async bills(userId: string, businessId: string, imageUrl: string, now = Date.now()): Promise<BillsOnPhoto> {
    const stored = await this.photo(userId, businessId, imageUrl, now);
    const image = await this.prepare(stored.data);
    const finding = await this.reader.find(image.forReader);
    return { image: { url: stored.url, width: image.width, height: image.height }, bills: buildFoundBills({ finding, seen: image.forReader, newId: randomUUID }) };
  }

  /**
   * Reads a bill photo already uploaded to this business and proposes sale
   * lines. With `region`, only that part of the photo (the chosen bill) is
   * read: the rest of the page is blanked out before the reader sees it. Writes nothing.
   */
  async scan(userId: string, businessId: string, imageUrl: string, now = Date.now(), chosen?: unknown): Promise<SaleBillScan> {
    const region = chosen === undefined || chosen === null ? undefined : validRegion(chosen);
    if (region === null) throw new BadRequestException('Mark a larger part of the photo to scan.');
    const stored = await this.photo(userId, businessId, imageUrl, now);
    const image = await this.prepare(region ? await this.part(stored.data, region) : stored.data);

    const rows = await this.prisma.product.findMany({
      where: { businessId, status: ProductStatus.ACTIVE },
      select: { id: true, name: true, sku: true, unit: true, sellingPrice: true, sellingOptions: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const products: MatchProduct[] = rows.map((row) => ({
      id: row.id, name: row.name, sku: row.sku, unit: row.unit,
      sellingOptions: (Array.isArray(row.sellingOptions) ? (row.sellingOptions as SellingOption[]) : [])
        .filter((option) => typeof option?.id === 'string' && typeof option.unit === 'string')
        .map((option) => ({ id: option.id as string, unit: option.unit as string, ...(typeof option.name === 'string' ? { name: option.name } : {}) })),
    }));
    const catalogue = products.slice(0, CATALOGUE_LIMIT);
    const prices = new Map(rows.map((row) => [row.id, row.sellingPrice.toFixed(2)]));

    const aliases = await this.aliases.forBusiness(businessId);
    const names = aliasNamesByProduct(aliases);
    const reading = await this.reader.read(image.forReader, catalogue.map((product) => ({ name: product.name, unit: product.unit, price: prices.get(product.id) ?? '0.00', aliases: names.get(product.id) })));
    return this.proposal(reading, products, catalogue, { url: stored.url, width: image.width, height: image.height }, image.forReader, aliases);
  }

  proposal(reading: BillReading, products: MatchProduct[], catalogue: MatchProduct[], image: SaleBillScan['image'], seen: { width: number; height: number }, aliases: readonly MatchAlias[] = []): SaleBillScan {
    if (!reading.isSaleBill) throw new UnprocessableEntityException(NOT_A_SALE_BILL_MESSAGE);
    return buildScanProposal({ reading, products, catalogue, image, seen, newId: randomUUID, aliases });
  }

  /**
   * The photo with everything outside the chosen part blanked to white, so
   * nothing else can be read. The page keeps its size and shape: a cropped
   * strip made the reader place its line boxes wrongly.
   */
  private async part(data: Buffer, region: ScanBox): Promise<Buffer> {
    try {
      const metadata = await sharp(data).metadata();
      if (!metadata.width || !metadata.height) throw new Error('No size');
      const kept = regionPixels(region, { width: metadata.width, height: metadata.height });
      const chosen = await sharp(data).extract(kept).png().toBuffer();
      return await sharp({ create: { width: metadata.width, height: metadata.height, channels: 3, background: '#ffffff' } })
        .composite([{ input: chosen, left: kept.left, top: kept.top }])
        .webp({ quality: 90 })
        .toBuffer();
    } catch {
      throw new BadRequestException('Could not open this bill photo. Take the photo again.');
    }
  }

  /** Orients the stored photo and keeps it within Claude's limits, so boxes map onto it. */
  private async prepare(data: Buffer): Promise<{ width: number; height: number; forReader: BillImage }> {
    try {
      const metadata = await sharp(data).metadata();
      const width = metadata.width ?? 0;
      const height = metadata.height ?? 0;
      if (!width || !height) throw new Error('No size');
      const target = resizedSize(width, height);
      if (target.width === width && target.height === height && metadata.format === 'webp') {
        return { width, height, forReader: { data, mimeType: 'image/webp', width, height } };
      }
      const resized = await sharp(data).resize(target.width, target.height, { fit: 'fill' }).webp({ quality: 85 }).toBuffer();
      return { width, height, forReader: { data: resized, mimeType: 'image/webp', width: target.width, height: target.height } };
    } catch {
      throw new BadRequestException('Could not open this bill photo. Take the photo again.');
    }
  }

  private limit(userId: string, now: number) {
    const since = now - RATE_LIMIT.windowMs;
    const times = (this.recent.get(userId) ?? []).filter((time) => time > since);
    if (times.length >= RATE_LIMIT.scans) throw new HttpException('Too many bill scans in a minute. Wait a moment and try again.', HttpStatus.TOO_MANY_REQUESTS);
    times.push(now);
    this.recent.set(userId, times);
    if (this.recent.size > 10_000) for (const [key, value] of this.recent) if (!value.some((time) => time > since)) this.recent.delete(key);
  }
}
