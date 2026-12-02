import { DEFAULT_ROLE_PERMISSIONS } from '@invento/shared';
import { ForbiddenException } from '@nestjs/common';
import { ActivityService } from './activity.service.js';

const line = (n: number, actorId = 'u1') => ({ id: `a${String(n).padStart(3, '0')}`, businessId: 'shop', actorId, viaSupport: false, action: 'SALE_CREATED', entityType: 'sale', entityId: `s${n}`, summary: `Bill ${n}`, createdAt: new Date(2026, 10, 1, 0, n) });

function fake(role = 'OWNER', rows = Array.from({ length: 120 }, (_, i) => line(120 - i))) {
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({ isActive: true, isPlatformAdmin: false })),
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id, name: id === 'u1' ? 'Anurag' : 'Meera' }))),
    },
    businessUser: { findUnique: vi.fn(async () => ({ business: { isActive: true }, isActive: true, role, roleDefinition: { permissions: [...DEFAULT_ROLE_PERMISSIONS[role]] } })) },
    activityLog: {
      // Rows are newest first; the service asks for limit + 1 to know whether more exist.
      findMany: vi.fn(async ({ take, cursor, where }: { take: number; cursor?: { id: string }; where: { businessId: string; entityType?: string; actorId?: string } }) => {
        const matching = rows.filter((r) => r.businessId === where.businessId && (!where.entityType || r.entityType === where.entityType) && (!where.actorId || r.actorId === where.actorId));
        const start = cursor ? matching.findIndex((r) => r.id === cursor.id) + 1 : 0;
        return matching.slice(start, start + take);
      }),
      groupBy: vi.fn(async () => [{ actorId: 'u1' }, { actorId: 'u2' }]),
    },
  };
  return { prisma, service: new ActivityService(prisma as never) };
}

describe('ActivityService.list', () => {
  it('refuses members without audit.view (ACT-30)', async () => {
    await expect(fake('SALESPERSON').service.list('u1', 'shop', {})).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('pages newest first, 50 at a time (ACT-31)', async () => {
    const { service } = fake();
    const first = await service.list('u1', 'shop', { limit: 50 });
    expect(first.items).toHaveLength(50);
    expect(first.items[0].id).toBe('a120');
    const second = await service.list('u1', 'shop', { limit: 50, cursor: first.nextCursor! });
    const third = await service.list('u1', 'shop', { limit: 50, cursor: second.nextCursor! });
    expect(second.items[0].id).toBe('a070');
    expect(third.items).toHaveLength(20);
    expect(third.nextCursor).toBeNull();
  });

  it('filters by type and person, within the shop only (ACT-32, ACT-33)', async () => {
    const rows = [line(3, 'u2'), { ...line(2), entityType: 'product' }, line(1), { ...line(9), businessId: 'other' }];
    const { service, prisma } = fake('OWNER', rows);
    expect((await service.list('u1', 'shop', { type: 'sale', actorId: 'u2' })).items.map((i) => i.id)).toEqual(['a003']);
    expect((await service.list('u1', 'shop', {})).items.map((i) => i.id)).toEqual(['a003', 'a002', 'a001']);
    expect(prisma.activityLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }));
  });

  it('names who acted, and lists the people only on the first page (ACT-34)', async () => {
    const { service } = fake('OWNER', [line(2, 'u2'), line(1)]);
    const first = await service.list('u1', 'shop', { limit: 1 });
    expect(first.items[0].actor).toEqual({ id: 'u2', name: 'Meera' });
    expect(first.actors).toEqual([{ id: 'u1', name: 'Anurag' }, { id: 'u2', name: 'Meera' }]);
    expect((await service.list('u1', 'shop', { cursor: first.nextCursor! })).actors).toBeUndefined();
  });
});
