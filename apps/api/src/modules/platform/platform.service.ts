import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { createPlanSchema, platformTenantQuerySchema, setSubscriptionSchema, updatePlanSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { adminLog, plans, subscriptions, tenants, users } from '../../db/schema';
import { Errors, pgCode } from '../../common/errors';
import { planColumns } from './billing.service';
import { PlatformAdminService } from './platform-admin.service';
import { SubscriptionInvoicesService } from './subscription-invoices.service';

/** The platform owner's panel: plans and the organizations on them. Runs with the platform admin context. */
@Injectable()
export class PlatformService {
  constructor(private readonly db: DatabaseService, private readonly admins: PlatformAdminService, private readonly invoices: SubscriptionInvoicesService) {}

  listPlans() {
    return this.db.tx.select({ ...planColumns, subscribers: sql<number>`(select count(*)::int from platform.subscriptions s where s.plan_id = ${plans.id})` })
      .from(plans).orderBy(desc(plans.isActive), asc(plans.sort), asc(plans.priceMonth));
  }

  private async getPlan(id: string) {
    const [p] = await this.db.tx.select(planColumns).from(plans).where(eq(plans.id, id));
    if (!p) throw Errors.notFound('plan_not_found');
    return p;
  }

  private async clearOtherDefaults(id: string | null) {
    await this.db.tx.update(plans).set({ isDefault: false }).where(id ? and(eq(plans.isDefault, true), ne(plans.id, id)) : eq(plans.isDefault, true));
  }

  async createPlan(input: z.output<typeof createPlanSchema>) {
    if (input.isDefault && !input.isActive) throw Errors.badRequest('default_plan_inactive');
    if (input.isDefault) await this.clearOtherDefaults(null);
    try {
      const [p] = await this.db.tx.transaction((sp) => sp.insert(plans).values(input).returning(planColumns));
      await this.admins.log('plan.created', null, { planId: p!.id, ...input });
      return p!;
    } catch (e) {
      if (pgCode(e) === '23505') throw Errors.conflict('plan_code_taken');
      throw e;
    }
  }

  async updatePlan(id: string, input: z.output<typeof updatePlanSchema>) {
    const before = await this.getPlan(id);
    const isActive = input.isActive ?? before.isActive;
    const isDefault = input.isDefault ?? (before.isDefault && isActive);
    if (isDefault && !isActive) throw Errors.badRequest('default_plan_inactive');
    if (isDefault && !before.isDefault) await this.clearOtherDefaults(id);
    const [p] = await this.db.tx.update(plans).set({ ...input, isDefault }).where(eq(plans.id, id)).returning(planColumns);
    const changes = Object.fromEntries(Object.entries(input).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((before as Record<string, unknown>)[k])));
    await this.admins.log('plan.updated', null, { planId: id, code: before.code, changes });
    return p!;
  }

  async deletePlan(id: string) {
    const p = await this.getPlan(id);
    const [used] = await this.db.tx.select({ t: subscriptions.tenantId }).from(subscriptions).where(eq(subscriptions.planId, id)).limit(1);
    if (used) throw Errors.conflict('plan_in_use');
    await this.db.tx.delete(plans).where(eq(plans.id, id));
    await this.admins.log('plan.deleted', null, { planId: id, code: p.code });
  }

  async listTenants(q: z.output<typeof platformTenantQuerySchema>) {
    const where = [sql`true`];
    if (q.search) where.push(sql`(t.name ILIKE ${'%' + q.search + '%'} OR t.slug::text ILIKE ${'%' + q.search + '%'}
      OR EXISTS (SELECT 1 FROM app.members m JOIN platform.users u ON u.id = m.user_id WHERE m.tenant_id = t.id AND m.is_owner AND u.email::text ILIKE ${'%' + q.search + '%'}))`);
    if (q.status) where.push(sql`t.status = ${q.status}`);
    const cond = sql.join(where, sql` AND `);
    const rows = await this.db.tx.execute<{
      id: string; name: string; slug: string; status: string; created_at: Date; members: number; owner_email: string | null;
      plan_id: string | null; plan_name: string | null; sub_status: string | null; period: string | null; paid_until: string | null; balance: number;
    }>(sql`
      SELECT t.id, t.name, t.slug::text, t.status, t.created_at,
             (SELECT count(*)::int FROM app.members m WHERE m.tenant_id = t.id AND m.status = 'active') AS members,
             (SELECT u.email::text FROM app.members m JOIN platform.users u ON u.id = m.user_id WHERE m.tenant_id = t.id AND m.is_owner LIMIT 1) AS owner_email,
             p.id AS plan_id, p.name AS plan_name, s.status AS sub_status, s.period, s.paid_until::text,
             coalesce((SELECT b.balance FROM platform.tenant_balances b WHERE b.tenant_id = t.id), 0)::float8 AS balance
        FROM platform.tenants t
        LEFT JOIN platform.subscriptions s ON s.tenant_id = t.id
        LEFT JOIN platform.plans p ON p.id = s.plan_id
       WHERE ${cond}
       ORDER BY t.created_at DESC
       LIMIT ${q.limit} OFFSET ${q.offset}`);
    const [{ total } = { total: 0 }] = (await this.db.tx.execute<{ total: number }>(sql`SELECT count(*)::int AS total FROM platform.tenants t WHERE ${cond}`)).rows;
    return {
      total,
      items: rows.rows.map((r) => ({
        id: r.id, name: r.name, slug: r.slug, status: r.status, createdAt: r.created_at, members: r.members, ownerEmail: r.owner_email, balance: r.balance,
        subscription: r.plan_id ? { planId: r.plan_id, planName: r.plan_name!, status: r.sub_status!, period: r.period!, paidUntil: r.paid_until } : null,
      })),
    };
  }

  private async assertTenant(id: string) {
    const [t] = await this.db.tx.select({ id: tenants.id, name: tenants.name }).from(tenants).where(eq(tenants.id, id));
    if (!t) throw Errors.notFound('organization_not_found');
    return t;
  }

  async setSubscription(tenantId: string, input: z.output<typeof setSubscriptionSchema>) {
    await this.assertTenant(tenantId);
    const plan = await this.getPlan(input.planId);
    const values = { planId: plan.id, status: input.status, period: input.period, paidUntil: input.paidUntil };
    await this.db.tx.insert(subscriptions).values({ tenantId, ...values })
      .onConflictDoUpdate({ target: subscriptions.tenantId, set: values });
    await this.invoices.syncTenantStatus(tenantId);
    await this.admins.log('subscription.set', tenantId, { plan: plan.code, status: input.status, period: input.period, paidUntil: input.paidUntil });
    return { ok: true };
  }

  /** Back to "no plan": the organization gets every feature again. */
  async removeSubscription(tenantId: string) {
    await this.assertTenant(tenantId);
    await this.db.tx.delete(subscriptions).where(eq(subscriptions.tenantId, tenantId));
    await this.invoices.syncTenantStatus(tenantId);
    await this.admins.log('subscription.removed', tenantId, {});
  }

  async log(tenantId?: string) {
    return this.db.tx.select({ id: adminLog.id, at: adminLog.at, action: adminLog.action, details: adminLog.details, tenantId: adminLog.tenantId, admin: users.email })
      .from(adminLog).leftJoin(users, eq(users.id, adminLog.userId))
      .where(tenantId ? eq(adminLog.tenantId, tenantId) : undefined)
      .orderBy(desc(adminLog.at), desc(adminLog.id)).limit(100);
  }
}
