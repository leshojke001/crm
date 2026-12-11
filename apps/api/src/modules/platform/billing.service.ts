import { Injectable } from '@nestjs/common';
import { and, asc, count, eq } from 'drizzle-orm';
import { FEATURE_CODES, type Feature } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { members, plans, subscriptions } from '../../db/schema';
import { Errors } from '../../common/errors';

export const planColumns = {
  id: plans.id, code: plans.code, name: plans.name, description: plans.description, currency: plans.currency,
  priceMonth: plans.priceMonth, priceYear: plans.priceYear, features: plans.features, maxMembers: plans.maxMembers,
  trialDays: plans.trialDays, isPublic: plans.isPublic, isActive: plans.isActive, isDefault: plans.isDefault, sort: plans.sort,
};

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** The organization's side of plans: what it has, what it may choose, and the limits of its plan. */
@Injectable()
export class BillingService {
  constructor(private readonly db: DatabaseService) {}

  async subscriptionOf(tenantId: string) {
    const [row] = await this.db.tx
      .select({ status: subscriptions.status, period: subscriptions.period, paidUntil: subscriptions.paidUntil, plan: planColumns })
      .from(subscriptions).innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(eq(subscriptions.tenantId, tenantId));
    return row ?? null;
  }

  /** What "Plan and billing" shows to an organization. */
  async overview(tenantId: string) {
    const subscription = await this.subscriptionOf(tenantId);
    const available = await this.db.tx.select(planColumns).from(plans)
      .where(and(eq(plans.isPublic, true), eq(plans.isActive, true))).orderBy(asc(plans.sort), asc(plans.priceMonth));
    const [{ n } = { n: 0 }] = await this.db.tx.select({ n: count() }).from(members).where(and(eq(members.tenantId, tenantId), eq(members.status, 'active')));
    const features: Feature[] = subscription ? subscription.plan.features.filter((f): f is Feature => (FEATURE_CODES as string[]).includes(f)) : FEATURE_CODES;
    return { subscription, plans: available, usage: { members: n, maxMembers: subscription?.plan.maxMembers ?? null }, features };
  }

  /** A new organization starts on the default plan (with its trial), if the platform owner has set one. */
  async startDefault(tenantId: string) {
    const [plan] = await this.db.tx.select({ id: plans.id, trialDays: plans.trialDays }).from(plans)
      .where(and(eq(plans.isDefault, true), eq(plans.isActive, true)));
    if (!plan) return;
    const trial = plan.trialDays > 0;
    await this.db.tx.insert(subscriptions).values({
      tenantId, planId: plan.id, status: trial ? 'trial' : 'active', period: 'month',
      paidUntil: trial ? isoDay(new Date(Date.now() + (plan.trialDays - 1) * 86400_000)) : null,
    });
  }

  /** Refuses to add an active employee beyond the plan's limit. */
  async assertMemberCapacity(tenantId: string) {
    const sub = await this.subscriptionOf(tenantId);
    const max = sub?.plan.maxMembers;
    if (!max) return;
    const [{ n } = { n: 0 }] = await this.db.tx.select({ n: count() }).from(members).where(and(eq(members.tenantId, tenantId), eq(members.status, 'active')));
    if (n >= max) throw Errors.conflict('plan_member_limit');
  }
}
