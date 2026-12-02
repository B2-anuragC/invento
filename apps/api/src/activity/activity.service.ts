import { Injectable } from '@nestjs/common';
import { requireBusinessPermission } from '../auth/business-access.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type ActivityQuery = { type?: string; actorId?: string; cursor?: string; limit?: number };

@Injectable()
export class ActivityService {
  constructor(private readonly prisma: PrismaService) {}

  /** A shop's activity lines, newest first. `actors` (everyone in the log) comes with the first page only. */
  async list(userId: string, businessId: string, query: ActivityQuery) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'audit.view');
    const limit = query.limit ?? 50;
    const where = { businessId, ...(query.type ? { entityType: query.type } : {}), ...(query.actorId ? { actorId: query.actorId } : {}) };
    const rows = await this.prisma.activityLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const actorIds = query.cursor ? [] : (await this.prisma.activityLog.groupBy({ by: ['actorId'], where: { businessId } })).map((r) => r.actorId);
    const names = await this.names([...new Set([...page.map((r) => r.actorId), ...actorIds])]);
    const person = (id: string) => ({ id, name: names.get(id) ?? 'Former user' });
    return {
      items: page.map(({ businessId: _shop, actorId, ...row }) => ({ ...row, actor: person(actorId) })),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
      ...(query.cursor ? {} : { actors: actorIds.map(person).sort((a, b) => a.name.localeCompare(b.name)) }),
    };
  }

  // Only names: the log never exposes emails or other account fields.
  private async names(ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }
}
