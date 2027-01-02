import { IMPORT_MAX_BILL_LINES, IMPORT_MAX_BILLS, IMPORT_MAX_PRODUCTS, PIECE_COUNT_MAX, SECTION_NAME_MAX } from '@invento/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { IsGstin } from '../../common/validators/is-gstin.js';
import { IsHsnCode } from '../../common/validators/is-hsn-code.js';
import { IsPhone } from '../../common/validators/is-phone.js';
import { productUnits } from '../../products/dto/product.dto.js';

const PRICE = /^\d{1,10}(?:\.\d{1,2})?$/;
const QUANTITY = /^\d{1,9}(?:\.\d{1,3})?$/;
const AMOUNT = /^\d{1,12}(?:\.\d{1,2})?$/;
const optional = ValidateIf((_o, v) => v !== undefined);
// The raw value: implicit conversion would turn the string "false" into true.
const rawBoolean = Transform(({ obj, key }) => obj[key]);

export class ProductImportRecordDto {
  @ApiProperty({ description: 'Sheet row, for reporting.' }) @IsInt() @Min(1) @Max(1000000) row!: number;
  @ApiProperty() @IsString() @MinLength(1) @Matches(/\S/) @MaxLength(160) name!: string;
  @ApiProperty() @IsString() @MaxLength(64) @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]*$/) sku!: string;
  @ApiProperty({ enum: productUnits }) @IsIn(productUnits) unit!: (typeof productUnits)[number];
  @ApiProperty() @Matches(PRICE) purchasePrice!: string;
  @ApiProperty() @Matches(PRICE) sellingPrice!: string;
  @ApiProperty() @Matches(QUANTITY) minimumStock!: string;
  @ApiPropertyOptional() @optional @IsString() @MaxLength(100) barcode?: string;
  @ApiPropertyOptional() @optional @IsString() @MaxLength(100) category?: string;
  @ApiPropertyOptional() @optional @IsString() @MaxLength(100) subcategory?: string;
  @ApiPropertyOptional() @optional @Matches(/^(?:\d{1,2}(?:\.\d{1,2})?|100(?:\.0{1,2})?)$/) gstRate?: string;
  @ApiPropertyOptional() @optional @IsString() @IsHsnCode() hsnCode?: string;
  @ApiPropertyOptional() @optional @IsInt() @Min(1) @Max(100000) piecesPerUnit?: number;
  @ApiPropertyOptional({ description: 'Recorded as opening stock with the product.' }) @optional @Matches(QUANTITY) openingStock?: string;
  @ApiPropertyOptional({ description: 'Aluminium sections: the finish, by name.' }) @optional @IsString() @MaxLength(100) finish?: string;
  @ApiPropertyOptional() @optional @IsString() @Matches(/\S/) @MaxLength(SECTION_NAME_MAX) section?: string;
  @ApiPropertyOptional() @optional @IsInt() @Min(0) @Max(PIECE_COUNT_MAX) openingPieces?: number;
}

export class ImportProductsDto {
  @ApiProperty({ description: 'Check only: nothing is saved.' }) @rawBoolean @IsBoolean() dryRun!: boolean;
  @ApiProperty({ type: [ProductImportRecordDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(IMPORT_MAX_PRODUCTS) @ValidateNested({ each: true }) @Type(() => ProductImportRecordDto) records!: ProductImportRecordDto[];
}

export class BillImportLineDto {
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) row!: number;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) sku!: string;
  @ApiProperty() @Matches(QUANTITY) quantity!: string;
  @ApiPropertyOptional({ description: "Before GST; blank uses the product's price." }) @optional @Matches(PRICE) price?: string;
  @ApiPropertyOptional({ description: 'Aluminium sections: pieces (lengths).' }) @optional @IsInt() @Min(0) @Max(PIECE_COUNT_MAX) pieces?: number;
}

export class BillImportRecordDto {
  @ApiProperty({ type: [Number] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(IMPORT_MAX_BILL_LINES * 2) @IsInt({ each: true }) rows!: number[];
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) billRef!: string;
  @ApiProperty({ example: '2026-01-15' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
  @ApiPropertyOptional() @optional @IsString() @Matches(/\S/) @MaxLength(160) party?: string;
  @ApiPropertyOptional() @optional @IsString() @IsPhone() @MaxLength(30) partyPhone?: string;
  @ApiPropertyOptional({ description: 'Saved only when the import adds this customer or supplier.' }) @optional @IsString() @MaxLength(300) partyAddress?: string;
  @ApiPropertyOptional() @optional @IsString() @IsGstin() partyGstin?: string;
  @ApiPropertyOptional() @optional @IsEmail() @MaxLength(160) partyEmail?: string;
  @ApiPropertyOptional({ example: '2026-02-15', description: 'On or after the date.' }) @optional @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate?: string;
  @ApiPropertyOptional() @optional @IsIn(['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'OTHER']) paymentMethod?: 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'OTHER';
  @ApiPropertyOptional({ description: 'Blank: paid in full.' }) @optional @Matches(AMOUNT) amountPaid?: string;
  @ApiPropertyOptional() @optional @Matches(AMOUNT) discountAmount?: string;
  @ApiPropertyOptional() @optional @Matches(/^\d{1,3}(?:\.\d{1,2})?$/) discountPercent?: string;
  @ApiPropertyOptional() @optional @rawBoolean @IsBoolean() chargeGst?: boolean;
  @ApiPropertyOptional() @optional @IsString() @MaxLength(500) note?: string;
  @ApiProperty({ type: [BillImportLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(IMPORT_MAX_BILL_LINES) @ValidateNested({ each: true }) @Type(() => BillImportLineDto) lines!: BillImportLineDto[];
}

export class ImportBillsDto {
  @ApiProperty({ description: 'Check only: nothing is saved.' }) @rawBoolean @IsBoolean() dryRun!: boolean;
  @ApiProperty({ type: [BillImportRecordDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(IMPORT_MAX_BILLS) @ValidateNested({ each: true }) @Type(() => BillImportRecordDto) records!: BillImportRecordDto[];
}
