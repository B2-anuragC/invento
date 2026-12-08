import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { ProductsService } from '../products/products.service.js';
import { PurchasesService } from '../purchases/purchases.service.js';
import { SalesService } from '../sales/sales.service.js';
import { SuppliersService } from '../suppliers/suppliers.service.js';
import { ImportsController } from './imports.controller.js';
import { ImportsService } from './imports.service.js';

@Module({
  imports: [AuthModule, InventoryModule, CustomersModule],
  controllers: [ImportsController],
  providers: [ImportsService, ProductsService, SalesService, PurchasesService, SuppliersService],
})
export class ImportsModule {}
