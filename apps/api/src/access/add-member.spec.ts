import { BadRequestException } from '@nestjs/common';
import { AccessManagementService, MEMBER_EMAIL_NOT_VERIFIED_MESSAGE } from './access.service.js';

vi.mock('../auth/business-access.js', () => ({
  requireBusinessMembership: vi.fn(),
  requireBusinessPermission: vi.fn(async () => ({ role: 'OWNER', permissions: ['members.invite'] })),
}));

describe('Adding a member by email', () => {
  const setup = (target: { emailVerifiedAt: Date | null }) => {
    const tx = {
      $queryRaw: vi.fn(),
      $executeRaw: vi.fn(),
      user: { findUnique: vi.fn(async () => ({ id: 'staff', name: 'Staff', email: 'staff@shop.com', isActive: true, ...target })) },
      businessUser: { findUnique: vi.fn(async () => null), create: vi.fn(async () => ({ id: 'm1', role: 'SALESPERSON', isActive: true, user: { id: 'staff' } })) },
      businessRole: { findUnique: vi.fn(async () => ({ key: 'SALESPERSON', permissions: [] })), findFirst: vi.fn(async () => ({ key: 'SALESPERSON', permissions: [] })) },
      activityLog: { create: vi.fn() },
    };
    const prisma = { $transaction: vi.fn(async (work: (t: typeof tx) => unknown) => work(tx)) };
    return { tx, service: new AccessManagementService(prisma as never) };
  };

  it('refuses an account that has not verified its email, so a squatter cannot take an invite', async () => {
    const { tx, service } = setup({ emailVerifiedAt: null });
    const adding = service.addMember('owner', 'shop', { email: 'Staff@Shop.com', role: 'SALESPERSON' });
    await expect(adding).rejects.toBeInstanceOf(BadRequestException);
    await expect(adding).rejects.toThrow(MEMBER_EMAIL_NOT_VERIFIED_MESSAGE);
    expect(tx.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { email: 'staff@shop.com' } }));
    expect(tx.businessUser.create).not.toHaveBeenCalled();
  });

  it('gets past the email check for a verified account', async () => {
    const { tx, service } = setup({ emailVerifiedAt: new Date() });
    await service.addMember('owner', 'shop', { email: 'staff@shop.com', role: 'SALESPERSON' }).catch((error: Error) => {
      // Later checks (role lookup) use other tables mocked loosely here; only the email rule matters.
      expect(error.message).not.toBe(MEMBER_EMAIL_NOT_VERIFIED_MESSAGE);
    });
    expect(tx.businessUser.findUnique).toHaveBeenCalled();
  });
});
