import { Body, Controller, Get, Module, Put } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminOnly, Public } from '../auth/auth.guard';

class RulesDto {
  @IsOptional() @IsInt() @Min(0) monthlyPrice?: number;
  @IsOptional() @IsInt() @Min(0) yearlyPrice?: number;
  @IsOptional() @IsInt() @Min(0) @Max(50) freeThemes?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) freeSpeakTries?: number;
  @IsOptional() @IsIn(['DAY', 'TOTAL']) speakPeriod?: 'DAY' | 'TOTAL';
  @IsOptional() @IsInt() @Min(0) @Max(60) trialDays?: number;
  @IsOptional() @IsInt() @Min(1) @Max(50) dailyGoalWords?: number;
  @IsOptional() @IsBoolean() payWave?: boolean;
  @IsOptional() @IsBoolean() payOrangeMoney?: boolean;
  @IsOptional() @IsBoolean() payCard?: boolean;
}

/** Tarifs et limites gratuites : lus par l'appli, modifiés depuis l'admin. */
@Controller()
class RulesController {
  constructor(private prisma: PrismaService) {}

  private current() {
    return this.prisma.appRules.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
  }

  @Public() @Get('rules')
  get() { return this.current(); }

  @AdminOnly() @Put('admin/rules')
  async update(@Body() dto: RulesDto) {
    await this.current();
    return this.prisma.appRules.update({ where: { id: 1 }, data: dto });
  }
}

@Module({ controllers: [RulesController] })
export class RulesModule {}
