import { HttpException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AUTH_LIMITS, AuthRateLimiter } from './auth-rate-limit.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { hashPassword } from './auth.crypto.js';

describe('AuthRateLimiter', () => {
  it('refuses once the attempts in the window are used, and allows again after it', () => {
    const limits = new AuthRateLimiter();
    let now = 0; limits.now = () => now;
    const limit = { attempts: 3, windowMs: 1000 };
    for (let i = 0; i < 3; i += 1) limits.consume('k', limit);
    expect(() => limits.consume('k', limit)).toThrow(HttpException);
    now = 1001;
    expect(() => limits.consume('k', limit)).not.toThrow();
  });
  it('keeps keys apart and forgets failures that are cleared', () => {
    const limits = new AuthRateLimiter();
    const limit = { attempts: 1, windowMs: 60_000 };
    limits.record('a', limit);
    expect(() => limits.check('a', limit)).toThrow(HttpException);
    expect(() => limits.check('b', limit)).not.toThrow();
    limits.clear('a');
    expect(() => limits.check('a', limit)).not.toThrow();
  });
});

describe('Sign-in limits', () => {
  const config = new ConfigService({ JWT_ACCESS_SECRET: 'test-access-secret-12345678901234567890', JWT_REFRESH_SECRET: 'test-refresh-secret-12345678901234567890' });
  const request = (ip: string) => ({ ip }) as never;
  const setup = async () => {
    const user = { id: 'user-1', name: 'Owner', email: 'owner@example.com', isActive: true, sessionVersion: 0, passwordHash: await hashPassword('Right password 1!') };
    const prisma = { user: { findUnique: vi.fn(async () => user), update: vi.fn(async () => user) }, refreshToken: { create: vi.fn() } };
    const controller = new AuthController(new AuthService(prisma as never, config), prisma as never, new AuthRateLimiter(), { sendVerificationAfterSignUp: vi.fn(async () => undefined) } as never);
    return controller;
  };
  it('locks an account after five wrong passwords, even with the right one, and from another network', async () => {
    const controller = await setup();
    for (let i = 0; i < AUTH_LIMITS.passwordFailures.attempts; i += 1) {
      await expect(controller.login(request(`10.0.0.${i}`), { email: 'owner@example.com', password: 'Wrong password 1!' })).rejects.toBeInstanceOf(UnauthorizedException);
    }
    await expect(controller.login(request('10.0.0.99'), { email: 'OWNER@example.com', password: 'Right password 1!' })).rejects.toMatchObject({ status: 429 });
  });
  it('clears the count after the right password', async () => {
    const controller = await setup();
    for (let i = 0; i < AUTH_LIMITS.passwordFailures.attempts - 1; i += 1) {
      await expect(controller.login(request('10.0.0.1'), { email: 'owner@example.com', password: 'Wrong password 1!' })).rejects.toBeInstanceOf(UnauthorizedException);
    }
    await expect(controller.login(request('10.0.0.1'), { email: 'owner@example.com', password: 'Right password 1!' })).resolves.toHaveProperty('accessToken');
    await expect(controller.login(request('10.0.0.1'), { email: 'owner@example.com', password: 'Wrong password 1!' })).rejects.toBeInstanceOf(UnauthorizedException);
  });
  it('limits sign-ups from one network', async () => {
    const controller = await setup();
    const register = vi.spyOn(AuthService.prototype, 'register').mockResolvedValue({ user: { id: 'user-2' } } as never);
    for (let i = 0; i < AUTH_LIMITS.registerPerAddress.attempts; i += 1) await controller.register(request('10.0.0.5'), {} as never);
    expect(() => controller.register(request('10.0.0.5'), {} as never)).toThrow(HttpException);
    await expect(controller.register(request('10.0.0.6'), {} as never)).resolves.toEqual({ user: { id: 'user-2' } });
    register.mockRestore();
  });
});
