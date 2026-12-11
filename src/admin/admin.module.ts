import { BadRequestException, Body, Controller, Get, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { IsIn, IsInt, Max, Min } from 'class-validator';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { AdminOnly, CurrentUser, type AuthUser } from '../auth/auth.guard';
import { lastDays, today } from '../common/dates';
import { childMetrics, childState, daysSince, maskEmail, maskPhone, subStatus, type ChildState } from './metrics';
import { PedagogyController, MediaController, PublicMediaController } from './pedagogy.controller';

type Period = 'day' | 'week' | 'month' | 'year';

/** Découpe le temps en intervalles pour les graphiques (jour : 30 j, semaine : 12 sem., mois : 12 mois, année : 5 ans). */
function buckets(period: Period) {
  const now = new Date();
  const out: { label: string; from: Date; to: Date }[] = [];
  const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (period === 'day') {
    for (let i = 29; i >= 0; i--) {
      const from = startOfDay(new Date(now.getTime() - i * 86400000));
      out.push({ label: from.toISOString().slice(5, 10).split('-').reverse().join('/'), from, to: new Date(from.getTime() + 86400000) });
    }
  } else if (period === 'week') {
    const monday = startOfDay(new Date(now.getTime() - ((now.getUTCDay() + 6) % 7) * 86400000));
    for (let i = 11; i >= 0; i--) {
      const from = new Date(monday.getTime() - i * 7 * 86400000);
      out.push({ label: `Sem. ${from.toISOString().slice(5, 10).split('-').reverse().join('/')}`, from, to: new Date(from.getTime() + 7 * 86400000) });
    }
  } else if (period === 'month') {
    for (let i = 11; i >= 0; i--) {
      const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i + 1, 1));
      out.push({ label: from.toLocaleDateString('fr-FR', { month: 'short', year: '2-digit', timeZone: 'UTC' }), from, to });
    }
  } else {
    for (let i = 4; i >= 0; i--) {
      const y = now.getUTCFullYear() - i;
      out.push({ label: String(y), from: new Date(Date.UTC(y, 0, 1)), to: new Date(Date.UTC(y + 1, 0, 1)) });
    }
  }
  return out;
}
const inBucket = (d: Date | null, b: { from: Date; to: Date }) => !!d && d >= b.from && d < b.to;

class StatusDto { @IsIn(['active', 'suspended']) status: 'active' | 'suspended'; }
class TrialDto { @IsInt() @Min(1) @Max(90) days: number; }

@Injectable()
export class AdminLogService {
  constructor(private prisma: PrismaService) {}
  log(adminId: string, action: string, target?: string) {
    return this.prisma.adminLog.create({ data: { adminId, action, target } }).catch(() => null);
  }
}

@AdminOnly()
@Controller('admin')
class AdminController {
  constructor(private prisma: PrismaService, private logs: AdminLogService) {}

  /* ---------------- Tableau de bord ---------------- */
  @Get('overview')
  async overview(@Query('period') periodQ?: string) {
    const period: Period = (['day', 'week', 'month', 'year'] as const).includes(periodQ as Period) ? (periodQ as Period) : 'month';
    const p = this.prisma;
    const now = new Date();
    const week = lastDays(7);
    const bs = buckets(period);
    const rangeStart = bs[0].from;

    const [parents, children, subs, paidAgg, lessonsAgg, activeDays, activeEvents, newParents, paidInRange, lessonEvents, recentParents, recentPayments, recentLessons, recentChildren, inactiveKids, failed30] = await Promise.all([
      p.parent.count({ where: { role: 'PARENT' } }),
      p.child.count(),
      p.subscription.findMany({ select: { status: true, expiresAt: true } }),
      p.payment.aggregate({ where: { status: 'paid' }, _sum: { amount: true }, _count: true }),
      p.lessonDone.aggregate({ _sum: { count: true } }),
      p.dailyActivity.findMany({ where: { day: { in: week }, minutes: { gt: 0 } }, select: { childId: true }, distinct: ['childId'] }),
      p.learningEvent.findMany({ where: { createdAt: { gte: new Date(now.getTime() - 7 * 86400000) } }, select: { childId: true }, distinct: ['childId'] }),
      p.parent.findMany({ where: { role: 'PARENT', createdAt: { gte: rangeStart } }, select: { createdAt: true } }),
      p.payment.findMany({ where: { status: 'paid', paidAt: { gte: rangeStart } }, select: { paidAt: true, amount: true } }),
      p.learningEvent.findMany({ where: { type: 'lesson', createdAt: { gte: rangeStart } }, select: { createdAt: true } }),
      p.parent.findMany({ where: { role: 'PARENT' }, orderBy: { createdAt: 'desc' }, take: 8, select: { id: true, email: true, firstName: true, createdAt: true } }),
      p.payment.findMany({ orderBy: { createdAt: 'desc' }, take: 8, include: { parent: { select: { id: true, email: true, firstName: true } } } }),
      p.learningEvent.findMany({ where: { type: 'lesson' }, orderBy: { createdAt: 'desc' }, take: 8, include: { child: { select: { id: true, name: true } } } }),
      p.child.findMany({ orderBy: { createdAt: 'desc' }, take: 8, select: { id: true, name: true, createdAt: true } }),
      p.child.findMany({ where: { OR: [{ lastActiveDay: null }, { lastActiveDay: { lt: lastDays(8)[0] } }] }, orderBy: { lastActiveDay: 'asc' }, take: 6, select: { id: true, name: true, lastActiveDay: true, createdAt: true } }),
      p.payment.findMany({ where: { status: 'failed', createdAt: { gte: new Date(now.getTime() - 30 * 86400000) } }, orderBy: { createdAt: 'desc' }, take: 6, include: { parent: { select: { id: true, email: true } } } }),
    ]);

    const statuses = subs.map(subStatus);
    const active = new Set([...activeDays.map((a) => a.childId), ...activeEvents.map((a) => a.childId)]);
    const trialsEnding = await p.subscription.findMany({
      where: { status: 'trial', expiresAt: { gt: now, lte: new Date(now.getTime() + 3 * 86400000) } },
      include: { parent: { select: { id: true, email: true } } }, take: 6,
    });

    type Act = { at: Date; kind: string; text: string; link?: string };
    const activity: Act[] = [
      ...recentParents.map((r) => ({ at: r.createdAt, kind: 'signup', text: `Nouvelle famille : ${r.firstName ?? maskEmail(r.email)}`, link: `/admin/parents/${r.id}` })),
      ...recentChildren.map((r) => ({ at: r.createdAt, kind: 'child', text: `Nouveau profil enfant : ${r.name}`, link: `/admin/enfants/${r.id}` })),
      ...recentPayments.map((r) => ({
        at: r.paidAt ?? r.createdAt, kind: `payment-${r.status}`,
        text: `${r.status === 'paid' ? 'Paiement reçu' : r.status === 'failed' ? 'Paiement échoué' : 'Paiement en attente'} : ${r.amount.toLocaleString('fr-FR')} FCFA (${r.parent.firstName ?? maskEmail(r.parent.email)})`,
        link: `/admin/parents/${r.parent.id}`,
      })),
      ...recentLessons.map((r) => ({ at: r.createdAt, kind: 'lesson', text: `${r.child.name} a terminé une leçon (${r.themeId})`, link: `/admin/enfants/${r.child.id}` })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 14);

    return {
      period,
      kpis: {
        parents, children, activeChildren: active.size,
        activeSubscriptions: statuses.filter((s) => s === 'active').length,
        trials: statuses.filter((s) => s === 'trial').length,
        revenueCashed: paidAgg._sum.amount ?? 0,
        paidCount: paidAgg._count,
        lessonsCompleted: lessonsAgg._sum.count ?? 0,
      },
      series: bs.map((b) => ({
        label: b.label,
        signups: newParents.filter((x) => inBucket(x.createdAt, b)).length,
        revenue: paidInRange.filter((x) => inBucket(x.paidAt, b)).reduce((a, x) => a + x.amount, 0),
        lessons: lessonEvents.filter((x) => inBucket(x.createdAt, b)).length,
      })),
      activity,
      watch: {
        inactiveChildren: inactiveKids.map((k) => ({ id: k.id, name: k.name, days: daysSince(k.lastActiveDay), neverPlayed: !k.lastActiveDay })),
        failedPayments: failed30.map((f) => ({ id: f.id, parentId: f.parent.id, email: maskEmail(f.parent.email), amount: f.amount, at: f.createdAt })),
        trialsEnding: trialsEnding.map((t) => ({ parentId: t.parent.id, email: maskEmail(t.parent.email), expiresAt: t.expiresAt })),
      },
    };
  }

  /* ---------------- Parents ---------------- */
  @Get('parents')
  async parents(@Query() q: Record<string, string>) {
    const page = Math.max(1, Number(q.page) || 1);
    const size = Math.min(100, Math.max(5, Number(q.size) || 20));
    const search = (q.q ?? '').trim();
    const rows = await this.prisma.parent.findMany({
      where: {
        role: 'PARENT',
        ...(q.status === 'active' || q.status === 'suspended' ? { status: q.status } : {}),
        ...(search ? { OR: [
          { email: { contains: search, mode: 'insensitive' } },
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search.replace(/\s+/g, '') } },
        ] } : {}),
      },
      include: { subscription: true, _count: { select: { children: true } } },
      orderBy: q.sort === 'old' ? { createdAt: 'asc' } : q.sort === 'name' ? { firstName: 'asc' } : { createdAt: 'desc' },
    });
    const mapped = rows.map((r) => ({
      id: r.id,
      name: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
      email: maskEmail(r.email),
      phone: maskPhone(r.phone),
      createdAt: r.createdAt,
      lastLoginAt: r.lastLoginAt,
      children: r._count.children,
      status: r.status,
      subscription: subStatus(r.subscription),
      expiresAt: r.subscription?.expiresAt ?? null,
    })).filter((r) => !q.sub || r.subscription === q.sub);
    return { total: mapped.length, page, size, rows: mapped.slice((page - 1) * size, page * size) };
  }

  @Get('parents/:id')
  async parent(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const r = await this.prisma.parent.findFirst({
      where: { id, role: 'PARENT' },
      include: { subscription: true, children: { orderBy: { createdAt: 'asc' } }, payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!r) throw new NotFoundException();
    await this.logs.log(u.sub, 'Consultation fiche parent', r.id);
    const metrics = await childMetrics(this.prisma, r.children.map((c) => c.id));
    return {
      id: r.id, email: r.email, firstName: r.firstName, lastName: r.lastName, phone: r.phone,
      status: r.status, createdAt: r.createdAt, lastLoginAt: r.lastLoginAt,
      dailyLimitMin: r.dailyLimitMin, weeklyReport: r.weeklyReport,
      subscription: r.subscription ? { status: subStatus(r.subscription), plan: r.subscription.plan, expiresAt: r.subscription.expiresAt, createdAt: r.subscription.createdAt } : null,
      children: r.children.map((c) => {
        const m = metrics.get(c.id)!;
        return { id: c.id, name: c.name, age: c.age, avatar: c.avatar, learnLang: c.learnLang, lastActiveDay: c.lastActiveDay, lessons: m.lessons, wordsLearned: m.wordsLearned, progress: m.progress, state: childState(c.lastActiveDay, m) };
      }),
      payments: r.payments.map((x) => ({ id: x.id, plan: x.plan, method: x.method, amount: x.amount, status: x.status, createdAt: x.createdAt, paidAt: x.paidAt })),
      totalPaid: r.payments.filter((x) => x.status === 'paid').reduce((a, x) => a + x.amount, 0),
    };
  }

  @Patch('parents/:id/status')
  async setStatus(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: StatusDto) {
    const r = await this.prisma.parent.findFirst({ where: { id, role: 'PARENT' } });
    if (!r) throw new NotFoundException();
    await this.prisma.parent.update({ where: { id }, data: { status: dto.status } });
    await this.logs.log(u.sub, dto.status === 'suspended' ? 'Suspension du compte' : 'Réactivation du compte', id);
    return { ok: true, status: dto.status };
  }

  @Post('parents/:id/extend-trial')
  async extendTrial(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: TrialDto) {
    const r = await this.prisma.parent.findFirst({ where: { id, role: 'PARENT' }, include: { subscription: true } });
    if (!r) throw new NotFoundException();
    if (r.subscription && subStatus(r.subscription) === 'active') throw new BadRequestException('Cette famille a déjà un abonnement payé actif.');
    const base = r.subscription?.expiresAt && r.subscription.expiresAt > new Date() ? r.subscription.expiresAt : new Date();
    const expiresAt = new Date(base.getTime() + dto.days * 86400000);
    await this.prisma.subscription.upsert({
      where: { parentId: id },
      create: { parentId: id, plan: 'trial', status: 'trial', expiresAt },
      update: { status: 'trial', plan: 'trial', expiresAt },
    });
    await this.logs.log(u.sub, `Prolongation de l'essai (+${dto.days} j)`, id);
    return { ok: true, expiresAt };
  }

  /* ---------------- Enfants ---------------- */
  @Get('children')
  async children(@Query() q: Record<string, string>) {
    const page = Math.max(1, Number(q.page) || 1);
    const size = Math.min(100, Math.max(5, Number(q.size) || 20));
    const kids = await this.prisma.child.findMany({
      where: {
        ...(q.q ? { name: { contains: q.q.trim(), mode: 'insensitive' } } : {}),
        ...(q.lang === 'fr' || q.lang === 'en' ? { learnLang: q.lang } : {}),
      },
      include: { parent: { select: { id: true, email: true, firstName: true, lastName: true } } },
    });
    const metrics = await childMetrics(this.prisma, kids.map((k) => k.id));
    let rows = kids.map((k) => {
      const m = metrics.get(k.id)!;
      return {
        id: k.id, name: k.name, age: k.age, avatar: k.avatar, learnLang: k.learnLang,
        parent: { id: k.parent.id, name: [k.parent.firstName, k.parent.lastName].filter(Boolean).join(' ') || maskEmail(k.parent.email) },
        level: m.level, progress: m.progress, lessons: m.lessons, wordsLearned: m.wordsLearned,
        quizRate: m.quizRate, minutes: m.minutes, minutesWeek: m.minutesWeek, oralScore: m.oralScore,
        lastActiveDay: k.lastActiveDay, state: childState(k.lastActiveDay, m) as ChildState,
      };
    });
    const counts = { all: rows.length, progressing: 0, regular: 0, struggling: 0, inactive: 0, new: 0 } as Record<string, number>;
    rows.forEach((r) => counts[r.state]++);
    if (q.state) rows = rows.filter((r) => r.state === q.state);
    const sorters: Record<string, (a: typeof rows[0], b: typeof rows[0]) => number> = {
      activity: (a, b) => (b.lastActiveDay ?? '').localeCompare(a.lastActiveDay ?? ''),
      progress: (a, b) => b.progress - a.progress,
      words: (a, b) => b.wordsLearned - a.wordsLearned,
      quiz: (a, b) => (b.quizRate ?? -1) - (a.quizRate ?? -1),
      time: (a, b) => b.minutes - a.minutes,
      name: (a, b) => a.name.localeCompare(b.name),
    };
    rows.sort(sorters[q.sort] ?? sorters.activity);
    return { total: rows.length, counts, page, size, rows: rows.slice((page - 1) * size, page * size) };
  }

  @Get('children/:id')
  async child(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const k = await this.prisma.child.findUnique({
      where: { id },
      include: {
        parent: { select: { id: true, email: true, firstName: true, lastName: true } },
        words: true, lessons: true,
        days: { where: { day: { in: lastDays(30) } } },
        oral: { orderBy: { createdAt: 'desc' }, take: 30 },
        events: { orderBy: { createdAt: 'desc' }, take: 40 },
      },
    });
    if (!k) throw new NotFoundException();
    await this.logs.log(u.sub, 'Consultation fiche enfant', k.id);
    const m = (await childMetrics(this.prisma, [k.id])).get(k.id)!;
    const since30 = new Date(Date.now() - 30 * 86400000);
    const ev30 = await this.prisma.learningEvent.findMany({ where: { childId: k.id, createdAt: { gte: since30 } }, select: { type: true, correct: true, score: true, createdAt: true } });
    const allWords = await this.prisma.word.findMany({ select: { id: true, textFr: true, textEn: true, themeId: true } });
    const wordById = new Map(allWords.map((w) => [w.id, w]));
    const themes = await this.prisma.theme.findMany({ where: { published: true }, orderBy: { order: 'asc' }, include: { _count: { select: { words: true } } } });

    const rate = (xs: { correct: boolean | null }[]) => (xs.length ? Math.round((xs.filter((x) => x.correct).length / xs.length) * 100) : null);
    const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
    const daily = lastDays(30).map((day) => {
      const evs = ev30.filter((e) => e.createdAt.toISOString().slice(0, 10) === day && (e.type === 'quiz' || e.type === 'spell'));
      const orals = k.oral.filter((o) => o.day === day && o.score !== null).map((o) => o.score!);
      return { day: day.slice(5).split('-').reverse().join('/'), minutes: k.days.find((d) => d.day === day)?.minutes ?? 0, success: rate(evs), answers: evs.length, oral: avg(orals) };
    });
    const skill = (types: string[]) => rate(ev30.filter((e) => types.includes(e.type)));
    const oralBy = (kinds: string[]) => avg(k.oral.filter((o) => kinds.includes(o.kind) && o.score !== null).map((o) => o.score!));
    const skills = [
      { key: 'vocabulaire', label: 'Vocabulaire (quiz)', value: skill(['quiz']) },
      { key: 'ecriture', label: 'Écriture (dictée)', value: skill(['spell']) },
      { key: 'lecture', label: 'Lecture à voix haute', value: oralBy(['reading']) },
      { key: 'articulation', label: 'Articulation', value: oralBy(['twister', 'repeat']) },
      { key: 'conversation', label: 'Conversation', value: oralBy(['conversation']) },
    ];
    const EVENT_LABEL: Record<string, string> = { learn: 'Nouveau mot vu', quiz: 'Quiz', spell: 'Dictée', lesson: 'Leçon terminée', oral: 'Exercice oral' };

    return {
      id: k.id, name: k.name, age: k.age, avatar: k.avatar, learnLang: k.learnLang, createdAt: k.createdAt,
      seeds: k.seeds, streak: k.streak, lastActiveDay: k.lastActiveDay, hasCode: !!k.codeHash,
      parent: { id: k.parent.id, name: [k.parent.firstName, k.parent.lastName].filter(Boolean).join(' ') || maskEmail(k.parent.email) },
      state: childState(k.lastActiveDay, m),
      metrics: { level: m.level, currentTheme: m.currentTheme, progress: m.progress, lessons: m.lessons, wordsLearned: m.wordsLearned, quizRate: m.quizRate, recentRate: m.recentRate, minutes: m.minutes, minutesWeek: m.minutesWeek, oralScore: m.oralScore, oralSessions: m.oralSessions, hardWords: m.hardWords },
      daily, skills,
      themes: themes.filter((t) => t._count.words > 0).map((t) => ({ id: t.id, title: t.titleFr, done: (k.lessons.find((l) => l.themeId === t.id)?.count ?? 0) > 0, lessons: k.lessons.find((l) => l.themeId === t.id)?.count ?? 0 })),
      hardWords: k.words.filter((w) => w.wrong >= 2 && w.wrong >= w.correct).sort((a, b) => b.wrong - a.wrong).slice(0, 10)
        .map((w) => ({ id: w.wordId, fr: wordById.get(w.wordId)?.textFr ?? w.wordId, en: wordById.get(w.wordId)?.textEn ?? '', correct: w.correct, wrong: w.wrong })),
      oral: k.oral.map((o) => ({ kind: o.kind, itemId: o.itemId, score: o.score, wpm: o.wpm, fillers: o.fillers, seconds: o.seconds, at: o.createdAt })),
      history: k.events.map((e) => ({
        at: e.createdAt, type: e.type, label: EVENT_LABEL[e.type] ?? e.type,
        detail: e.wordId ? `${wordById.get(e.wordId)?.textFr ?? e.wordId}${e.correct === null ? '' : e.correct ? ' · réussi' : ' · raté'}` : e.themeId ? e.themeId : e.score !== null ? `${e.score} %` : '',
      })),
    };
  }

  /* ---------------- Finances ---------------- */
  @Get('finance')
  async finance(@Query() q: Record<string, string>) {
    const p = this.prisma;
    const page = Math.max(1, Number(q.page) || 1);
    const size = Math.min(100, Math.max(5, Number(q.size) || 20));
    const where = {
      ...(q.status && ['paid', 'pending', 'failed'].includes(q.status) ? { status: q.status } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lt: new Date(new Date(q.to).getTime() + 86400000) } : {}) } } : {}),
    };
    const [rules, paidAll, payments, total, subs, failedCount, pendingCount, months] = await Promise.all([
      p.appRules.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} }),
      p.payment.aggregate({ where: { status: 'paid' }, _sum: { amount: true }, _count: true }),
      p.payment.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * size, take: size, include: { parent: { select: { id: true, email: true, firstName: true, lastName: true } } } }),
      p.payment.count({ where }),
      p.subscription.findMany({ include: { parent: { select: { id: true, email: true, firstName: true, lastName: true } } }, orderBy: { expiresAt: 'asc' } }),
      p.payment.count({ where: { status: 'failed' } }),
      p.payment.count({ where: { status: 'pending' } }),
      p.payment.findMany({ where: { status: 'paid', paidAt: { gte: buckets('month')[0].from } }, select: { paidAt: true, amount: true } }),
    ]);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const activeSubs = subs.filter((s) => subStatus(s) === 'active');
    const trialSubs = subs.filter((s) => subStatus(s) === 'trial');
    const who = (x: { email: string; firstName: string | null; lastName: string | null }) => [x.firstName, x.lastName].filter(Boolean).join(' ') || maskEmail(x.email);
    return {
      cashed: {
        total: paidAll._sum.amount ?? 0,
        count: paidAll._count,
        thisMonth: months.filter((m) => m.paidAt && m.paidAt >= monthStart).reduce((a, m) => a + m.amount, 0),
        monthly: buckets('month').map((b) => ({ label: b.label, revenue: months.filter((m) => inBucket(m.paidAt, b)).reduce((a, m) => a + m.amount, 0) })),
      },
      /** Prévision : PAS de l'argent encaissé. Calculée avec les prix actuels sur les abonnements en cours. */
      forecast: {
        monthlyRecurring: Math.round(activeSubs.reduce((a, s) => a + (s.plan === 'yearly' ? rules.yearlyPrice / 12 : rules.monthlyPrice), 0)),
        renewalsNext30Days: activeSubs.filter((s) => s.expiresAt && s.expiresAt.getTime() - now.getTime() <= 30 * 86400000).length,
        trialsToConvert: trialSubs.length,
        pricesSet: rules.monthlyPrice > 0 && rules.yearlyPrice > 0,
      },
      counts: { active: activeSubs.length, trials: trialSubs.length, failed: failedCount, pending: pendingCount },
      payments: { total, page, size, rows: payments.map((x) => ({ id: x.id, parentId: x.parent.id, parent: who(x.parent), plan: x.plan, method: x.method, amount: x.amount, status: x.status, createdAt: x.createdAt, paidAt: x.paidAt })) },
      activeSubscriptions: activeSubs.map((s) => ({ parentId: s.parent.id, parent: who(s.parent), plan: s.plan, expiresAt: s.expiresAt })),
      trials: trialSubs.map((s) => ({ parentId: s.parent.id, parent: who(s.parent), expiresAt: s.expiresAt })),
    };
  }

  /** Export CSV des paiements (avec les filtres choisis). Journalisé. */
  @Get('finance/export.csv')
  async exportCsv(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>, @Res() res: Response) {
    const where = {
      ...(q.status && ['paid', 'pending', 'failed'].includes(q.status) ? { status: q.status } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lt: new Date(new Date(q.to).getTime() + 86400000) } : {}) } } : {}),
    };
    const rows = await this.prisma.payment.findMany({ where, orderBy: { createdAt: 'desc' }, include: { parent: { select: { email: true, firstName: true, lastName: true } } } });
    await this.logs.log(u.sub, `Export CSV des paiements (${rows.length} lignes)`);
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const STATUS: Record<string, string> = { paid: 'Payé', pending: 'En attente', failed: 'Échoué' };
    const lines = [
      ['Date', 'Date encaissement', 'Famille', 'Email', 'Formule', 'Moyen', 'Montant FCFA', 'Statut', 'Référence'].map(esc).join(';'),
      ...rows.map((r) => [
        r.createdAt.toISOString().slice(0, 10), r.paidAt?.toISOString().slice(0, 10) ?? '',
        [r.parent.firstName, r.parent.lastName].filter(Boolean).join(' '), r.parent.email,
        r.plan === 'yearly' ? 'Annuel' : 'Mensuel', r.method, r.amount, STATUS[r.status] ?? r.status, r.id,
      ].map(esc).join(';')),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="lekki-paiements-${today()}.csv"`);
    res.send('﻿' + lines.join('\r\n')); // BOM : Excel lit bien les accents
  }

  /* ---------------- Journal ---------------- */
  @Get('logs')
  async logsList(@Query('page') pageQ?: string) {
    const page = Math.max(1, Number(pageQ) || 1);
    const [rows, total] = await Promise.all([
      this.prisma.adminLog.findMany({ orderBy: { createdAt: 'desc' }, skip: (page - 1) * 30, take: 30, include: { admin: { select: { email: true } } } }),
      this.prisma.adminLog.count(),
    ]);
    return { total, page, size: 30, rows: rows.map((r) => ({ id: r.id, admin: r.admin.email, action: r.action, target: r.target, at: r.createdAt })) };
  }
}

@Module({ controllers: [AdminController, PedagogyController, MediaController, PublicMediaController], providers: [AdminLogService], exports: [AdminLogService] })
export class AdminModule {}
