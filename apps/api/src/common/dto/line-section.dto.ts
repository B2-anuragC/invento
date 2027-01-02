import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PIECE_COUNT_MAX, SECTIONS_MAX } from '@invento/shared';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsString, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';

const optional = ValidateIf((_o, v) => v !== undefined);

/** An aluminium section named under a finish's line: pieces and/or cut feet, no weight or amount. */
export class LineSectionDto {
  @ApiProperty({ description: 'The section product.' }) @IsString() @MaxLength(64) productId!: string;
  @ApiPropertyOptional({ description: 'Whole pieces.' }) @optional @IsInt() @Min(0) @Max(PIECE_COUNT_MAX) pieces?: number;
  @ApiPropertyOptional({ example: '5.5', description: 'Cut feet beside the whole pieces.' }) @optional @Matches(/^\d{1,6}(?:\.\d{1,2})?$/) feet?: string;
  @ApiPropertyOptional({ example: '16', description: "Full length of one piece in feet; defaults to the section's own." }) @optional @Matches(/^\d{1,3}(?:\.\d{1,2})?$/) lengthFeet?: string;
}

/** A bundle on a purchase line of an aluminium finish: its weight and what is inside. */
export class LineBundleDto {
  @ApiProperty({ example: '27.5', description: 'What the bundle weighs, in kg.' }) @Matches(/^\d{1,9}(?:\.\d{1,3})?$/) kg!: string;
  @ApiProperty({ type: [LineSectionDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(SECTIONS_MAX) @ValidateNested({ each: true }) @Type(() => LineSectionDto) sections!: LineSectionDto[];
}
/** `sections` on a bill or return line. */
export class WithSectionsDto {
  @ApiPropertyOptional({ type: [LineSectionDto], description: "Only on a line of an aluminium finish: the sections it is made of." })
  @optional @IsArray() @ArrayMaxSize(SECTIONS_MAX) @ValidateNested({ each: true }) @Type(() => LineSectionDto) sections?: LineSectionDto[];
}
