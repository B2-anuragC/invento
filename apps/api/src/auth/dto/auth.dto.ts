import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, IsStrongPassword, Matches, MaxLength, MinLength } from 'class-validator';
import { IsPhone } from '../../common/validators/is-phone.js';

export class RegisterDto {
  @ApiProperty() @IsString() @MinLength(2) @Matches(/\S/) @MaxLength(100) name!: string;
  @ApiProperty() @IsEmail() email!: string;
  @ApiProperty({ minLength: 8 }) @IsStrongPassword({ minLength: 8 }) @MaxLength(200) password!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @IsPhone() @MaxLength(30) phone?: string;
}

export class LoginDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty() @IsString() @MinLength(8) @MaxLength(200) password!: string;
}

export class ChangePasswordDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) currentPassword!: string;
  @ApiProperty({ minLength: 8 }) @IsStrongPassword({ minLength: 8 }) @MaxLength(200) newPassword!: string;
}

export class RefreshDto {
  @ApiProperty() @IsString() @MaxLength(2000) refreshToken!: string;
}

export class UpdateProfileDto {
  @ApiProperty() @IsString() @MinLength(2) @Matches(/\S/) @MaxLength(100) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @IsPhone() @MaxLength(30) phone?: string;
}

export class DeleteAccountDto {
  /** The account's password, asked again before it is deleted. */
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) password!: string;
}

/** A 6-digit code from an email. */
export class EmailCodeDto {
  @ApiProperty({ example: '123456' }) @IsString() @Matches(/^\d{6}$/, { message: 'Enter the 6-digit code from the email.' }) code!: string;
}

export class PasswordResetSendDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
}

export class PasswordResetConfirmDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty({ example: '123456' }) @IsString() @Matches(/^\d{6}$/, { message: 'Enter the 6-digit code from the email.' }) code!: string;
  @ApiProperty({ minLength: 8 }) @IsStrongPassword({ minLength: 8 }) @MaxLength(200) newPassword!: string;
}
