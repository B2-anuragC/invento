// Email verification and forgotten-password reset, both by a 6-digit code sent by email.
import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { NO_ACCOUNT_FOR_EMAIL_MESSAGE } from '@invento/shared';
import { PrismaService } from '../prisma/prisma.service.js';
import { codeEmail, EmailService } from '../email/email.service.js';
import { AuthService } from './auth.service.js';
import { EMAIL_CODE_MINUTES, EmailCodes } from './email-codes.js';

export const WRONG_CODE_MESSAGE = 'That code is wrong or has expired. Ask for a new code and try again.';

@Injectable()
export class AccountEmailService {
  private readonly logger = new Logger(AccountEmailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: EmailCodes,
    private readonly email: EmailService,
    private readonly auth: AuthService,
  ) {}

  /** Sends a verification code to the signed-in person's email. */
  async sendVerification(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true, isActive: true, emailVerifiedAt: true } });
    if (!user?.isActive) throw new UnauthorizedException('User account is inactive or does not exist.');
    if (user.emailVerifiedAt) return { sent: false, emailVerified: true };
    this.email.ensureAvailable();
    const code = await this.codes.issue(userId, 'VERIFY_EMAIL');
    await this.email.send(codeEmail({ to: user.email, name: user.name, code, purpose: 'VERIFY_EMAIL', minutes: EMAIL_CODE_MINUTES }));
    return { sent: true, emailVerified: false };
  }

  /** After sign-up: sends the first verification code without failing the sign-up when email is down. */
  sendVerificationAfterSignUp(userId: string) {
    return this.sendVerification(userId).catch((error: unknown) => {
      this.logger.warn(`Could not send the verification email after sign-up: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  async confirmVerification(userId: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, emailVerifiedAt: true } });
    if (!user?.isActive) throw new UnauthorizedException('User account is inactive or does not exist.');
    if (user.emailVerifiedAt) return { emailVerified: true };
    if (!(await this.codes.consume(userId, 'VERIFY_EMAIL', code))) throw new BadRequestException(WRONG_CODE_MESSAGE);
    await this.prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    return { emailVerified: true };
  }

  /**
   * Emails a password reset code. An email no active account uses gets a 404
   * saying so: registration already tells which emails are taken, so a vague
   * answer hid nothing and left people waiting for a code that never came.
   * The email is sent before answering, so a failed send is reported too.
   * Requests stay limited per network and per email (AuthController).
   */
  async requestPasswordReset(rawEmail: string) {
    this.email.ensureAvailable();
    const email = rawEmail.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true, name: true, email: true, isActive: true } });
    if (!user?.isActive) throw new NotFoundException(NO_ACCOUNT_FOR_EMAIL_MESSAGE);
    const code = await this.codes.issue(user.id, 'RESET_PASSWORD');
    await this.email.send(codeEmail({ to: user.email, name: user.name, code, purpose: 'RESET_PASSWORD', minutes: EMAIL_CODE_MINUTES }));
    return { sent: true };
  }

  /** Sets a new password with a reset code and signs in: every other session ends. */
  async confirmPasswordReset(rawEmail: string, code: string, newPassword: string) {
    const email = rawEmail.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true, isActive: true } });
    if (!user?.isActive || !(await this.codes.consume(user.id, 'RESET_PASSWORD', code))) throw new BadRequestException(WRONG_CODE_MESSAGE);
    return this.auth.resetPassword(user.id, newPassword);
  }
}
