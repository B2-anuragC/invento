import { BadRequestException, Body, Controller, HttpCode, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { BusinessAccessInterceptor, BusinessPermissionGuard } from '../access/business-permission.guard.js';
import { AccessTokenGuard } from '../auth/auth.guard.js';
import { ImportBillsDto, ImportProductsDto, ImportSectionsDto } from './dto/import.dto.js';
import { ImportsService } from './imports.service.js';

/** Bulk import from a spreadsheet. A dry run checks the records; a real run saves each one on its own. */
@ApiTags('Imports')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Business-Id', description: 'Business to access for this request.', required: true })
@UseInterceptors(BusinessAccessInterceptor)
@UseGuards(AccessTokenGuard, BusinessPermissionGuard)
@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Post('products')
  @HttpCode(200)
  importProducts(@Req() req: Request, @Body() dto: ImportProductsDto) {
    return this.imports.importProducts(req.user.id, this.businessId(req), dto.dryRun, dto.records);
  }

  @Post('aluminium-sections')
  @HttpCode(200)
  importSections(@Req() req: Request, @Body() dto: ImportSectionsDto) {
    return this.imports.importSections(req.user.id, this.businessId(req), dto.dryRun, dto.records);
  }

  @Post('sales')
  @HttpCode(200)
  importSales(@Req() req: Request, @Body() dto: ImportBillsDto) {
    return this.imports.importBills('sale', req.user.id, this.businessId(req), dto.dryRun, dto.records);
  }

  @Post('purchases')
  @HttpCode(200)
  importPurchases(@Req() req: Request, @Body() dto: ImportBillsDto) {
    return this.imports.importBills('purchase', req.user.id, this.businessId(req), dto.dryRun, dto.records);
  }

  private businessId(req: Request) {
    const value = req.headers['x-business-id'];
    if (typeof value !== 'string' || !value.trim()) throw new BadRequestException('X-Business-Id header is required.');
    return value.trim();
  }
}
