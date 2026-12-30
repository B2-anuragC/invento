import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PIECE_COUNT_MAX } from '@invento/shared';
import { IsDecimal, IsIn, IsInt, Max, Min, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export const adjustmentTypes = ['ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'DAMAGE', 'EXPIRED', 'RETURN_IN', 'RETURN_OUT'] as const;

const quantityOptions = { decimal_digits: '0,3', force_decimal: false };

export class OpeningStockDto {
  @ApiProperty() @IsString() productId!: string;
  @ApiProperty({ example: '100.000' }) @IsDecimal(quantityOptions) @Matches(/^\d+(?:\.\d{1,3})?$/) quantity!: string;
  @ApiPropertyOptional({ description: 'Aluminium sections: pieces (lengths) in the opening stock.' }) @IsOptional() @IsInt() @Min(0) @Max(PIECE_COUNT_MAX) pieceCount?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class InventoryAdjustmentDto {
  @ApiProperty() @IsString() productId!: string;
  @ApiProperty({ enum: adjustmentTypes }) @IsIn(adjustmentTypes) type!: (typeof adjustmentTypes)[number];
  @ApiProperty({ example: '5.000' }) @IsDecimal(quantityOptions) @Matches(/^\d+(?:\.\d{1,3})?$/) quantity!: string;
  @ApiPropertyOptional({ enum: ['PIECE'], description: 'For a product kept in groups of pieces: quantity and expectedQuantity are whole pieces.' })
  @IsOptional() @IsIn(['PIECE']) unit?: 'PIECE';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) note?: string;
  @ApiPropertyOptional({ example: '12.000', description: 'Stock the adjustment was worked out from (for a stock count). Refused with 409 when the stock has changed since.' })
  @IsOptional() @IsDecimal(quantityOptions) @Matches(/^\d+(?:\.\d{1,3})?$/) expectedQuantity?: string;
  @ApiPropertyOptional({ description: 'Aluminium sections: pieces (lengths) added, or taken out when negative. The quantity may then be 0.' })
  @IsOptional() @IsInt() @Min(-PIECE_COUNT_MAX) @Max(PIECE_COUNT_MAX) pieceDelta?: number;
  @ApiPropertyOptional({ description: 'Pieces the count was worked out from. Refused with 409 when they have changed since.' })
  @IsOptional() @IsInt() @Min(0) @Max(PIECE_COUNT_MAX) expectedPieceCount?: number;
  @ApiPropertyOptional({ description: 'Sent again with a retry of the same adjustment: the adjustment is applied once.' })
  @IsOptional() @IsString() @MaxLength(100) requestId?: string;
}
