// One-time 6-digit codes sent by email. Only a keyed hash is stored (bound to
// the account and purpose), a code expires after 15 minutes, allows 5 tries,
// works once, and sending a new one kills the older ones of the same purpose.
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailCodePurpose, Prisma } from '@prisma/client';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';

export const EMAIL_CODE_MINUTES = 15;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;

/** Six random digits, leading zeros kept. */
export const newEmailCode = () => randomInt(0, 1_000_000).toString().padStart(6, '0');

@Injectable()
export class EmailCodes {
  /** The clock; tests replace it. */
  now: () => Date = () => new Date();

  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  hash(userId: string, purpose: EmailCodePurpose, code: string) {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_REFRESH_SECRET')).update(`email-code:${purpose}:${userId}:${code}`).digest('hex');
  }

  /** Makes a new code for the account, replacing any earlier one of this purpose, and returns it (to be emailed). */
  async issue(userId: string, purpose: EmailCodePurpose): Promise<string> {
    const code = newEmailCode();
    const now = this.now();
    await this.prisma.$transaction([
      this.prisma.emailCode.deleteMany({ where: { OR: [{ userId, purpose }, { expiresAt: { lt: now } }] } }),
      this.prisma.emailCode.create({ data: { userId, purpose, codeHash: this.hash(userId, purpose, code), expiresAt: new Date(now.getTime() + EMAIL_CODE_MINUTES * 60_000) } }),
    ]);
    return code;
  }

  /**
   * Checks a code and uses it up when right. A try is counted before comparing,
   * atomically, so parallel guesses cannot get past the limit.
   */
  async consume(userId: string, purpose: EmailCodePurpose, code: string, tx: Prisma.TransactionClient = this.prisma): Promise<boolean> {
    if (!/^\d{6}$/.test(code)) return false;
    const now = this.now();
    const current = await tx.emailCode.findFirst({
      where: { userId, purpose, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: EMAIL_CODE_MAX_ATTEMPTS } },
      orderBy: { createdAt: 'desc' },
    });
    if (!current) return false;
    const counted = await tx.emailCode.updateMany({
      where: { id: current.id, consumedAt: null, attempts: { lt: EMAIL_CODE_MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count !== 1) return false;
    const expected = Buffer.from(current.codeHash, 'hex');
    const actual = Buffer.from(this.hash(userId, purpose, code), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
    const used = await tx.emailCode.updateMany({ where: { id: current.id, consumedAt: null }, data: { consumedAt: now } });
    return used.count === 1;
  }
}
