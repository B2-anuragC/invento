import { NO_ACCOUNT_FOR_EMAIL_MESSAGE } from '@invento/shared';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccountEmailService, WRONG_CODE_MESSAGE } from './account-email.service.js';
import { AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';
import { AUTH_LIMITS, AuthRateLimiter } from './auth-rate-limit.js';
import { hashPassword, verifyPassword } from './auth.crypto.js';
import { EmailService } from '../email/email.service.js';

const config = new ConfigService({
  NODE_ENV: 'production',
  BREVO_API_KEY: 'xkeysib-test',
  BREVO_EMAIL_FROM: 'Invento <no-reply@invento.test>',
  JWT_ACCESS_SECRET: 'test-access-secret-12345678901234567890',
  JWT_REFRESH_SECRET: 'test-refresh-secret-12345678901234567890',
});

async function setup(options: { verified?: boolean; codeOk?: boolean } = {}) {
  const user = { id: 'user-1', name: 'Owner', email: 'owner@example.com', isActive: true, sessionVersion: 4, emailVerifiedAt: options.verified ? new Date('2026-01-01') : null, passwordHash: await hashPassword('Old password 1!') };
  const tx = {
    user: { findUnique: vi.fn(async () => user), update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...user, ...data, sessionVersion: user.sessionVersion + 1 })) },
    refreshToken: { updateMany: vi.fn(), create: vi.fn() },
  };
  const prisma = {
    user: { findUnique: vi.fn(async ({ where }: { where: { id?: string; email?: string } }) => (where.id === user.id || where.email === user.email ? user : null)), update: vi.fn() },
    $transaction: vi.fn(async (work: (t: typeof tx) => unknown) => work(tx)),
  };
  const codes = { issue: vi.fn(async () => '123456'), consume: vi.fn(async () => options.codeOk ?? true) };
  const email = new EmailService(config);
  const send = vi.spyOn(email, 'send').mockResolvedValue();
  const service = new AccountEmailService(prisma as never, codes as never, email, new AuthService(prisma as never, config));
  return { user, tx, prisma, codes, email, send, service };
}

describe('Password reset', () => {
  it('emails a reset code to an account, and says plainly when no account uses the email', async () => {
    const { service, send, codes } = await setup();
    expect(await service.requestPasswordReset(' OWNER@example.com ')).toEqual({ sent: true });
    expect(codes.issue).toHaveBeenCalledWith('user-1', 'RESET_PASSWORD');
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'owner@example.com' });
    expect(send.mock.calls[0][0].text).toContain('123456');
    await expect(service.requestPasswordReset('nobody@example.com')).rejects.toMatchObject({ status: 404, message: NO_ACCOUNT_FOR_EMAIL_MESSAGE });
    expect(codes.issue).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it('reports a failed send instead of claiming the code was sent', async () => {
    const { service, send } = await setup();
    send.mockRejectedValue(Object.assign(new Error('Could not send the email. Try again in a few minutes.'), { status: 503 }));
    await expect(service.requestPasswordReset('owner@example.com')).rejects.toThrow('Could not send the email');
  });

  it('answers 503 for everyone in production when email is not set up', async () => {
    // Prisma loads apps/api/.env into process.env, which ConfigService reads first: blank the real keys here.
    vi.stubEnv('BREVO_API_KEY', '');
    vi.stubEnv('BREVO_EMAIL_FROM', '');
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { prisma, codes } = await setup();
    const email = new EmailService(new ConfigService({ NODE_ENV: 'production' }));
    const service = new AccountEmailService(prisma as never, codes as never, email, {} as never);
    await expect(service.requestPasswordReset('nobody@example.com')).rejects.toThrow('Email is not set up on this server.');
  });

  it('with the right code sets the password, verifies the email, ends every session and signs in', async () => {
    const { service, tx, codes } = await setup();
    const session = await service.confirmPasswordReset(' OWNER@example.com ', '123456', 'New password 2!');
    expect(codes.consume).toHaveBeenCalledWith('user-1', 'RESET_PASSWORD', '123456');
    const update = tx.user.update.mock.calls[0][0] as { data: { passwordHash: string; sessionVersion: unknown; emailVerifiedAt: Date } };
    expect(update.data.sessionVersion).toEqual({ increment: 1 });
    expect(update.data.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await verifyPassword('New password 2!', update.data.passwordHash)).toBe(true);
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'user-1', revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(session.accessToken).toBeTruthy();
    expect(session.refreshToken).toBeTruthy();
    expect(session.user).toMatchObject({ id: 'user-1', email: 'owner@example.com', emailVerified: true });
  });

  it('gives one message for a wrong code and an unknown email, and changes nothing', async () => {
    const { service, tx, codes } = await setup({ codeOk: false });
    await expect(service.confirmPasswordReset('owner@example.com', '999999', 'New password 2!')).rejects.toThrow(WRONG_CODE_MESSAGE);
    await expect(service.confirmPasswordReset('nobody@example.com', '999999', 'New password 2!')).rejects.toThrow(WRONG_CODE_MESSAGE);
    expect(codes.consume).toHaveBeenCalledOnce();
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('limits reset emails per email address, whether or not it has an account', async () => {
    const { service, prisma } = await setup();
    vi.spyOn(service, 'requestPasswordReset').mockResolvedValue({ sent: true });
    const controller = new AuthController({} as never, prisma as never, new AuthRateLimiter(), service);
    for (let i = 0; i < AUTH_LIMITS.codeEmailsPerAccount.attempts; i += 1) controller.sendPasswordReset({ ip: `10.0.0.${i}` } as never, { email: 'nobody@example.com' });
    expect(() => controller.sendPasswordReset({ ip: '10.0.0.99' } as never, { email: 'NOBODY@example.com' })).toThrow(expect.objectContaining({ status: 429 }));
  });

  it('clears wrong-password lockouts once the password is reset', async () => {
    const { service, prisma } = await setup();
    const limits = new AuthRateLimiter();
    for (let i = 0; i < AUTH_LIMITS.passwordFailures.attempts; i += 1) limits.record('password:email:owner@example.com', AUTH_LIMITS.passwordFailures);
    const controller = new AuthController({} as never, prisma as never, limits, service);
    await controller.confirmPasswordReset({ ip: '10.0.0.1' } as never, { email: 'owner@example.com', code: '123456', newPassword: 'New password 2!' });
    expect(() => limits.check('password:email:owner@example.com', AUTH_LIMITS.passwordFailures)).not.toThrow();
  });
});

describe('Email verification', () => {
  it('sends a code to the account email', async () => {
    const { service, send, codes } = await setup();
    await expect(service.sendVerification('user-1')).resolves.toEqual({ sent: true, emailVerified: false });
    expect(codes.issue).toHaveBeenCalledWith('user-1', 'VERIFY_EMAIL');
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'owner@example.com' });
  });

  it('sends nothing when already verified', async () => {
    const { service, send } = await setup({ verified: true });
    await expect(service.sendVerification('user-1')).resolves.toEqual({ sent: false, emailVerified: true });
    expect(send).not.toHaveBeenCalled();
  });

  it('marks the email verified with the right code and refuses a wrong one', async () => {
    const ok = await setup();
    await expect(ok.service.confirmVerification('user-1', '123456')).resolves.toEqual({ emailVerified: true });
    expect(ok.prisma.user.update).toHaveBeenCalledWith({ where: { id: 'user-1' }, data: { emailVerifiedAt: expect.any(Date) } });
    const bad = await setup({ codeOk: false });
    await expect(bad.service.confirmVerification('user-1', '000000')).rejects.toBeInstanceOf(BadRequestException);
    expect(bad.prisma.user.update).not.toHaveBeenCalled();
  });

  it('does not fail sign-up when the verification email cannot be sent', async () => {
    const { service, send } = await setup();
    send.mockRejectedValue(new Error('Brevo down'));
    await expect(service.sendVerificationAfterSignUp('user-1')).resolves.toBeUndefined();
  });
});
