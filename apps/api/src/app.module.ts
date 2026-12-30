import { FilesModule } from './files/files.module.js';
import { BullModule } from '@nestjs/bullmq';
import { nestQueueConnection } from './config/postgres-queue.js';
import { ConfigService } from '@nestjs/config';
import { PlatformAdminModule } from './platform-admin/platform-admin.module.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { appConfig, envValidationSchema } from './config/app.config.js';
import { HealthModule } from './health/health.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BusinessesModule } from './businesses/businesses.module.js';
import { ProductsModule } from './products/products.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { SuppliersModule } from './suppliers/suppliers.module.js';
import { PurchasesModule } from './purchases/purchases.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { SalesModule } from './sales/sales.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ActivityModule } from './activity/activity.module.js';
import { SyncModule } from './sync/sync.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { SaleScansModule } from './sale-scans/sale-scans.module.js';
import { ProductAliasesModule } from './product-aliases/product-aliases.module.js';
import { AluminiumModule } from './aluminium/aluminium.module.js';
import { BackupModule } from './backup/backup.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '.env.local'],
      validationSchema: envValidationSchema,
      load: [appConfig],
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        return { connection: nestQueueConnection(config.getOrThrow<string>('DATABASE_URL')) };
      },
    }),
    PrismaModule,
    FilesModule,
    PlatformAdminModule,
    HealthModule,
    AuthModule,
    BusinessesModule,
    ProductsModule,
    ActivityModule,
    InventoryModule,
    SuppliersModule,
    PurchasesModule,
    CustomersModule,
    SalesModule,
    DashboardModule,
    SyncModule,
    ImportsModule,
    SaleScansModule,
    ProductAliasesModule,
    AluminiumModule,
    BackupModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
