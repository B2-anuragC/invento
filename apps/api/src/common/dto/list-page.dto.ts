import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';

/** Optional paging for bill lists. Without `take` the whole list is returned, as older clients expect. */
export class ListPageDto {
  @ApiPropertyOptional({ description: 'Bills per page (1 to 200). Leave out to get every bill.', minimum: 1, maximum: 200 })
  @ValidateIf((_object, value) => value !== undefined) @Type(() => Number) @IsInt() @Min(1) @Max(200) take?: number;
  @ApiPropertyOptional({ description: 'Return the bills that come after this bill id (the last id of the previous page).' })
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(64) before?: string;
}
