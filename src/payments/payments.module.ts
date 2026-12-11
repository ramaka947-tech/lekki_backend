import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post } from '@nestjs/common';
import { IsIn } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUser, Public, type AuthUser } from '../auth/auth.guard';
import { addPlan, isPremium } from './subscription';
import { paytechEnabled, requestPayment, verifyIpn } from './paytech';

class CheckoutDto {
  @IsIn(['monthly', 'yearly']) plan: 'monthly' | 'yearly';
  @IsIn(['wave', 'orange_money', 'card']) method: 'wave' | 'orange_money' | 'card';
}

@Injectable()
export class PaymentsService {
  constructor(private prisma: PrismaService) {}

  async status(parentId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { parentId } });
    const premium = isPremium(sub);
    return {
      premium,
      status: sub ? (premium ? sub.status : 'expired') : 'none',
      plan: sub?.plan ?? null,
      expiresAt: sub?.expiresAt ?? null,
      testMode: !paytechEnabled(),
    };
  }

  async checkout(parentId: string, { plan, method }: CheckoutDto) {
    const rules = await this.prisma.appRules.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
    const enabled = { wave: rules.payWave, orange_money: rules.payOrangeMoney, card: rules.payCard }[method];
    if (!enabled) throw new BadRequestException('Ce moyen de paiement est désactivé.');
    const amount = plan === 'yearly' ? rules.yearlyPrice : rules.monthlyPrice;
    if (amount <= 0) throw new BadRequestException("Le prix n'est pas encore fixé dans l'admin.");

    const payment = await this.prisma.payment.create({ data: { parentId, plan, method, amount } });
    const front = process.env.FRONTEND_URL ?? 'http://localhost:5173';

    if (!paytechEnabled()) {
      // Mode test : pas de clés PayTech, on simule le paiement.
      return { paymentId: payment.id, redirectUrl: `${front}/parents/paiement-test?ref=${payment.id}`, testMode: true };
    }
    const api = process.env.PUBLIC_API_URL ?? 'http://localhost:3000/api';
    const { token, redirectUrl } = await requestPayment({
      ref: payment.id, amount, method,
      label: plan === 'yearly' ? 'Lekki, abonnement annuel' : 'Lekki, abonnement mensuel',
      ipnUrl: `${api}/payments/ipn`,
      successUrl: `${front}/parents/paiement-ok`,
      cancelUrl: `${front}/parents/abonnement`,
    });
    await this.prisma.payment.update({ where: { id: payment.id }, data: { providerToken: token } });
    return { paymentId: payment.id, redirectUrl, testMode: false };
  }

  /** Paiement confirmé : on prolonge l'abonnement à partir de sa date de fin actuelle. */
  async markPaid(paymentId: string) {
    const pay = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!pay) throw new NotFoundException();
    if (pay.status === 'paid') return pay;
    const sub = await this.prisma.subscription.findUnique({ where: { parentId: pay.parentId } });
    const start = sub?.expiresAt && sub.expiresAt > new Date() && sub.status === 'active' ? sub.expiresAt : new Date();
    const expiresAt = addPlan(start, pay.plan);
    await this.prisma.$transaction([
      this.prisma.payment.update({ where: { id: pay.id }, data: { status: 'paid', paidAt: new Date() } }),
      this.prisma.subscription.upsert({
        where: { parentId: pay.parentId },
        create: { parentId: pay.parentId, plan: pay.plan, status: 'active', expiresAt },
        update: { plan: pay.plan, status: 'active', expiresAt },
      }),
    ]);
    return { ...pay, status: 'paid' };
  }
}

@Controller()
class PaymentsController {
  constructor(private payments: PaymentsService, private prisma: PrismaService) {}

  @Get('subscription')
  status(@CurrentUser() u: AuthUser) { return this.payments.status(u.sub); }

  @Post('payments/checkout')
  checkout(@CurrentUser() u: AuthUser, @Body() dto: CheckoutDto) { return this.payments.checkout(u.sub, dto); }

  /** Notification de PayTech après un paiement. */
  @Public() @Post('payments/ipn') @HttpCode(200)
  async ipn(@Body() body: Record<string, unknown>) {
    if (!verifyIpn(body)) throw new ForbiddenException();
    const ref = String(body.ref_command ?? '');
    if (body.type_event === 'sale_complete' && ref) await this.payments.markPaid(ref);
    else if (ref) await this.prisma.payment.updateMany({ where: { id: ref, status: 'pending' }, data: { status: 'failed' } });
    return { ok: true };
  }

  /** Mode test uniquement (aucune clé PayTech et hors production). */
  @Post('payments/:id/test-confirm')
  async testConfirm(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    if (paytechEnabled() || process.env.NODE_ENV === 'production') throw new ForbiddenException();
    const pay = await this.prisma.payment.findFirst({ where: { id, parentId: u.sub } });
    if (!pay) throw new NotFoundException();
    await this.payments.markPaid(id);
    return this.payments.status(u.sub);
  }
}

@Module({ controllers: [PaymentsController], providers: [PaymentsService], exports: [PaymentsService] })
export class PaymentsModule {}
