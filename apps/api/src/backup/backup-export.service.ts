import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import yazl from 'yazl';
import { BACKUP_FORMAT, BACKUP_MIME_TYPE, BACKUP_VERSION, backupFileName, type BackupBusiness, type BackupManifest, type BackupTable } from '@invento/shared';
import { requireBusinessMembership } from '../auth/business-access.js';
import { recordActivity } from '../activity/activity-log.js';
import { FilesService } from '../files/files.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ENTRY, type Row } from './backup-archive.js';
import { FILE_COLUMNS, fileReferences, TABLE_SPECS } from './backup-tables.js';

export const OWNER_ONLY = 'Only the shop owner can download or restore a full backup.';
const PAGE = 1000;

/** Backups carry every price, contact and bill, so only an owner (never platform support) may make or restore one. */
export async function requireOwner(prisma: PrismaService, userId: string, businessId: string) {
  const membership = await requireBusinessMembership(prisma, userId, businessId, false);
  if (membership.role !== 'OWNER') throw new ForbiddenException(OWNER_ONLY);
  return membership;
}

type Delegate = { findMany(args: object): Promise<Row[]> };

@Injectable()
export class BackupExportService {
  private readonly logger = new Logger(BackupExportService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
  ) {}

  private delegate(model: string): Delegate {
    return (this.prisma as unknown as Record<string, Delegate>)[model];
  }

  /** Streams the whole shop as one zip to `res`. Records are read page by page and files one at a time. */
  async export(userId: string, businessId: string, res: Response) {
    await requireOwner(this.prisma, userId, businessId);
    const shop = await this.prisma.business.findUniqueOrThrow({ where: { id: businessId } });
    const business: BackupBusiness = {
      name: shop.name,
      slug: shop.slug,
      email: shop.email,
      phone: shop.phone,
      address: shop.address,
      gstin: shop.gstin,
      stateCode: shop.stateCode,
      invoicePrefix: shop.invoicePrefix,
      purchasePrefix: shop.purchasePrefix,
      membersCanViewPurchasePrice: shop.membersCanViewPurchasePrice,
    };

    // The file list must be known before streaming starts; files whose bytes are gone are listed, not exported.
    const fileIds = new Set<string>();
    for (const { model, select } of FILE_COLUMNS) {
      for (const row of await this.delegate(model).findMany({ where: { businessId }, select })) for (const id of fileReferences(row)) fileIds.add(id);
    }
    const files: { id: string; meta: Row }[] = [];
    const missingFiles: string[] = [];
    for (const id of [...fileIds].sort()) {
      try {
        const { manifest } = await this.files.read(businessId, id, 'thumbnail');
        files.push({ id, meta: { id, kind: manifest.kind, name: manifest.name, mimeType: manifest.mimeType, originalType: manifest.originalType } });
      } catch (error) {
        if (!(error instanceof NotFoundException) && !(error instanceof Error && error.name === 'NoSuchKey')) throw error;
        missingFiles.push(`/files/${id}/original`);
      }
    }

    await recordActivity(this.prisma, { businessId, actorId: userId, action: 'SHOP_EXPORTED', entityType: 'settings', entityId: businessId, summary: `Downloaded a full backup of ${shop.name}` });

    const hashes: Record<string, string> = {};
    const counts = { files: files.length } as BackupManifest['counts'];
    const userIds = new Set<string>();
    const zip = new yazl.ZipFile();
    /** Adds an entry whose content is made only when the zip reaches it, hashing it on the way. */
    const add = (name: string, source: () => Readable | Promise<Readable>, compress = true) =>
      zip.addReadStreamLazy(name, { compress }, (callback) => {
        Promise.resolve()
          .then(source)
          .then((stream) => {
            const hash = createHash('sha256');
            const hashed = new Transform({
              transform(chunk, _encoding, next) {
                hash.update(chunk);
                next(null, chunk);
              },
              flush(next) {
                hashes[name] = hash.digest('hex');
                next();
              },
            });
            stream.on('error', (error) => hashed.destroy(error));
            callback(null, stream.pipe(hashed));
          }, (error) => callback(error, undefined as never));
      });
    const text = (value: unknown) => Readable.from([Buffer.from(JSON.stringify(value, null, 2))]);

    add(ENTRY.business, () => text(business));
    for (const spec of TABLE_SPECS) {
      add(ENTRY.table(spec.table), () => Readable.from(this.rows(spec.table, businessId, counts, userIds)));
    }
    add(ENTRY.users, async () => {
      const users = await this.prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true }, orderBy: { id: 'asc' } });
      return Readable.from(users.map((u) => `${JSON.stringify(u)}\n`));
    });
    for (const { id, meta } of files) {
      add(ENTRY.file(id, 'metadata.json'), () => text(meta));
      add(ENTRY.file(id, 'original'), async () => Readable.from([(await this.files.read(businessId, id, 'original')).data]), false);
      add(ENTRY.file(id, 'thumbnail'), async () => Readable.from([(await this.files.read(businessId, id, 'thumbnail')).data]), false);
    }
    // Last, so every hash and count above is final when it is written.
    add(ENTRY.manifest, () => {
      const manifest: BackupManifest = { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), shop: { name: shop.name, slug: shop.slug }, counts, sha256: hashes, missingFiles };
      return text(manifest);
    });
    zip.end();

    res.set({
      'Content-Type': BACKUP_MIME_TYPE,
      'Content-Disposition': `attachment; filename="${backupFileName(shop.slug)}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    zip.outputStream.on('error', (error: Error) => {
      this.logger.error(`Backup export of ${businessId} failed: ${error.message}`);
      res.destroy(error);
    });
    zip.outputStream.pipe(res);
  }

  /** One table as JSON lines, read in pages; counts rows and notes the people they mention. */
  private async *rows(table: BackupTable, businessId: string, counts: BackupManifest['counts'], userIds: Set<string>) {
    const spec = TABLE_SPECS.find((s) => s.table === table)!;
    const userFields = spec.refs.filter((r) => r.table === 'user').map((r) => r.field);
    const select = Object.fromEntries(spec.columns.map((c) => [c, true]));
    let count = 0;
    let cursor: string | undefined;
    for (;;) {
      const page: Row[] = spec.hasId
        ? await this.delegate(spec.model).findMany({ where: spec.where(businessId), select, orderBy: { id: 'asc' }, take: PAGE, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) })
        : await this.delegate(spec.model).findMany({ where: spec.where(businessId), select });
      for (const row of page) {
        for (const field of userFields) if (typeof row[field] === 'string') userIds.add(row[field] as string);
        count++;
        yield `${JSON.stringify(row)}\n`;
      }
      if (!spec.hasId || page.length < PAGE) break;
      cursor = page[page.length - 1].id as string;
    }
    counts[table] = count;
  }
}
