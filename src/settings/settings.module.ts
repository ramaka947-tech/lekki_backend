import { Body, Controller, Get, Module, Patch, Post, UnauthorizedException } from '@nestjs/common';
import { IsBoolean, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUser, type AuthUser } from '../auth/auth.guard';

class SettingsDto {
  @IsOptional() @IsInt() @Min(0) @Max(240) dailyLimitMin?: number;
  @IsOptional() @IsBoolean() weeklyReport?: boolean;
}
class PinDto {
  @Matches(/^\d{4}$/) pin: string;
}

/** Réglages de la famille et code PIN de l'espace parents. */
@Controller('settings')
class SettingsController {
  constructor(private prisma: PrismaService) {}

  @Get()
  async get(@CurrentUser() u: AuthUser) {
    const p = await this.prisma.parent.findUniqueOrThrow({ where: { id: u.sub } });
    return { dailyLimitMin: p.dailyLimitMin, weeklyReport: p.weeklyReport, hasPin: !!p.pinHash };
  }

  @Patch()
  async update(@CurrentUser() u: AuthUser, @Body() dto: SettingsDto) {
    await this.prisma.parent.update({ where: { id: u.sub }, data: dto });
    return this.get(u);
  }

  @Post('pin')
  async setPin(@CurrentUser() u: AuthUser, @Body() { pin }: PinDto) {
    await this.prisma.parent.update({ where: { id: u.sub }, data: { pinHash: await bcrypt.hash(pin, 10) } });
    return { ok: true };
  }

  @Post('pin/verify')
  async verifyPin(@CurrentUser() u: AuthUser, @Body() { pin }: PinDto) {
    const p = await this.prisma.parent.findUniqueOrThrow({ where: { id: u.sub } });
    if (!p.pinHash || !(await bcrypt.compare(pin, p.pinHash))) throw new UnauthorizedException('Code incorrect.');
    return { ok: true };
  }
}

@Module({ controllers: [SettingsController] })
export class SettingsModule {}
