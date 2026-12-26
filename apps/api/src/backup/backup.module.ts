import { randomBytes } from 'node:crypto';
import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { AuthModule } from '../auth/auth.module.js';
import { BusinessesService } from '../businesses/businesses.service.js';
import { BackupController } from './backup.controller.js';
import { BackupExportService } from './backup-export.service.js';
import { backupLimits, BackupImportService } from './backup-import.service.js';

@Module({
  imports: [
    AuthModule,
    // A factory, so the limits are read after the environment files are loaded.
    MulterModule.registerAsync({
      useFactory: () => {
        const { tempRoot, uploadBytes } = backupLimits();
        return {
          storage: diskStorage({ destination: tempRoot, filename: (_req, _file, done) => done(null, `upload-${randomBytes(12).toString('hex')}.zip`) }),
          limits: { fileSize: uploadBytes, files: 1, fields: 0 },
        };
      },
    }),
  ],
  controllers: [BackupController],
  providers: [BackupExportService, BackupImportService, BusinessesService],
})
export class BackupModule {}
