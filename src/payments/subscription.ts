import type { Subscription } from '@prisma/client';

/** Accès complet : essai gratuit en cours ou abonnement payé non expiré. */
export function isPremium(sub: Subscription | null | undefined) {
  return !!sub && sub.status !== 'expired' && (!sub.expiresAt || sub.expiresAt > new Date());
}

export function addPlan(from: Date, plan: string) {
  const d = new Date(from);
  if (plan === 'yearly') d.setFullYear(d.getFullYear() + 1);
  else d.setMonth(d.getMonth() + 1);
  return d;
}
