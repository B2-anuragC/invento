import { ConfigService } from '@nestjs/config';
import { EMAIL_CODE_MAX_ATTEMPTS, EmailCodes, newEmailCode } from './email-codes.js';

type Row = { id: string; userId: string; purpose: string; codeHash: string; expiresAt: Date; attempts: number; consumedAt: Date | null; createdAt: Date };

/** An in-memory email_codes table with the few Prisma calls EmailCodes uses. */
export function fakeCodeTable() {
  const rows: Row[] = [];
  let sequence = 0;
  const matches = (row: Row, where: Record<string, unknown>): boolean => Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return (condition as Record<string, unknown>[]).some((c) => matches(row, c));
    const value = row[key as keyof Row] as never;
    if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
      const c = condition as { lt?: never; gt?: never };
      if (c.lt !== undefined && !(value < c.lt)) return false;
      if (c.gt !== undefined && !(value > c.gt)) return false;
      return true;
    }
    return value === condition;
  });
  const emailCode = {
    deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) if (matches(rows[i], where)) rows.splice(i, 1);
      return { count: before - rows.length };
    }),
    create: vi.fn(async ({ data }: { data: Omit<Row, 'id' | 'attempts' | 'consumedAt' | 'createdAt'> }) => {
      const row = { id: `c${++sequence}`, attempts: 0, consumedAt: null, createdAt: new Date(Date.now() + sequence), ...data };
      rows.push(row);
      return row;
    }),
    findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => rows.filter((r) => matches(r, where)).sort((a, b) => +b.createdAt - +a.createdAt)[0] ?? null),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: { attempts?: { increment: number }; consumedAt?: Date } }) => {
      const hit = rows.filter((r) => matches(r, where));
      for (const row of hit) {
        if (data.attempts) row.attempts += data.attempts.increment;
        if (data.consumedAt) row.consumedAt = data.consumedAt;
      }
      return { count: hit.length };
    }),
  };
  const prisma = { emailCode, $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)) };
  return { rows, prisma };
}

const config = new ConfigService({ JWT_REFRESH_SECRET: 'test-refresh-secret-12345678901234567890' });
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');

describe('EmailCodes', () => {
  it('makes six digits, keeping leading zeros', () => {
    for (let i = 0; i < 200; i += 1) expect(newEmailCode()).toMatch(/^\d{6}$/);
  });

  it('stores only a hash bound to the account and purpose, expiring in 15 minutes', async () => {
    const { rows, prisma } = fakeCodeTable();
    const codes = new EmailCodes(prisma as never, config);
    const now = new Date('2026-12-25T10:00:00Z');
    codes.now = () => now;
    const code = await codes.issue('user-1', 'VERIFY_EMAIL');
    expect(rows).toHaveLength(1);
    expect(rows[0].codeHash).not.toContain(code);
    expect(rows[0].codeHash).not.toBe(codes.hash('user-2', 'VERIFY_EMAIL', code));
    expect(rows[0].codeHash).not.toBe(codes.hash('user-1', 'RESET_PASSWORD', code));
    expect(rows[0].expiresAt.getTime() - now.getTime()).toBe(15 * 60_000);
  });

  it('accepts the right code once only', async () => {
    const { prisma } = fakeCodeTable();
    const codes = new EmailCodes(prisma as never, config);
    const code = await codes.issue('user-1', 'RESET_PASSWORD');
    expect(await codes.consume('user-1', 'VERIFY_EMAIL', code)).toBe(false);
    expect(await codes.consume('user-2', 'RESET_PASSWORD', code)).toBe(false);
    expect(await codes.consume('user-1', 'RESET_PASSWORD', code)).toBe(true);
    expect(await codes.consume('user-1', 'RESET_PASSWORD', code)).toBe(false);
  });

  it('refuses an expired code', async () => {
    const { prisma } = fakeCodeTable();
    const codes = new EmailCodes(prisma as never, config);
    const start = Date.now();
    codes.now = () => new Date(start);
    const code = await codes.issue('user-1', 'VERIFY_EMAIL');
    codes.now = () => new Date(start + 15 * 60_000 + 1);
    expect(await codes.consume('user-1', 'VERIFY_EMAIL', code)).toBe(false);
  });

  it('kills the code after five wrong tries, even for the right code', async () => {
    const { prisma } = fakeCodeTable();
    const codes = new EmailCodes(prisma as never, config);
    const code = await codes.issue('user-1', 'VERIFY_EMAIL');
    for (let i = 0; i < EMAIL_CODE_MAX_ATTEMPTS; i += 1) expect(await codes.consume('user-1', 'VERIFY_EMAIL', wrong(code))).toBe(false);
    expect(await codes.consume('user-1', 'VERIFY_EMAIL', code)).toBe(false);
  });

  it('counts parallel guesses, so they cannot get past the limit', async () => {
    const { rows, prisma } = fakeCodeTable();
    const codes = new EmailCodes(prisma as never, config);
    const code = await codes.issue('user-1', 'VERIFY_EMAIL');
    await Promise.all(Array.from({ length: 20 }, () => codes.consume('user-1', 'VERIFY_EMAIL', wrong(code))));
    expect(rows[0].attempts).toBe(EMAIL_CODE_MAX_ATTEMPTS);
  });

  it('replaces an older code of the same purpose and leaves other purposes alone', async () => {
    const { prisma } = fakeCodeTable();
    const codes = new EmailCodes(prisma as never, config);
    const reset = await codes.issue('user-1', 'RESET_PASSWORD');
    const first = await codes.issue('user-1', 'VERIFY_EMAIL');
    let second = await codes.issue('user-1', 'VERIFY_EMAIL');
    while (second === first) second = await codes.issue('user-1', 'VERIFY_EMAIL');
    expect(await codes.consume('user-1', 'VERIFY_EMAIL', first)).toBe(false);
    expect(await codes.consume('user-1', 'VERIFY_EMAIL', second)).toBe(true);
    expect(await codes.consume('user-1', 'RESET_PASSWORD', reset)).toBe(true);
  });

  it('rejects anything that is not six digits without a lookup', async () => {
    const { prisma } = fakeCodeTable();
    const codes = new EmailCodes(prisma as never, config);
    expect(await codes.consume('user-1', 'VERIFY_EMAIL', '12345')).toBe(false);
    expect(prisma.emailCode.findFirst).not.toHaveBeenCalled();
  });
});
