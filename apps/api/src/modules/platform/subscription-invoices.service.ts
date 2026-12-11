import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { platformSettingsSchema, type billingInvoiceQuerySchema, type payBillingInvoiceSchema, type PlatformSettings, type requestBillingInvoiceSchema } from '@crm/shared';
import { ENV, Env } from '../../config/env';
import { DatabaseService } from '../../db/database.service';
import { balanceTransactions, billingInvoices, platformSettings, subscriptions, tenants } from '../../db/schema';
import { Errors } from '../../common/errors';
import { PlatformAdminService } from './platform-admin.service';

const invoiceColumns = {
  id: billingInvoices.id, tenantId: billingInvoices.tenantId, kind: billingInvoices.kind, number: billingInvoices.number, planId: billingInvoices.planId,
  planName: billingInvoices.planName, period: billingInvoices.period, periodFrom: billingInvoices.periodFrom, periodTo: billingInvoices.periodTo,
  amount: billingInvoices.amount, currency: billingInvoices.currency, status: billingInvoices.status, issuedOn: billingInvoices.issuedOn,
  dueOn: billingInvoices.dueOn, paidOn: billingInvoices.paidOn, note: billingInvoices.note, createdAt: billingInvoices.createdAt,
};

/** Organization status that follows its subscription. */
const TENANT_STATUS: Record<string, string> = { trial: 'trial', active: 'active', past_due: 'past_due', canceled: 'suspended' };

/**
 * Manual subscription billing: an invoice for a plan and period is paid by bank transfer, the platform owner marks it
 * paid and the subscription is extended to the end of the invoiced period. Unpaid subscriptions become past due;
 * after the grace period (if set) the organization becomes read-only until it pays.
 */
@Injectable()
export class SubscriptionInvoicesService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SubscriptionInvoicesService.name);
  private timer?: NodeJS.Timeout;

  constructor(@Inject(ENV) private readonly env: Env, private readonly db: DatabaseService, private readonly admins: PlatformAdminService) {}

  onApplicationBootstrap() {
    if (!this.env.WORKER_ENABLED || this.env.NODE_ENV === 'test') return;
    const run = () => void this.db.transaction({ platformAdmin: true }, () => this.checkOverdue()).catch((e: Error) => this.logger.error(e.message));
    this.timer = setInterval(run, 3600_000);
    setTimeout(run, 10_000).unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async settings(): Promise<PlatformSettings> {
    const [row] = await this.db.tx.select({ data: platformSettings.data }).from(platformSettings);
    return platformSettingsSchema.parse({ seller: {}, ...(row?.data as object | undefined) });
  }

  async saveSettings(input: PlatformSettings) {
    await this.db.tx.update(platformSettings).set({ data: input }).where(eq(platformSettings.id, true));
    await this.admins.log('settings.updated', null, { invoiceDueDays: input.invoiceDueDays, graceDays: input.graceDays });
    return this.settings();
  }

  /** Issues an invoice for the plan and period; an older unpaid invoice of the organization is replaced. */
  async issue(tenantId: string, input: z.output<typeof requestBillingInvoiceSchema>, userId: string, byAdmin: boolean) {
    const { rows: [plan] } = await this.db.tx.execute<{ id: string; name: string; currency: string; price: string | null; is_active: boolean; is_public: boolean }>(sql`
      SELECT id, name, currency, CASE WHEN ${input.period} = 'year' THEN price_year ELSE price_month END AS price, is_active, is_public
        FROM platform.plans WHERE id = ${input.planId}`);
    const [sub] = await this.db.tx.select({ planId: subscriptions.planId }).from(subscriptions).where(eq(subscriptions.tenantId, tenantId));
    if (!plan || !plan.is_active || (!byAdmin && !plan.is_public && sub?.planId !== plan.id)) throw Errors.notFound('plan_not_found');
    if (plan.price === null) throw Errors.badRequest('plan_no_yearly_price');
    if (Number(plan.price) <= 0) throw Errors.badRequest('plan_is_free');
    const { invoiceDueDays } = await this.settings();
    await this.cancelOpen(tenantId, 'subscription');
    const step = input.period === 'year' ? sql`interval '1 year'` : sql`interval '1 month'`;
    const { rows: [row] } = await this.db.tx.execute<{ id: string }>(sql`
      WITH s AS (SELECT plan_id, paid_until FROM platform.subscriptions WHERE tenant_id = ${tenantId}),
      p AS (SELECT CASE WHEN (SELECT plan_id FROM s) = ${plan.id}::uuid AND (SELECT paid_until FROM s) >= current_date
                        THEN (SELECT paid_until FROM s) + 1 ELSE current_date END AS d)
      INSERT INTO platform.billing_invoices
        (tenant_id, number, plan_id, plan_name, period, period_from, period_to, amount, currency, due_on, created_by)
      SELECT ${tenantId}, 'AQ-' || to_char(current_date, 'YYYY') || '-' || lpad(nextval('platform.billing_invoice_seq')::text, 5, '0'),
             ${plan.id}, ${plan.name}, ${input.period}, p.d, (p.d + ${step} - interval '1 day')::date, ${plan.price}::numeric, ${plan.currency},
             current_date + ${invoiceDueDays}::int, ${userId}
        FROM p
      RETURNING id`);
    if (byAdmin) await this.admins.log('invoice.issued', tenantId, { invoiceId: row!.id, plan: plan.name, period: input.period });
    return this.get(row!.id);
  }

  private async cancelOpen(tenantId: string, kind: 'subscription' | 'topup') {
    await this.db.tx.update(billingInvoices).set({ status: 'canceled' })
      .where(and(eq(billingInvoices.tenantId, tenantId), eq(billingInvoices.status, 'issued'), eq(billingInvoices.kind, kind)));
  }

  /** An invoice to top up the prepaid balance (paid services such as SMS). */
  async issueTopup(tenantId: string, amount: number, userId: string, byAdmin: boolean) {
    const { invoiceDueDays, minTopup, balanceCurrency } = await this.settings();
    if (!byAdmin && amount < minTopup) throw Errors.badRequest('topup_too_small');
    await this.cancelOpen(tenantId, 'topup');
    const { rows: [row] } = await this.db.tx.execute<{ id: string }>(sql`
      INSERT INTO platform.billing_invoices (tenant_id, kind, number, amount, currency, due_on, created_by)
      VALUES (${tenantId}, 'topup', 'AQ-' || to_char(current_date, 'YYYY') || '-' || lpad(nextval('platform.billing_invoice_seq')::text, 5, '0'),
              ${amount}::numeric, ${balanceCurrency}, current_date + ${invoiceDueDays}::int, ${userId})
      RETURNING id`);
    if (byAdmin) await this.admins.log('invoice.issued', tenantId, { invoiceId: row!.id, topup: amount });
    return this.get(row!.id);
  }

  async get(id: string, tenantId?: string) {
    const [inv] = await this.db.tx.select({ ...invoiceColumns, organization: tenants.name })
      .from(billingInvoices).innerJoin(tenants, eq(tenants.id, billingInvoices.tenantId))
      .where(tenantId ? and(eq(billingInvoices.id, id), eq(billingInvoices.tenantId, tenantId)) : eq(billingInvoices.id, id));
    if (!inv) throw Errors.notFound('billing_invoice_not_found');
    return { ...inv, seller: (await this.settings()).seller };
  }

  listForTenant(tenantId: string) {
    return this.db.tx.select(invoiceColumns).from(billingInvoices).where(eq(billingInvoices.tenantId, tenantId))
      .orderBy(desc(billingInvoices.createdAt)).limit(24);
  }

  async list(q: z.output<typeof billingInvoiceQuerySchema>) {
    const where = [];
    if (q.status) where.push(eq(billingInvoices.status, q.status));
    if (q.organizationId) where.push(eq(billingInvoices.tenantId, q.organizationId));
    return this.db.tx.select({ ...invoiceColumns, organization: tenants.name })
      .from(billingInvoices).innerJoin(tenants, eq(tenants.id, billingInvoices.tenantId))
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(billingInvoices.createdAt)).limit(q.limit);
  }

  async cancel(id: string, tenantId?: string) {
    const inv = await this.get(id, tenantId);
    if (inv.status !== 'issued') throw Errors.conflict('invoice_not_open');
    await this.db.tx.update(billingInvoices).set({ status: 'canceled' }).where(eq(billingInvoices.id, id));
    if (!tenantId) await this.admins.log('invoice.canceled', inv.tenantId, { number: inv.number });
    return this.get(id, tenantId);
  }

  /** Platform owner: the money has arrived. Extends the subscription to the end of the invoiced period. */
  async pay(id: string, input: z.output<typeof payBillingInvoiceSchema>, userId: string) {
    const inv = await this.get(id);
    if (inv.status !== 'issued') throw Errors.conflict('invoice_not_open');
    await this.db.tx.update(billingInvoices).set({ status: 'paid', paidOn: input.paidOn, note: input.note, paidBy: userId }).where(eq(billingInvoices.id, id));
    if (inv.kind === 'topup') {
      await this.db.tx.insert(balanceTransactions).values({ tenantId: inv.tenantId, kind: 'topup', amount: inv.amount, description: inv.number, billingInvoiceId: inv.id, createdBy: userId });
      await this.admins.log('invoice.paid', inv.tenantId, { number: inv.number, amount: inv.amount, paidOn: input.paidOn, topup: true });
      return this.get(id);
    }
    await this.db.tx.execute(sql`
      INSERT INTO platform.subscriptions (tenant_id, plan_id, status, period, paid_until)
      VALUES (${inv.tenantId}, ${inv.planId}, 'active', ${inv.period}, ${inv.periodTo})
      ON CONFLICT (tenant_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active', period = excluded.period,
        paid_until = CASE WHEN platform.subscriptions.plan_id = excluded.plan_id
                          THEN greatest(platform.subscriptions.paid_until, excluded.paid_until) ELSE excluded.paid_until END`);
    await this.syncTenantStatus(inv.tenantId);
    await this.admins.log('invoice.paid', inv.tenantId, { number: inv.number, amount: inv.amount, paidOn: input.paidOn, paidUntil: inv.periodTo });
    return this.get(id);
  }

  /** The organization's status follows its subscription (no subscription: active). */
  async syncTenantStatus(tenantId: string) {
    const [sub] = await this.db.tx.select({ status: subscriptions.status }).from(subscriptions).where(eq(subscriptions.tenantId, tenantId));
    await this.db.tx.update(tenants).set({ status: sub ? TENANT_STATUS[sub.status]! : 'active' }).where(eq(tenants.id, tenantId));
  }

  /** Platform owner: read-only mode on / off by hand. */
  async setTenantStatus(tenantId: string, status: 'active' | 'suspended') {
    const [t] = await this.db.tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
    if (!t) throw Errors.notFound('organization_not_found');
    if (status === 'suspended') await this.db.tx.update(tenants).set({ status }).where(eq(tenants.id, tenantId));
    else await this.syncTenantStatus(tenantId);
    await this.admins.log(status === 'suspended' ? 'organization.suspended' : 'organization.resumed', tenantId, {});
  }

  /**
   * Subscriptions whose paid period has ended become past due; after the grace period (if the platform owner set one)
   * the organization becomes read-only. Runs hourly and on demand from the platform panel. Needs the platform admin context.
   */
  async checkOverdue(manual = false) {
    const due = await this.db.tx.execute<{ tenant_id: string }>(sql`
      UPDATE platform.subscriptions SET status = 'past_due'
       WHERE status IN ('active','trial') AND paid_until < current_date
      RETURNING tenant_id`);
    for (const r of due.rows) {
      await this.syncTenantStatus(r.tenant_id);
      await this.admins.log('subscription.past_due', r.tenant_id, {}, !manual);
    }
    const { graceDays } = await this.settings();
    let suspended: string[] = [];
    if (graceDays !== null) {
      const res = await this.db.tx.execute<{ id: string }>(sql`
        UPDATE platform.tenants t SET status = 'suspended'
          FROM platform.subscriptions s
         WHERE s.tenant_id = t.id AND s.status = 'past_due' AND s.paid_until + ${graceDays}::int < current_date AND t.status = 'past_due'
        RETURNING t.id`);
      suspended = res.rows.map((r) => r.id);
      for (const id of suspended) await this.admins.log('organization.suspended', id, { graceDays }, !manual);
    }
    return { pastDue: due.rows.length, suspended: suspended.length };
  }
}
