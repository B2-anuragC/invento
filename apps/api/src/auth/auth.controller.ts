import { Body, Controller, Get, Patch, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { AUTH_LIMITS, AuthRateLimiter } from './auth-rate-limit.js';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { AccessTokenGuard } from './auth.guard.js';
import { ChangePasswordDto, DeleteAccountDto, EmailCodeDto, LoginDto, PasswordResetConfirmDto, PasswordResetSendDto, RefreshDto, RegisterDto, UpdateProfileDto } from './dto/auth.dto.js';
import { AccountEmailService } from './account-email.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly prisma: PrismaService, private readonly limits: AuthRateLimiter, private readonly accountEmail: AccountEmailService) {}

  /** The caller's address (behind Render's proxy: see trust proxy in main.ts). */
  private address(req: Request) { return req.ip ?? 'unknown'; }

  /** Runs a password check, counting wrong passwords for `account` and refusing once there are too many. */
  private async passwordChecked<T>(account: string, work: () => Promise<T>): Promise<T> {
    const key = `password:${account}`;
    this.limits.check(key, AUTH_LIMITS.passwordFailures, 'Too many wrong passwords for this account. Wait and try again.');
    try {
      const result = await work();
      this.limits.clear(key);
      return result;
    } catch (error) {
      if (error instanceof UnauthorizedException) this.limits.record(key, AUTH_LIMITS.passwordFailures);
      throw error;
    }
  }

  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Get('panel-access')
  async panelAccess(@Req() req: Request) {
    const account = await this.prisma.user.findUnique({
      where: { id: req.user.id }, select: { isActive: true, isPlatformAdmin: true },
    });
    if (!account?.isActive) throw new UnauthorizedException('Account is inactive.');
    const memberships = await this.prisma.businessUser.findMany({
      where: { userId: req.user.id, isActive: true, business: { isActive: true } },
      select: { business: { select: { id: true, name: true, slug: true } } },
      orderBy: { business: { name: 'asc' } },
    });
    return { isPlatformAdmin: account.isPlatformAdmin, shops: memberships.map((m) => m.business) };
  }

  @Post('register') register(@Req() req: Request, @Body() dto: RegisterDto) {
    this.limits.consume(`register:${this.address(req)}`, AUTH_LIMITS.registerPerAddress, 'Too many sign-ups from this network. Try again later.');
    return this.auth.register(dto).then((session) => {
      // Best effort and after the response: sign-up works even when email is down.
      this.limits.record(`code-email:user:${session.user.id}`, AUTH_LIMITS.codeEmailsPerAccount);
      void this.accountEmail.sendVerificationAfterSignUp(session.user.id);
      return session;
    });
  }
  @Post('login') login(@Req() req: Request, @Body() dto: LoginDto) {
    this.limits.consume(`login:${this.address(req)}`, AUTH_LIMITS.loginPerAddress, 'Too many sign-in attempts from this network. Wait and try again.');
    return this.passwordChecked(`email:${dto.email.trim().toLowerCase()}`, () => this.auth.login(dto));
  }
  @Post('refresh') refresh(@Req() req: Request, @Body() dto: RefreshDto) {
    this.limits.consume(`refresh:${this.address(req)}`, AUTH_LIMITS.refreshPerAddress);
    return this.auth.refresh(dto.refreshToken);
  }
  @Post('logout') logout(@Body() dto: RefreshDto) { return this.auth.logout(dto.refreshToken); }

  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Get('me')
  async me(@Req() req: Request) {
    const user = await this.prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, name: true, email: true, phone: true, avatarUrl: true, isActive: true, emailVerifiedAt: true } });
    if (!user?.isActive) throw new UnauthorizedException('User account is inactive or does not exist.');
    const { emailVerifiedAt, ...profile } = user;
    return { ...profile, emailVerified: Boolean(emailVerifiedAt) };
  }

  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Patch('me')
  updateMe(@Req() req: Request, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(req.user.id, dto);
  }

  /** Deletes the signed-in person's account (with their password). */
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Post('delete-account')
  deleteAccount(@Req() req: Request, @Body() dto: DeleteAccountDto) {
    return this.passwordChecked(`user:${req.user.id}`, () => this.auth.deleteAccount(req.user.id, dto.password));
  }

  /** Changes the password (with the current one). Other devices are signed out; the response is this device's new session. */
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Post('change-password')
  changePassword(@Req() req: Request, @Body() dto: ChangePasswordDto) {
    return this.passwordChecked(`user:${req.user.id}`, () => this.auth.changePassword(req.user.id, dto.currentPassword, dto.newPassword));
  }

  /** Sends a code to the signed-in person's email, to prove they own it. */
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Post('verify-email/send')
  sendVerificationEmail(@Req() req: Request) {
    this.limits.consume(`code-email:address:${this.address(req)}`, AUTH_LIMITS.codeEmailsPerAddress, 'Too many emails asked from this network. Wait and try again.');
    this.limits.consume(`code-email:user:${req.user.id}`, AUTH_LIMITS.codeEmailsPerAccount, 'A code was sent a moment ago. Check your inbox and spam folder, or wait and try again.');
    return this.accountEmail.sendVerification(req.user.id);
  }

  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Post('verify-email/confirm')
  confirmVerificationEmail(@Req() req: Request, @Body() dto: EmailCodeDto) {
    this.limits.consume(`code-check:address:${this.address(req)}`, AUTH_LIMITS.codeChecksPerAddress);
    this.limits.consume(`code-check:user:${req.user.id}`, AUTH_LIMITS.codeChecksPerAccount);
    return this.accountEmail.confirmVerification(req.user.id, dto.code);
  }

  /** Emails a reset code. The answer is the same whether or not the email has an account. */
  @Post('password-reset/send')
  sendPasswordReset(@Req() req: Request, @Body() dto: PasswordResetSendDto) {
    const email = dto.email.trim().toLowerCase();
    this.limits.consume(`code-email:address:${this.address(req)}`, AUTH_LIMITS.codeEmailsPerAddress, 'Too many emails asked from this network. Wait and try again.');
    this.limits.consume(`code-email:email:${email}`, AUTH_LIMITS.codeEmailsPerAccount, 'A code was sent a moment ago. Check your inbox and spam folder, or wait and try again.');
    return this.accountEmail.requestPasswordReset(email);
  }

  /** Sets a new password with the emailed code and signs in (same answer as sign-in). Other devices are signed out. */
  @Post('password-reset/confirm')
  async confirmPasswordReset(@Req() req: Request, @Body() dto: PasswordResetConfirmDto) {
    const email = dto.email.trim().toLowerCase();
    this.limits.consume(`code-check:address:${this.address(req)}`, AUTH_LIMITS.codeChecksPerAddress);
    this.limits.consume(`code-check:email:${email}`, AUTH_LIMITS.codeChecksPerAccount);
    const session = await this.accountEmail.confirmPasswordReset(email, dto.code, dto.newPassword);
    // The new password works at once, even after wrong guesses of the old one.
    this.limits.clear(`password:email:${email}`);
    this.limits.clear(`password:user:${session.user.id}`);
    return session;
  }
}
