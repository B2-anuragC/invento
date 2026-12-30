import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import { FINISH_NAME_MAX } from '@invento/shared';
import { BusinessAccessInterceptor, BusinessPermissionGuard } from '../access/business-permission.guard.js';
import { AccessTokenGuard } from '../auth/auth.guard.js';
import { AluminiumService } from './aluminium.service.js';

const RATE = /^\d{1,10}(?:\.\d{1,2})?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const optional = ValidateIf((_object, value) => value !== undefined);

export class CreateFinishDto {
  @ApiPropertyOptional({ description: 'An id made on the phone; a repeat with the same id adds the finish once.' }) @optional @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) id?: string;
  @ApiProperty({ example: 'Silver' }) @IsString() @Matches(/\S/) @MaxLength(FINISH_NAME_MAX) name!: string;
  @ApiProperty({ example: '280.00', description: 'Selling rate per kg, before GST.' }) @IsString() @Matches(RATE) sellingRate!: string;
  @ApiPropertyOptional() @optional @IsInt() @Min(0) @Max(1000) sortOrder?: number;
}
export class UpdateFinishDto {
  @ApiPropertyOptional() @optional @IsString() @Matches(/\S/) @MaxLength(FINISH_NAME_MAX) name?: string;
  @ApiPropertyOptional({ description: 'Also changes the price of every section that follows this rate.' }) @optional @IsString() @Matches(RATE) sellingRate?: string;
  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'] }) @optional @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
}
export class AccountQueryDto {
  @ApiProperty({ example: '2026-12-01' }) @IsString() @Matches(DAY) from!: string;
  @ApiProperty({ example: '2026-12-31' }) @IsString() @Matches(DAY) to!: string;
}

/** Aluminium finishes with their rates per kg, and the kg account of each. */
@ApiTags('Aluminium')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Business-Id', description: 'Business to access for this request.', required: true })
@UseInterceptors(BusinessAccessInterceptor)
@UseGuards(AccessTokenGuard, BusinessPermissionGuard)
@Controller('aluminium')
export class AluminiumController {
  constructor(private readonly aluminium: AluminiumService) {}

  @Get('finishes')
  finishes(@Req() req: Request) {
    return this.aluminium.finishes(req.user.id, this.businessId(req));
  }

  @Post('finishes')
  createFinish(@Req() req: Request, @Body() dto: CreateFinishDto) {
    return this.aluminium.createFinish(req.user.id, this.businessId(req), dto);
  }

  @Patch('finishes/:id')
  @ApiOperation({ summary: 'Rename a finish, change its rate (sections that follow it change too) or deactivate it.' })
  updateFinish(@Req() req: Request, @Param('id') id: string, @Body() dto: UpdateFinishDto) {
    return this.aluminium.updateFinish(req.user.id, this.businessId(req), id, dto);
  }

  @Get('account')
  @ApiOperation({ summary: 'Kg, pieces and value of every finish and section for a range of India days (inclusive).' })
  account(@Req() req: Request, @Query() query: AccountQueryDto) {
    return this.aluminium.account(req.user.id, this.businessId(req), query);
  }

  private businessId(req: Request): string {
    const businessId = req.headers['x-business-id'];
    if (typeof businessId !== 'string' || !businessId.trim()) throw new BadRequestException('X-Business-Id header is required.');
    return businessId.trim();
  }
}
