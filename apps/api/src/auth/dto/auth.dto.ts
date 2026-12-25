import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, IsStrongPassword, Matches, MaxLength, MinLength } from 'class-validator';
import { IsPhone } from '../../common/validators/is-phone.js';

export class RegisterDto {
  @ApiProperty() @IsString() @MinLength(2) @Matches(/\S/) @MaxLength(100) name!: string;
  @ApiProperty() @IsEmail() email!: string;
  @ApiProperty({ minLength: 8 }) @IsStrongPassword({ minLength: 8 }) password!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @IsPhone() @MaxLength(30) phone?: string;
}

export class LoginDto {
  @ApiProperty() @IsEmail() email!: string;
  @ApiProperty() @IsString() @MinLength(8) password!: string;
}

export class RefreshDto {
  @ApiProperty() @IsString() refreshToken!: string;
}

export class UpdateProfileDto {
  @ApiProperty() @IsString() @MinLength(2) @Matches(/\S/) @MaxLength(100) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @IsPhone() @MaxLength(30) phone?: string;
}

export class DeleteAccountDto {
  /** The account's password, asked again before it is deleted. */
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) password!: string;
}
