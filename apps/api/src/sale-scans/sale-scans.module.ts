import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProductAliasesModule } from '../product-aliases/product-aliases.module.js';
import { BillReader } from './bill-reader.js';
import { GeminiBillReader } from './gemini-bill-reader.js';
import { SaleScansController } from './sale-scans.controller.js';
import { SaleScansService } from './sale-scans.service.js';

@Module({
  imports: [AuthModule, ProductAliasesModule],
  controllers: [SaleScansController],
  providers: [SaleScansService, BillReader, GeminiBillReader],
})
export class SaleScansModule {}
