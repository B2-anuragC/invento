import { BadRequestException, Body, Controller, HttpCode, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString, Matches } from 'class-validator';
import type { Request } from 'express';
import { BusinessAccessInterceptor, BusinessPermissionGuard } from '../access/business-permission.guard.js';
import { AccessTokenGuard } from '../auth/auth.guard.js';
import { SaleScansService } from './sale-scans.service.js';

export class ScanSaleBillDto {
  @ApiProperty({ description: 'The bill photo, uploaded first as a sale file.', example: '/files/<sha256>/original' })
  @IsString()
  @Matches(/^\/files\/[a-f0-9]{64}\/original$/, { message: 'Upload the bill photo before scanning it.' })
  image!: string;

  @ApiProperty({ required: false, description: 'The part of the photo to read (the chosen bill), as fractions 0–1 of its width and height.', example: { x: 0.05, y: 0.3, width: 0.9, height: 0.4 } })
  @IsOptional()
  @IsObject()
  region?: Record<string, unknown>;
}

export class FindSaleBillsDto {
  @ApiProperty({ description: 'The page photo, uploaded first as a sale file.', example: '/files/<sha256>/original' })
  @IsString()
  @Matches(/^\/files\/[a-f0-9]{64}\/original$/, { message: 'Upload the bill photo before scanning it.' })
  image!: string;
}

/** Reads a handwritten sale bill with AI and proposes lines. It records nothing; the person confirms the sale. */
@ApiTags('Sale scans')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Business-Id', description: 'Business to access for this request.', required: true })
@UseInterceptors(BusinessAccessInterceptor)
@UseGuards(AccessTokenGuard, BusinessPermissionGuard)
@Controller('sale-scans')
export class SaleScansController {
  constructor(private readonly scans: SaleScansService) {}

  @Post()
  @HttpCode(200)
  scan(@Req() req: Request, @Body() dto: ScanSaleBillDto) {
    return this.scans.scan(req.user.id, this.businessId(req), dto.image, Date.now(), dto.region);
  }

  /** The separate bills on a photographed page, for the person to choose one before it is read. */
  @Post('bills')
  @HttpCode(200)
  bills(@Req() req: Request, @Body() dto: FindSaleBillsDto) {
    return this.scans.bills(req.user.id, this.businessId(req), dto.image);
  }

  private businessId(req: Request) {
    const value = req.headers['x-business-id'];
    if (typeof value !== 'string' || !value.trim()) throw new BadRequestException('X-Business-Id header is required.');
    return value.trim();
  }
}
