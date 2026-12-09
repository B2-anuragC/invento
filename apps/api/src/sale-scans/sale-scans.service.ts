import { BadRequestException, HttpException, HttpStatus, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { ProductStatus } from '@prisma/client';
import { linesTotalMismatch, type SaleBillScan, type ScanBox } from '@invento/shared';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { requireBusinessPermission } from '../auth/business-access.js';
import { FilesService } from '../files/files.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BillReader, type BillImage, type BillReading } from './bill-reader.js';
import { matchLine, type MatchProduct } from './match-products.js';

/** Products sent to the reader so it can map local names; the rest are still matched by spelling. */
export const CATALOGUE_LIMIT = 500;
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

/** A pixel box on the image Claude saw, as clamped fractions of that image. */
export function normaliseBox(box: { x: number; y: number; width: number; height: number }, seen: { width: number; height: number }): ScanBox | null {
  const values = [box.x, box.y, box.width, box.height];
  if (values.some((value) => !Number.isFinite(value))) return null;
  const x1 = Math.min(Math.max(box.x, 0), seen.width);
  const y1 = Math.min(Math.max(box.y, 0), seen.height);
  const x2 = Math.min(Math.max(box.x + box.width, 0), seen.width);
  const y2 = Math.min(Math.max(box.y + box.height, 0), seen.height);
  if (x2 - x1 < 1 || y2 - y1 < 1) return null;
  const r = (value: number) => Math.round(value * 10000) / 10000;
  return { x: r(x1 / seen.width), y: r(y1 / seen.height), width: r((x2 - x1) / seen.width), height: r((y2 - y1) / seen.height) };
}

/** A non-negative decimal string with at most `places` decimals, or null. */
function decimal(value: number | null, places: number): string | null {
  if (value === null || !Number.isFinite(value) || value < 0) return null;
  return Number(value.toFixed(places)).toString();
}

type SellingOption = { id?: unknown; name?: unknown; unit?: unknown };

@Injectable()
export class SaleScansService {
  private readonly recent = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly reader: BillReader,
  ) {}

  /** Reads a bill photo already uploaded to this business and proposes sale lines. Writes nothing. */
  async scan(userId: string, businessId: string, imageUrl: string, now = Date.now()): Promise<SaleBillScan> {
    await requireBusinessPermission(this.prisma, userId, businessId, 'sales.create');
    if (!this.reader.configured) throw new HttpException('Bill scanning is not set up on this server.', HttpStatus.SERVICE_UNAVAILABLE);
    this.limit(userId, now);

    const stored = await this.files.reference(businessId, imageUrl, 'sale');
    const id = /^\/files\/([a-f0-9]{64})\/original$/.exec(stored.url)?.[1];
    if (!id) throw new BadRequestException('Upload the bill photo before scanning it.');
    const file = await this.files.read(businessId, id, 'original');
    const image = await this.prepare(file.data);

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

    const reading = await this.reader.read(image.forReader, catalogue.map((product) => ({ name: product.name, unit: product.unit, price: prices.get(product.id) ?? '0.00' })));
    return this.proposal(reading, products, catalogue, { url: stored.url, width: image.width, height: image.height }, image.forReader);
  }

  proposal(reading: BillReading, products: MatchProduct[], catalogue: MatchProduct[], image: SaleBillScan['image'], seen: { width: number; height: number }): SaleBillScan {
    if (!reading.isSaleBill) throw new UnprocessableEntityException('This photo does not look like a sale bill. Photograph the bill so its items are readable.');
    const lines = reading.lines
      .filter((line) => line.name.trim() || line.text.trim())
      .map((line) => {
        const quantity = decimal(line.quantity, 3);
        const rate = decimal(line.rate, 2);
        const amount = decimal(line.amount, 2);
        const read = Math.min(1, Math.max(0, line.readConfidence));
        const matched = matchLine({ name: line.name || line.text, unit: line.unit, readConfidence: read, catalogIndex: line.catalogIndex, catalogConfidence: line.catalogConfidence }, products, catalogue);
        // A line missing its quantity or price can't be sure, however well it matched.
        const complete = quantity !== null && (rate !== null || amount !== null);
        return {
          id: randomUUID(),
          text: line.text.trim().slice(0, 300),
          name: line.name.trim().slice(0, 160),
          quantity,
          unit: line.unit,
          rate,
          amount,
          box: normaliseBox(line.box, seen),
          readConfidence: Math.round(read * 1000) / 1000,
          confidence: complete ? matched.confidence : Math.min(matched.confidence, 0.69),
          match: matched.match,
          candidates: matched.candidates,
        };
      });
    const total = decimal(reading.written.total, 2);
    const date = reading.written.date && /^\d{4}-\d{2}-\d{2}$/.test(reading.written.date) ? reading.written.date : null;
    const warnings: string[] = [];
    if (!lines.length) warnings.push('No items were found on this bill. Try a clearer, closer photo.');
    const mismatch = linesTotalMismatch(lines, total);
    if (mismatch) warnings.push(mismatch);
    if (products.length > CATALOGUE_LIMIT) warnings.push(`Only the first ${CATALOGUE_LIMIT} products were offered to the reader; check matches for the rest.`);
    return { image, lines, written: { date, customerName: reading.written.customerName?.trim().slice(0, 160) || null, total }, warnings };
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
