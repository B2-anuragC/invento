import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { BackupRestoreRequest } from '@invento/shared';
import { AccessTokenGuard } from '../auth/auth.guard.js';
import { BackupExportService } from './backup-export.service.js';
import { BackupImportService } from './backup-import.service.js';
import { RestoreBackupDto } from './backup.dto.js';

/** A whole shop as one .zip: download it, then restore it as a new shop anywhere. Owners only. */
@ApiTags('Backup')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('backup')
export class BackupController {
  constructor(
    private readonly exporter: BackupExportService,
    private readonly importer: BackupImportService,
  ) {}

  @Get('export')
  @ApiHeader({ name: 'X-Business-Id', description: 'The shop to back up.', required: true })
  async export(@Req() req: Request, @Res() res: Response) {
    const businessId = req.header('X-Business-Id')?.trim();
    if (!businessId) throw new BadRequestException('X-Business-Id header is required.');
    await this.exporter.export(req.user.id, businessId, res);
  }

  /** Whether the shop is empty, so a backup can be restored into it. */
  @Get('target')
  @ApiHeader({ name: 'X-Business-Id', description: 'The shop to restore into.', required: true })
  target(@Req() req: Request) {
    const businessId = req.header('X-Business-Id')?.trim();
    if (!businessId) throw new BadRequestException('X-Business-Id header is required.');
    return this.importer.targetStatus(req.user.id, businessId);
  }

  /** Uploads a backup file; it is checked completely and kept for an hour for the restore. */
  @Post('imports')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  preview(@Req() req: Request, @UploadedFile() file: Express.Multer.File | undefined) {
    return this.importer.preview(req.user.id, file);
  }

  @Post('imports/:importId/restore')
  @HttpCode(200)
  restore(@Req() req: Request, @Param('importId') importId: string, @Body() dto: RestoreBackupDto) {
    const request: BackupRestoreRequest = dto.target === 'new' ? { target: 'new', name: dto.name!, slug: dto.slug! } : { target: 'existing', businessId: dto.businessId! };
    return this.importer.restore(req.user.id, importId, request);
  }
}
