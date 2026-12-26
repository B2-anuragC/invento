import { EMAIL_TAKEN_MESSAGE } from '@invento/shared';
import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { hashPassword, hashToken, signToken, verifyPassword, verifyToken } from './auth.crypto.js';
import type { AccessTokenPayload, AuthenticatedUser, RefreshTokenPayload } from './auth.types.js';
import { randomUUID } from 'node:crypto';
import { eraseAccount } from './account-deletion.js';

/** A real hash of a random password, checked when the email is unknown (made once, on first use). */
let dummyHash: Promise<string> | undefined;
const unknownUserHash = () => (dummyHash ??= hashPassword(randomUUID()));

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  async register(input: { name: string; email: string; password: string; phone?: string }) {
    const email = input.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException(EMAIL_TAKEN_MESSAGE);
    const user = await this.prisma.user.create({
      data: { name: input.name.trim(), email, phone: input.phone?.trim(), passwordHash: await hashPassword(input.password) },
    });
    return this.issueSession(user);
  }

  async login(input: { email: string; password: string }) {
    const user = await this.prisma.user.findUnique({ where: { email: input.email.trim().toLowerCase() } });
    // An unknown email takes as long as a wrong password, so timing does not tell which emails have accounts.
    const passwordOk = await verifyPassword(input.password, user?.passwordHash ?? (await unknownUserHash()));
    if (!user || !user.isActive || !passwordOk) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return this.issueSession(user);
  }

  async refresh(token: string) {
    let payload: RefreshTokenPayload;
    try {
      payload = verifyToken<RefreshTokenPayload>(token, this.config.getOrThrow('JWT_REFRESH_SECRET'));
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }
    const record = await this.prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
    if (!record || record.revokedAt || record.expiresAt <= new Date() || record.id !== payload.jti || !record.user.isActive) {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${record.user.id} FOR UPDATE`;
      const current = await tx.user.findUnique({ where: { id: record.user.id } });
      if (!current?.isActive || (current.sessionVersion ?? 0) !== (payload.sv ?? 0)) throw new UnauthorizedException('Account is inactive.');
      const now = new Date();
      const consumed = await tx.refreshToken.updateMany({
        where: { id: record.id, revokedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now },
      });
      if (consumed.count !== 1) throw new UnauthorizedException('Invalid or expired refresh token.');
      return this.issueSession(current, tx);
    });
  }

  async logout(token: string) {
    await this.prisma.refreshToken.updateMany({ where: { tokenHash: hashToken(token), revokedAt: null }, data: { revokedAt: new Date() } });
    return { loggedOut: true };
  }

  async updateProfile(userId: string, input: { name: string; phone?: string }) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { isActive: true } });
    if (!user?.isActive) throw new UnauthorizedException('User account is inactive or does not exist.');
    return this.prisma.user.update({
      where: { id: userId },
      data: { name: input.name.trim(), phone: input.phone?.trim() || null },
      select: { id: true, name: true, email: true, phone: true, avatarUrl: true },
    });
  }

  /**
   * Deletes the person's account after checking their password (so a phone
   * left unlocked cannot do it): see eraseAccount for what happens to their
   * shops and data. Play requires apps with accounts to offer this.
   */
  async deleteAccount(userId: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, passwordHash: true } });
    if (!user?.isActive) throw new UnauthorizedException('User account is inactive or does not exist.');
    if (!(await verifyPassword(password, user.passwordHash))) throw new UnauthorizedException('That password is not right.');
    const shops = await this.prisma.$transaction((tx) => eraseAccount(tx, userId), { timeout: 60_000 });
    return { deleted: true, shops };
  }

  /**
   * Changes the password after checking the current one. Every other device is
   * signed out (their sessions stop working at once); this device gets a new
   * session so it stays signed in.
   */
  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, passwordHash: true } });
    if (!user?.isActive) throw new UnauthorizedException('User account is inactive or does not exist.');
    if (!(await verifyPassword(currentPassword, user.passwordHash))) throw new UnauthorizedException('That password is not right.');
    if (currentPassword === newPassword) throw new ConflictException('Choose a new password that is different from the current one.');
    const passwordHash = await hashPassword(newPassword);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({ where: { id: userId }, data: { passwordHash, sessionVersion: { increment: 1 } } });
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      return this.issueSession(updated, tx);
    });
  }

  /**
   * Sets a new password once the person proved they own the email (a reset
   * code, checked by the caller). That also verifies the email. Every session
   * ends; the response is a new one for this device.
   */
  async resetPassword(userId: string, newPassword: string) {
    const passwordHash = await hashPassword(newPassword);
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.user.findUnique({ where: { id: userId }, select: { isActive: true, emailVerifiedAt: true } });
      if (!current?.isActive) throw new UnauthorizedException('User account is inactive or does not exist.');
      const updated = await tx.user.update({
        where: { id: userId },
        data: { passwordHash, sessionVersion: { increment: 1 }, emailVerifiedAt: current.emailVerifiedAt ?? new Date() },
      });
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      return this.issueSession(updated, tx);
    });
  }

  verifyAccessToken(token: string, secret: string): AuthenticatedUser {
    const payload = verifyToken<AccessTokenPayload>(token, secret);
    if (payload.type !== 'access' || !payload.sub) throw new Error('Invalid token');
    return { id: payload.sub, name: '', email: '', sessionVersion: payload.sv ?? 0 };
  }

  private async issueSession(user: { id: string; name: string; email: string; phone?: string | null; avatarUrl?: string | null; sessionVersion?: number; emailVerifiedAt?: Date | null }, tx: Prisma.TransactionClient = this.prisma) {
    const now = Math.floor(Date.now() / 1000);
    const accessToken = signToken({ sub: user.id, type: 'access', sv: user.sessionVersion ?? 0, exp: now + 900 }, this.config.getOrThrow('JWT_ACCESS_SECRET'));
    const id = randomUUID();
    const refreshToken = signToken({ sub: user.id, jti: id, type: 'refresh', sv: user.sessionVersion ?? 0, exp: now + 2_592_000 }, this.config.getOrThrow('JWT_REFRESH_SECRET'));
    await tx.refreshToken.create({ data: { id, tokenHash: hashToken(refreshToken), userId: user.id, expiresAt: new Date((now + 2_592_000) * 1000) } });
    return { accessToken, refreshToken, user: { id: user.id, name: user.name, email: user.email, phone: user.phone, avatarUrl: user.avatarUrl, emailVerified: Boolean(user.emailVerifiedAt) } };
  }
}
