import { ACTIVITY_TYPES } from '@invento/shared';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class ActivityQueryDto {
  @ApiPropertyOptional({ enum: ACTIVITY_TYPES.map((t) => t.key) }) @IsOptional() @IsIn(ACTIVITY_TYPES.map((t) => t.key)) type?: string;
  @ApiPropertyOptional({ description: 'Only lines by this user.' }) @IsOptional() @IsString() @MaxLength(64) actorId?: string;
  @ApiPropertyOptional({ description: 'nextCursor from the previous page.' }) @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{1,64}$/) cursor?: string;
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}
