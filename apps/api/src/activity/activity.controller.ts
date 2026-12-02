import { BadRequestException, Controller, Get, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { BusinessAccessInterceptor, BusinessPermissionGuard } from '../access/business-permission.guard.js';
import { AccessTokenGuard } from '../auth/auth.guard.js';
import { ActivityQueryDto } from './activity.dto.js';
import { ActivityService } from './activity.service.js';

@ApiTags('Activity')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Business-Id', description: 'Business to access for this request.', required: true })
@UseInterceptors(BusinessAccessInterceptor)
@UseGuards(AccessTokenGuard, BusinessPermissionGuard)
@Controller('activity')
export class ActivityController {
  constructor(private readonly activity: ActivityService) {}

  @Get()
  @ApiOperation({ summary: "List the shop's activity log: one line per business action, newest first." })
  list(@Req() req: Request, @Query() query: ActivityQueryDto) {
    const businessId = req.headers['x-business-id'];
    if (typeof businessId !== 'string' || !businessId.trim()) throw new BadRequestException('X-Business-Id header is required.');
    return this.activity.list(req.user.id, businessId.trim(), query);
  }
}
