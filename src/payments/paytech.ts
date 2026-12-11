import { createHash } from 'crypto';

/**
 * Adaptateur PayTech (agrégateur sénégalais : Wave, Orange Money, carte).
 * Tout ce qui dépend de PayTech est dans ce fichier.
 * À vérifier avec la documentation de ton compte PayTech avant la mise en production.
 */
const URL = process.env.PAYTECH_URL ?? 'https://paytech.sn/api/payment/request-payment';

const TARGET: Record<string, string> = { wave: 'Wave', orange_money: 'Orange Money', card: 'Carte Bancaire' };

export const paytechEnabled = () => !!process.env.PAYTECH_API_KEY && !!process.env.PAYTECH_API_SECRET;

export async function requestPayment(p: {
  ref: string; amount: number; label: string; method: string; ipnUrl: string; successUrl: string; cancelUrl: string;
}): Promise<{ token: string; redirectUrl: string }> {
  const res = await fetch(URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      API_KEY: process.env.PAYTECH_API_KEY!,
      API_SECRET: process.env.PAYTECH_API_SECRET!,
    },
    body: JSON.stringify({
      item_name: p.label,
      item_price: p.amount,
      currency: 'XOF',
      ref_command: p.ref,
      command_name: p.label,
      env: process.env.PAYTECH_ENV ?? 'test',
      ipn_url: p.ipnUrl,
      success_url: p.successUrl,
      cancel_url: p.cancelUrl,
      custom_field: JSON.stringify({ ref: p.ref }),
      target_payment: TARGET[p.method],
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { success?: number; token?: string; redirect_url?: string; redirectUrl?: string; message?: string };
  const redirectUrl = data.redirect_url ?? data.redirectUrl;
  if (!res.ok || data.success !== 1 || !redirectUrl || !data.token) {
    throw new Error(data.message ?? 'PayTech a refusé la demande de paiement.');
  }
  return { token: data.token, redirectUrl };
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** Vérifie qu'une notification (IPN) vient bien de PayTech. */
export function verifyIpn(body: Record<string, unknown>) {
  return paytechEnabled()
    && body.api_key_sha256 === sha256(process.env.PAYTECH_API_KEY!)
    && body.api_secret_sha256 === sha256(process.env.PAYTECH_API_SECRET!);
}
