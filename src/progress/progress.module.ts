import { Body, Controller, ForbiddenException, Get, Injectable, Module, Param, Post } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUser, type AuthUser } from '../auth/auth.guard';
import { ChildrenModule, ChildrenService } from '../children/children.module';
import { lastDays, today } from '../common/dates';
import { isPremium } from '../payments/subscription';

/** Un événement envoyé par l'appli pendant que l'enfant joue. */
class EventDto {
  @IsIn(['answer', 'lesson', 'speak', 'minute', 'oral']) type: 'answer' | 'lesson' | 'speak' | 'minute' | 'oral';
  @IsOptional() @IsIn(['reading', 'twister', 'speech', 'repeat', 'conversation']) kind?: string;
  @IsOptional() @IsString() itemId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100) score?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(600) wpm?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(500) fillers?: number;
  @IsOptional() @IsInt() @Min(0) @Max(600) seconds?: number;
  @IsOptional() @IsString() wordId?: string;
  @IsOptional() @IsBoolean() correct?: boolean;
  /** Pour une réponse : nouveau mot (learn), quiz ou dictée (spell) */
  @IsOptional() @IsIn(['learn', 'quiz', 'spell']) mode?: 'learn' | 'quiz' | 'spell';
  @IsOptional() @IsString() themeId?: string;
}

@Injectable()
export class ProgressService {
  constructor(private prisma: PrismaService) {}

  /** Progression au même format que le frontend (ChildProgress). */
  async get(childId: string) {
    const child = await this.prisma.child.findUniqueOrThrow({
      where: { id: childId },
      include: {
        words: true, lessons: true,
        days: { where: { day: { in: lastDays(60) } } },
        oral: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    });
    return {
      oral: child.oral.reverse().map((o) => ({ kind: o.kind, itemId: o.itemId, score: o.score, wpm: o.wpm, fillers: o.fillers, seconds: o.seconds, day: o.day })),
      lessonsDone: Object.fromEntries(child.lessons.map((l) => [l.themeId, l.count])),
      words: Object.fromEntries(child.words.map((w) => [w.wordId, { correct: w.correct, wrong: w.wrong, lastSeen: w.lastSeen }])),
      speakByDay: Object.fromEntries(child.days.map((d) => [d.day, d.speakTries])),
      minutesByDay: Object.fromEntries(child.days.map((d) => [d.day, d.minutes])),
      seeds: child.seeds,
      streak: child.streak,
      lastActiveDay: child.lastActiveDay,
    };
  }

  /** Nombre d'essais « Parler » encore disponibles, selon les règles de l'admin et l'abonnement. */
  async speakLeft(childId: string, parentId: string) {
    const [rules, sub] = await Promise.all([
      this.prisma.appRules.findUnique({ where: { id: 1 } }),
      this.prisma.subscription.findUnique({ where: { parentId } }),
    ]);
    if (isPremium(sub)) return Infinity;
    const limit = rules?.freeSpeakTries ?? 3;
    const used = rules?.speakPeriod === 'TOTAL'
      ? (await this.prisma.dailyActivity.aggregate({ where: { childId }, _sum: { speakTries: true } }))._sum.speakTries ?? 0
      : (await this.prisma.dailyActivity.findUnique({ where: { childId_day: { childId, day: today() } } }))?.speakTries ?? 0;
    return Math.max(0, limit - used);
  }

  async record(childId: string, parentId: string, e: EventDto) {
    const day = today();
    const p = this.prisma;
    const child = await p.child.findUniqueOrThrow({ where: { id: childId } });

    // Série de jours consécutifs
    if (e.type !== 'minute' && child.lastActiveDay !== day) {
      const yesterday = lastDays(2)[0];
      await p.child.update({
        where: { id: childId },
        data: { lastActiveDay: day, streak: child.lastActiveDay === yesterday ? child.streak + 1 : 1 },
      });
    }

    switch (e.type) {
      case 'answer': {
        if (!e.wordId) break;
        const good = !!e.correct;
        await p.wordStat.upsert({
          where: { childId_wordId: { childId, wordId: e.wordId } },
          create: { childId, wordId: e.wordId, correct: good ? 1 : 0, wrong: good ? 0 : 1, lastSeen: day },
          update: { correct: { increment: good ? 1 : 0 }, wrong: { increment: good ? 0 : 1 }, lastSeen: day },
        });
        if (good) await p.child.update({ where: { id: childId }, data: { seeds: { increment: 2 } } });
        await p.learningEvent.create({ data: { childId, type: e.mode ?? 'quiz', wordId: e.wordId, correct: good } });
        break;
      }
      case 'lesson': {
        if (!e.themeId) break;
        await p.lessonDone.upsert({
          where: { childId_themeId: { childId, themeId: e.themeId } },
          create: { childId, themeId: e.themeId, count: 1 },
          update: { count: { increment: 1 } },
        });
        await p.child.update({ where: { id: childId }, data: { seeds: { increment: 10 } } });
        await p.learningEvent.create({ data: { childId, type: 'lesson', themeId: e.themeId } });
        break;
      }
      case 'oral': {
        // Une séance « Bien parler » compte comme un essai « Parler ».
        if ((await this.speakLeft(childId, parentId)) <= 0) throw new ForbiddenException('Plus d’essais « Parler » disponibles.');
        await p.$transaction([
          p.oralSession.create({
            data: { childId, day, kind: e.kind ?? 'repeat', itemId: e.itemId ?? '', score: e.score ?? null, wpm: e.wpm ?? null, fillers: e.fillers ?? 0, seconds: e.seconds ?? 0 },
          }),
          p.dailyActivity.upsert({
            where: { childId_day: { childId, day } },
            create: { childId, day, speakTries: 1 },
            update: { speakTries: { increment: 1 } },
          }),
          p.child.update({ where: { id: childId }, data: { seeds: { increment: 5 } } }),
          p.learningEvent.create({ data: { childId, type: 'oral', score: e.score ?? null } }),
        ]);
        break;
      }
      case 'speak': {
        // La limite est vérifiée côté serveur : l'appli ne peut pas la contourner.
        if ((await this.speakLeft(childId, parentId)) <= 0) throw new ForbiddenException('Plus d’essais « Parler » disponibles.');
        await p.dailyActivity.upsert({
          where: { childId_day: { childId, day } },
          create: { childId, day, speakTries: 1 },
          update: { speakTries: { increment: 1 } },
        });
        break;
      }
      case 'minute': {
        await p.dailyActivity.upsert({
          where: { childId_day: { childId, day } },
          create: { childId, day, minutes: 1 },
          update: { minutes: { increment: 1 } },
        });
        break;
      }
    }
    return { ok: true };
  }
}

@Controller('children/:id')
class ProgressController {
  constructor(private progress: ProgressService, private children: ChildrenService) {}

  @Get('progress')
  async get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.children.own(u.sub, id);
    const left = await this.progress.speakLeft(id, u.sub);
    return { ...(await this.progress.get(id)), speakLeft: Number.isFinite(left) ? left : null };
  }

  @Post('events')
  async event(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: EventDto) {
    await this.children.own(u.sub, id);
    return this.progress.record(id, u.sub, dto);
  }
}

@Module({ imports: [ChildrenModule], controllers: [ProgressController], providers: [ProgressService] })
export class ProgressModule {}
