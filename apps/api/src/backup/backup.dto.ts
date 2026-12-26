import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

export class RestoreBackupDto {
  @ApiProperty({ enum: ['new', 'existing'], description: 'Restore as a new shop, or into an empty shop you own.' })
  @IsIn(['new', 'existing'])
  target!: 'new' | 'existing';

  @ApiPropertyOptional({ description: 'Name of the new shop (target "new").' })
  @ValidateIf((o: RestoreBackupDto) => o.target === 'new')
  @IsString() @MinLength(2) @Matches(/\S/) @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ description: 'Shop ID of the new shop (target "new").' })
  @ValidateIf((o: RestoreBackupDto) => o.target === 'new')
  @IsString() @MinLength(2) @Matches(/\S/) @MaxLength(80)
  slug?: string;

  @ApiPropertyOptional({ description: 'The empty shop to restore into (target "existing").' })
  @ValidateIf((o: RestoreBackupDto) => o.target === 'existing')
  @IsString() @MinLength(1) @MaxLength(100)
  businessId?: string;
}
