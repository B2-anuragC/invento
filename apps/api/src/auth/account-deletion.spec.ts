import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { planAccountDeletion } from './account-deletion.js';
import { hashPassword } from './auth.crypto.js';
import { AuthService } from './auth.service.js';

const shop = (name: string, role: string, others: string[]) => ({ businessId: `id-${name}`, role, business: { name }, others: others.map((other) => ({ role: other })) });

describe('planAccountDeletion', () => {
  it('deletes shops the person is alone in and leaves shared ones', () => {
    expect(planAccountDeletion([shop('Solo', 'OWNER', []), shop('Shared', 'STAFF', ['OWNER']), shop('Co-owned', 'OWNER', ['OWNER', 'STAFF'])])).toEqual([
      { businessId: 'id-Solo', name: 'Solo', outcome: 'deleted' },
      { businessId: 'id-Shared', name: 'Shared', outcome: 'left' },
      { businessId: 'id-Co-owned', name: 'Co-owned', outcome: 'left' },
    ]);
  });

  it('refuses to leave a shared shop without an owner', () => {
    expect(() => planAccountDeletion([shop('Team', 'OWNER', ['STAFF', 'ADMIN'])])).toThrow(ConflictException);
    expect(() => planAccountDeletion([shop('Team', 'OWNER', ['STAFF'])])).toThrow('You are the only owner of Team');
  });
});

describe('AuthService.deleteAccount', () => {
  const config = new ConfigService({ JWT_ACCESS_SECRET: 'test-access-secret-12345678901234567890', JWT_REFRESH_SECRET: 'test-refresh-secret-12345678901234567890' });

  it('asks for the right password and changes nothing otherwise', async () => {
    const prisma = { user: { findUnique: vi.fn().mockResolvedValue({ isActive: true, passwordHash: await hashPassword('correct-password') }) }, $transaction: vi.fn() };
    await expect(new AuthService(prisma as never, config).deleteAccount('user-1', 'wrong-password')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('erases the person and ends every session', async () => {
    const tx = {
      businessUser: { findMany: vi.fn().mockResolvedValueOnce([]), delete: vi.fn(), deleteMany: vi.fn() },
      refreshToken: { deleteMany: vi.fn() },
      user: { update: vi.fn() },
    };
    const prisma = { user: { findUnique: vi.fn().mockResolvedValue({ isActive: true, passwordHash: await hashPassword('correct-password') }) }, $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)) };
    await expect(new AuthService(prisma as never, config).deleteAccount('user-1', 'correct-password')).resolves.toEqual({ deleted: true, shops: [] });
    expect(tx.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(tx.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'user-1' }, data: expect.objectContaining({ name: 'Deleted user', email: 'deleted+user-1@invento.invalid', phone: null, isActive: false, sessionVersion: { increment: 1 } }) }));
  });
});
