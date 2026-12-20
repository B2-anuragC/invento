import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsString, MaxLength, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import type { Request } from 'express';
import { LEARNED_ALIASES_MAX } from '@invento/shared';
import { BusinessAccessInterceptor, BusinessPermissionGuard } from '../access/business-permission.guard.js';
import { AccessTokenGuard } from '../auth/auth.guard.js';
import { ProductAliasesService } from './product-aliases.service.js';

export class LearnedAliasDto {
  @ApiProperty({ description: 'The name as written on the bill.', example: 'Alu Sada' }) @IsString() @MinLength(1) @MaxLength(200) written!: string;
  @ApiProperty() @IsString() @MaxLength(100) productId!: string;
  @ApiPropertyOptional({ nullable: true, description: 'The selling option the name stands for, e.g. a box.' }) @ValidateIf((_object, value) => value !== undefined && value !== null) @IsString() @MaxLength(100) sellingOptionId?: string | null;
}

export class LearnAliasesDto {
  @ApiProperty({ type: [LearnedAliasDto] }) @IsArray() @ArrayMaxSize(LEARNED_ALIASES_MAX) @ValidateNested({ each: true }) @Type(() => LearnedAliasDto) aliases!: LearnedAliasDto[];
}

/** Other names a shop writes for its products, learned from corrected bill scans. */
@ApiTags('Product aliases')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Business-Id', description: 'Business to access for this request.', required: true })
@UseInterceptors(BusinessAccessInterceptor)
@UseGuards(AccessTokenGuard, BusinessPermissionGuard)
@Controller('product-aliases')
export class ProductAliasesController {
  constructor(private readonly aliases: ProductAliasesService) {}

  @Get()
  list(@Req() req: Request) {
    return this.aliases.list(req.user.id, this.businessId(req));
  }

  /** Names confirmed on a recorded bill. Sent after the bill is saved; skips names it can't use. */
  @Post('learn')
  @HttpCode(200)
  learn(@Req() req: Request, @Body() dto: LearnAliasesDto) {
    return this.aliases.learn(req.user.id, this.businessId(req), dto.aliases);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: Request, @Param('id') id: string) {
    await this.aliases.remove(req.user.id, this.businessId(req), id);
  }

  private businessId(req: Request): string {
    const businessId = req.headers['x-business-id'];
    if (typeof businessId !== 'string' || !businessId.trim()) throw new BadRequestException('X-Business-Id header is required.');
    return businessId.trim();
  }
}
