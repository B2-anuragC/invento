import { IMPORT_MAX_BILL_LINES, IMPORT_MAX_BILLS, IMPORT_MAX_PRODUCTS, FINISH_NAME_MAX, PIECE_COUNT_MAX, SECTION_NAME_MAX, SECTIONS_MAX } from '@invento/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BUNDLES_MAX } from '@invento/shared';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { IsGstin } from '../../common/validators/is-gstin.js';
import { IsHsnCode } from '../../common/validators/is-hsn-code.js';
import { IsPhone } from '../../common/validators/is-phone.js';
import { productUnits } from '../../products/dto/product.dto.js';

const PRICE = /^\d{1,10}(?:\.\d{1,2})?$/;
const QUANTITY = /^\d{1,9}(?:\.\d{1,3})?$/;
const AMOUNT = /^\d{1,12}(?:\.\d{1,2})?$/;
const FEET = /^\d{1,6}(?:\.\d{1,2})?$/;
const LENGTH = /^\d{1,3}(?:\.\d{1,2})?$/;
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
}

export class ImportProductsDto {
  @ApiProperty({ description: 'Check only: nothing is saved.' }) @rawBoolean @IsBoolean() dryRun!: boolean;
  @ApiProperty({ type: [ProductImportRecordDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(IMPORT_MAX_PRODUCTS) @ValidateNested({ each: true }) @Type(() => ProductImportRecordDto) records!: ProductImportRecordDto[];
}

export class SectionImportRecordDto {
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) row!: number;
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(SECTION_NAME_MAX) section!: string;
  @ApiProperty({ description: 'The finish, by name.' }) @IsString() @Matches(/\S/) @MaxLength(FINISH_NAME_MAX) finish!: string;
  @ApiPropertyOptional({ example: '16' }) @optional @Matches(LENGTH) lengthFeet?: string;
  @ApiPropertyOptional() @optional @IsInt() @Min(0) @Max(PIECE_COUNT_MAX) openingPieces?: number;
  @ApiPropertyOptional() @optional @Matches(FEET) openingFeet?: string;
}

export class ImportSectionsDto {
  @ApiProperty({ description: 'Check only: nothing is saved.' }) @rawBoolean @IsBoolean() dryRun!: boolean;
  @ApiProperty({ type: [SectionImportRecordDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(IMPORT_MAX_PRODUCTS) @ValidateNested({ each: true }) @Type(() => SectionImportRecordDto) records!: SectionImportRecordDto[];
}

export class BillImportSectionDto {
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) row!: number;
  @ApiProperty({ description: 'The section, by name.' }) @IsString() @Matches(/\S/) @MaxLength(SECTION_NAME_MAX) section!: string;
  @ApiPropertyOptional() @optional @IsInt() @Min(0) @Max(PIECE_COUNT_MAX) pieces?: number;
  @ApiPropertyOptional() @optional @Matches(FEET) feet?: string;
  @ApiPropertyOptional() @optional @Matches(LENGTH) lengthFeet?: string;
}

export class BillImportBundleDto {
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) row!: number;
  @ApiProperty({ description: 'Its number or name in the file.' }) @IsString() @Matches(/\S/) @MaxLength(40) name!: string;
  @ApiProperty() @Matches(QUANTITY) kg!: string;
  @ApiProperty({ type: () => [BillImportSectionDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(SECTIONS_MAX) @ValidateNested({ each: true }) @Type(() => BillImportSectionDto) sections!: BillImportSectionDto[];
}

export class BillImportLineDto {
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) row!: number;
  @ApiPropertyOptional({ description: 'The product. Left out on an aluminium line, which has a finish instead.' }) @ValidateIf((line: BillImportLineDto) => line.finish === undefined) @IsString() @MinLength(1) @MaxLength(64) sku?: string;
  @ApiPropertyOptional({ description: 'An aluminium line: the finish, by name. Its quantity is the total kg.' }) @optional @IsString() @Matches(/\S/) @MaxLength(FINISH_NAME_MAX) finish?: string;
  @ApiProperty() @Matches(QUANTITY) quantity!: string;
  @ApiPropertyOptional({ description: "Before GST; blank uses the product's price." }) @optional @Matches(PRICE) price?: string;
  @ApiPropertyOptional({ type: () => [BillImportSectionDto], description: 'The sections of an aluminium line.' })
  @ValidateIf((line: BillImportLineDto) => line.sections !== undefined || (line.finish !== undefined && line.bundles === undefined)) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(SECTIONS_MAX) @ValidateNested({ each: true }) @Type(() => BillImportSectionDto) sections?: BillImportSectionDto[];
  @ApiPropertyOptional({ type: () => [BillImportBundleDto], description: 'Instead of sections, on an aluminium purchase that came in bundles.' })
  @optional @IsArray() @ArrayMinSize(1) @ArrayMaxSize(BUNDLES_MAX) @ValidateNested({ each: true }) @Type(() => BillImportBundleDto) bundles?: BillImportBundleDto[];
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
