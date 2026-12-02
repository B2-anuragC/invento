import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const { user } = req;
    const account = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { isPlatformAdmin: true, isActive: true },
    });
    if (!account?.isActive || !account.isPlatformAdmin)
      throw new ForbiddenException('Platform administrator access required.');
    // Reads are not audited (docs/features/activity-log D1); platform changes
    // write their own audit entries in PlatformAdminService.
    return true;
  }
}
