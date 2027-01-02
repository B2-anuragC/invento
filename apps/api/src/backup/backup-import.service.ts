import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SHOP_ID_MIN, SHOP_ID_RULE_MESSAGE, shopIdFrom, type BackupPreview, type BackupRestoreRequest, type BackupRestoreResult, type BackupTable } from '@invento/shared';
import { recordActivity } from '../activity/activity-log.js';
import { BusinessesService } from '../businesses/businesses.service.js';
import { FilesService } from '../files/files.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { eachBackupFile, readBackup, remapRecords, type Row } from './backup-archive.js';
import { requireOwner } from './backup-export.service.js';
import { TABLE_SPECS } from './backup-tables.js';

const MB = 1024 * 1024;
/** How long an uploaded backup waits for its restore. */
export const UPLOAD_TTL_MS = 60 * 60 * 1000;
const CHUNK = 500;
/** Nullable JSON columns: Prisma needs DbNull, not null, to store SQL NULL in them. */
const NULLABLE_JSON: Partial<Record<BackupTable, string[]>> = { purchases: ['attachment'], purchaseItems: ['bundles'] };
const WALK_IN_FIELDS = ['name', 'contactName', 'phone', 'email', 'address', 'gstin', 'status', 'imageOriginal', 'imageThumbnail', 'createdAt'];

export const backupLimits = () => {
  const maxMb = Number(process.env.BACKUP_IMPORT_MAX_MB) > 0 ? Number(process.env.BACKUP_IMPORT_MAX_MB) : 500;
  // Records compress well; allow the unpacked backup to be several times the upload.
  return { uploadBytes: maxMb * MB, unpackedBytes: maxMb * MB * 4, tempRoot: resolve(process.env.BACKUP_TEMP_PATH || join(tmpdir(), 'invento-backups')) };
};

type Upload = { path: string; userId: string; expiresAt: number; busy: boolean };
type Delegate = { createMany(args: { data: Row[] }): Promise<unknown> };

@Injectable()
export class BackupImportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupImportService.name);
  private readonly uploads = new Map<string, Upload>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly businesses: BusinessesService,
  ) {}

  async onModuleInit() {
    const { tempRoot } = backupLimits();
    await mkdir(tempRoot, { recursive: true, mode: 0o700 });
    await this.sweep(true);
    this.timer = setInterval(() => void this.sweep(), 10 * 60 * 1000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Removes expired uploads; on startup also leftovers of a previous run (they are not in memory any more). */
  private async sweep(startup = false) {
    const now = Date.now();
    for (const [id, upload] of this.uploads) {
      if (upload.expiresAt < now && !upload.busy) {
        this.uploads.delete(id);
        await rm(upload.path, { force: true });
      }
    }
    if (!startup) return;
    const { tempRoot } = backupLimits();
    for (const name of await readdir(tempRoot).catch(() => [] as string[])) {
      const path = join(tempRoot, name);
      const info = await stat(path).catch(() => null);
      if (info && now - info.mtimeMs > UPLOAD_TTL_MS) await rm(path, { force: true, recursive: true });
    }
  }

  /** Checks an uploaded backup completely and keeps it for an hour; returns what it holds. */
  async preview(userId: string, file: { path: string } | undefined): Promise<BackupPreview> {
    if (!file?.path) throw new BadRequestException('Choose a backup file (.zip) to upload.');
    try {
      const account = await this.prisma.user.findUnique({ where: { id: userId }, select: { isActive: true } });
      if (!account?.isActive) throw new ForbiddenException('Account is inactive.');
      const backup = await readBackup(file.path, backupLimits().unpackedBytes);
      const importId = randomBytes(18).toString('base64url');
      const expiresAt = Date.now() + UPLOAD_TTL_MS;
      this.uploads.set(importId, { path: file.path, userId, expiresAt, busy: false });
      return { importId, expiresAt: new Date(expiresAt).toISOString(), version: backup.manifest.version, exportedAt: backup.manifest.exportedAt, shop: backup.business, counts: backup.manifest.counts, warnings: backup.warnings };
    } catch (error) {
      await rm(file.path, { force: true });
      throw error;
    }
  }

  /** Restores an uploaded backup as a new shop, or into an empty shop the person owns. All or nothing. */
  async restore(userId: string, importId: string, request: BackupRestoreRequest): Promise<BackupRestoreResult> {
    const upload = this.uploads.get(importId);
    if (!upload || upload.userId !== userId || upload.expiresAt < Date.now()) throw new NotFoundException('This upload has expired. Choose the backup file again.');
    if (upload.busy) throw new ConflictException('This backup is already being restored.');
    if (request.target === 'new') {
      if (!request.name?.trim() || shopIdFrom(request.slug ?? '').length < SHOP_ID_MIN) throw new BadRequestException(SHOP_ID_RULE_MESSAGE);
    } else {
      await requireOwner(this.prisma, userId, request.businessId);
      await this.assertEmpty(request.businessId);
    }
    upload.busy = true;
    const { unpackedBytes } = backupLimits();
    let businessId: string | null = null;
    const written: string[] = [];
    try {
      const backup = await readBackup(upload.path, unpackedBytes);
      const result = await this.prisma.$transaction(
        async (tx) => {
          const shop =
            request.target === 'new'
              ? await this.businesses.create(userId, { name: request.name, slug: request.slug, email: backup.business.email ?? undefined, phone: backup.business.phone ?? undefined, address: backup.business.address ?? undefined }, tx)
              : await tx.business.findUniqueOrThrow({ where: { id: request.businessId } });
          businessId = shop.id;
          if (request.target === 'existing') await this.assertEmpty(shop.id, tx);
          const settings = backup.business;
          await tx.business.update({
            where: { id: shop.id },
            data: { email: settings.email, phone: settings.phone, address: settings.address, gstin: settings.gstin, stateCode: settings.stateCode, invoicePrefix: settings.invoicePrefix, purchasePrefix: settings.purchasePrefix, membersCanViewPurchasePrice: settings.membersCanViewPurchasePrice },
          });

          await eachBackupFile(upload.path, unpackedBytes, async (meta, original, thumbnail) => {
            if (backup.files.has(meta.id) && (await this.files.restore(shop.id, meta, original, thumbnail))) written.push(meta.id);
          });

          const walkIn = await tx.customer.findFirst({ where: { businessId: shop.id, isWalkIn: true }, select: { id: true } });
          const remapped = remapRecords(backup.tables, { businessId: shop.id, userId, walkInId: walkIn?.id ?? null });
          if (remapped.walkIn && walkIn) {
            const data = Object.fromEntries(WALK_IN_FIELDS.filter((f) => remapped.walkIn![f] !== undefined).map((f) => [f, remapped.walkIn![f]]));
            await tx.customer.update({ where: { id: walkIn.id }, data });
          }
          for (const spec of TABLE_SPECS) {
            const rows = remapped.tables[spec.table];
            for (const column of NULLABLE_JSON[spec.table] ?? []) for (const row of rows) if (row[column] === null) row[column] = Prisma.DbNull;
            const delegate = (tx as unknown as Record<string, Delegate>)[spec.model];
            for (let i = 0; i < rows.length; i += CHUNK) await delegate.createMany({ data: rows.slice(i, i + CHUNK) });
          }
          const products = backup.manifest.counts.products ?? 0;
          const bills = (backup.manifest.counts.sales ?? 0) + (backup.manifest.counts.purchases ?? 0);
          await recordActivity(tx, { businessId: shop.id, actorId: userId, action: 'SHOP_RESTORED', entityType: 'settings', entityId: shop.id, summary: `Restored from a backup of ${backup.business.name} made ${backup.manifest.exportedAt.slice(0, 10)}: ${products} products, ${bills} bills` });
          return { businessId: shop.id, name: shop.name, slug: shop.slug };
        },
        { timeout: 15 * 60 * 1000, maxWait: 10_000 },
      );
      this.uploads.delete(importId);
      await rm(upload.path, { force: true });
      return result;
    } catch (error) {
      if (businessId && written.length) await this.files.removeRestored(businessId, written).catch(() => this.logger.warn(`Could not remove files of a failed restore in ${businessId}.`));
      upload.busy = false;
      if (error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientValidationError) {
        this.logger.warn(`Backup restore failed: ${error.message.slice(0, 500)}`);
        throw new BadRequestException('Some records in this backup could not be restored, so nothing was changed. The file may come from an incompatible version.');
      }
      throw error;
    }
  }

  /** Whether the owner's shop can take a backup now, so the restore screen offers it only when it will work. */
  async targetStatus(userId: string, businessId: string): Promise<{ empty: boolean }> {
    await requireOwner(this.prisma, userId, businessId);
    return { empty: !(await this.hasData(businessId)) };
  }

  /** A shop can take a backup only while it has no records of its own (its built-in walk-in customer aside). */
  private async assertEmpty(businessId: string, client: Prisma.TransactionClient | PrismaService = this.prisma) {
    if (await this.hasData(businessId, client)) throw new ConflictException('This shop already has data. Restore the backup as a new shop instead.');
  }

  private async hasData(businessId: string, client: Prisma.TransactionClient | PrismaService = this.prisma) {
    const where = { businessId };
    const counts = await Promise.all([
      client.product.count({ where }),
      client.aluminiumFinish.count({ where }),
      client.supplier.count({ where }),
      client.sale.count({ where }),
      client.purchase.count({ where }),
      client.inventoryTransaction.count({ where }),
      client.customer.count({ where: { businessId, isWalkIn: null } }),
    ]);
    return counts.some((n) => n > 0);
  }
}
