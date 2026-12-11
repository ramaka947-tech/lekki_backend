import type { PrismaService } from '../prisma/prisma.service';
import { lastDays, today } from '../common/dates';

/** Masquage des données personnelles dans les listes (l'affichage complet est réservé à la fiche, journalisée). */
export function maskEmail(email: string) {
  const [user, domain] = email.split('@');
  if (!domain) return '***';
  return `${user.slice(0, 2)}${'*'.repeat(Math.max(2, user.length - 2))}@${domain}`;
}
export function maskPhone(phone: string | null) {
  if (!phone) return null;
  const d = phone.replace(/\s+/g, '');
  return d.length <= 4 ? '****' : `${d.slice(0, 2)} *** ** ${d.slice(-2)}`;
}

export type SubStatus = 'active' | 'trial' | 'expired' | 'none';
export function subStatus(sub: { status: string; expiresAt: Date | null } | null | undefined): SubStatus {
  if (!sub) return 'none';
  if (sub.expiresAt && sub.expiresAt <= new Date()) return 'expired';
  if (sub.status === 'trial') return 'trial';
  if (sub.status === 'active') return 'active';
  return 'expired';
}

const daysSince = (day: string | null) => (day ? Math.round((Date.parse(today()) - Date.parse(day)) / 86400000) : null);

export type ChildState = 'progressing' | 'regular' | 'struggling' | 'inactive' | 'new';

/** Indicateurs d'un ensemble d'enfants, calculés depuis la base (aucune valeur inventée). */
export async function childMetrics(prisma: PrismaService, childIds: string[]) {
  if (!childIds.length) return new Map<string, ReturnType<typeof empty>>();
  const since14 = new Date(Date.now() - 14 * 86400000);
  const week = lastDays(7);
  const [themes, lessons, words, days, events, oral] = await Promise.all([
    prisma.theme.findMany({ where: { published: true }, orderBy: { order: 'asc' }, include: { level: true, _count: { select: { words: true } } } }),
    prisma.lessonDone.findMany({ where: { childId: { in: childIds } } }),
    prisma.wordStat.findMany({ where: { childId: { in: childIds } } }),
    prisma.dailyActivity.findMany({ where: { childId: { in: childIds } } }),
    prisma.learningEvent.findMany({ where: { childId: { in: childIds }, createdAt: { gte: since14 }, type: { in: ['quiz', 'spell', 'learn'] } }, select: { childId: true, correct: true, type: true } }),
    prisma.oralSession.findMany({ where: { childId: { in: childIds } }, select: { childId: true, kind: true, score: true } }),
  ]);
  const playable = themes.filter((t) => t._count.words > 0);
  const out = new Map<string, ReturnType<typeof empty>>();
  for (const id of childIds) out.set(id, empty());

  for (const l of lessons) { const m = out.get(l.childId)!; m.lessons += l.count; m.themesDone.add(l.themeId); }
  for (const w of words) {
    const m = out.get(w.childId)!;
    if (w.correct > 0) m.wordsLearned++;
    m.correct += w.correct; m.wrong += w.wrong;
    if (w.wrong >= 2 && w.wrong >= w.correct) m.hardWords++;
  }
  for (const d of days) {
    const m = out.get(d.childId)!;
    m.minutes += d.minutes;
    if (week.includes(d.day)) m.minutesWeek += d.minutes;
  }
  for (const e of events) {
    const m = out.get(e.childId)!;
    if (e.type === 'learn') continue;
    m.recentAnswers++;
    if (e.correct) m.recentCorrect++;
  }
  for (const o of oral) {
    const m = out.get(o.childId)!;
    m.oralSessions++;
    if (o.score !== null) { m.oralScoreSum += o.score; m.oralScored++; }
  }
  for (const [, m] of out) {
    const total = m.correct + m.wrong;
    m.quizRate = total ? Math.round((m.correct / total) * 100) : null;
    m.recentRate = m.recentAnswers ? Math.round((m.recentCorrect / m.recentAnswers) * 100) : null;
    m.oralScore = m.oralScored ? Math.round(m.oralScoreSum / m.oralScored) : null;
    m.progress = playable.length ? Math.round((playable.filter((t) => m.themesDone.has(t.id)).length / playable.length) * 100) : 0;
    const current = playable.find((t) => !m.themesDone.has(t.id)) ?? playable[playable.length - 1];
    m.level = current?.level?.name ?? 'Niveau 1';
    m.currentTheme = current?.titleFr ?? null;
  }
  return out;

  function empty() {
    return {
      lessons: 0, themesDone: new Set<string>(), wordsLearned: 0, correct: 0, wrong: 0, hardWords: 0,
      minutes: 0, minutesWeek: 0, recentAnswers: 0, recentCorrect: 0, oralSessions: 0, oralScoreSum: 0, oralScored: 0,
      quizRate: null as number | null, recentRate: null as number | null, oralScore: null as number | null,
      progress: 0, level: 'Niveau 1', currentTheme: null as string | null,
    };
  }
}

/** Classe un enfant : progresse, régulier, en difficulté, inactif ou nouveau. */
export function childState(lastActiveDay: string | null, m: { recentRate: number | null; recentAnswers: number; hardWords: number; lessons: number }): ChildState {
  const since = daysSince(lastActiveDay);
  if (since === null) return 'new';
  if (since >= 7) return 'inactive';
  if ((m.recentRate !== null && m.recentAnswers >= 8 && m.recentRate < 60) || m.hardWords >= 4) return 'struggling';
  if (m.recentRate !== null && m.recentRate >= 75) return 'progressing';
  return 'regular';
}

export { daysSince };
