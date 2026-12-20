import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProductAliasesController } from './product-aliases.controller.js';
import { ProductAliasesService } from './product-aliases.service.js';

@Module({
  imports: [AuthModule],
  controllers: [ProductAliasesController],
  providers: [ProductAliasesService],
  exports: [ProductAliasesService],
})
export class ProductAliasesModule {}
