import { Body, Controller, Get, Patch, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { AccessTokenGuard } from './auth.guard.js';
import { DeleteAccountDto, LoginDto, RefreshDto, RegisterDto, UpdateProfileDto } from './dto/auth.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly prisma: PrismaService) {}

  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Get('panel-access')
  async panelAccess(@Req() req: Request) {
    const account = await this.prisma.user.findUnique({
      where: { id: req.user.id }, select: { isActive: true, isPlatformAdmin: true },
    });
    if (!account?.isActive) throw new UnauthorizedException('Account is inactive.');
    const memberships = await this.prisma.businessUser.findMany({
      where: { userId: req.user.id, isActive: true, business: { isActive: true } },
      select: { business: { select: { id: true, name: true, slug: true } } },
      orderBy: { business: { name: 'asc' } },
    });
    return { isPlatformAdmin: account.isPlatformAdmin, shops: memberships.map((m) => m.business) };
  }

  @Post('register') register(@Body() dto: RegisterDto) { return this.auth.register(dto); }
  @Post('login') login(@Body() dto: LoginDto) { return this.auth.login(dto); }
  @Post('refresh') refresh(@Body() dto: RefreshDto) { return this.auth.refresh(dto.refreshToken); }
  @Post('logout') logout(@Body() dto: RefreshDto) { return this.auth.logout(dto.refreshToken); }

  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Get('me')
  async me(@Req() req: Request) {
    const user = await this.prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, name: true, email: true, phone: true, avatarUrl: true, isActive: true } });
    if (!user?.isActive) throw new UnauthorizedException('User account is inactive or does not exist.');
    return user;
  }

  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Patch('me')
  updateMe(@Req() req: Request, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(req.user.id, dto);
  }

  /** Deletes the signed-in person's account (with their password). */
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  @Post('delete-account')
  deleteAccount(@Req() req: Request, @Body() dto: DeleteAccountDto) {
    return this.auth.deleteAccount(req.user.id, dto.password);
  }
}
