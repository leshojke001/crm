import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { DashboardPeriod } from '@crm/shared';
import { currentMember } from '../../common/request-context';
import { scopeCondition } from '../../common/scope';
import { DatabaseService } from '../../db/database.service';
import { companies, contacts, deals } from '../../db/schema';

const TZ = sql`(SELECT timezone FROM platform.tenants WHERE id = app.current_tenant_id())`;
const LOCAL_NOW = sql`(now() AT TIME ZONE ${TZ})`;
/** Start of the period in the organization's time zone, and the bucket of the chart. */
const PERIODS: Record<DashboardPeriod, { start: SQL; bucket: 'day' | 'week' | 'month' }> = {
  today: { start: sql`date_trunc('day', ${LOCAL_NOW})`, bucket: 'day' },
  '7d': { start: sql`date_trunc('day', ${LOCAL_NOW}) - interval '6 days'`, bucket: 'day' },
  '30d': { start: sql`date_trunc('day', ${LOCAL_NOW}) - interval '29 days'`, bucket: 'day' },
  month: { start: sql`date_trunc('month', ${LOCAL_NOW})`, bucket: 'day' },
  quarter: { start: sql`date_trunc('quarter', ${LOCAL_NOW})`, bucket: 'week' },
  year: { start: sql`date_trunc('year', ${LOCAL_NOW})`, bucket: 'month' },
};
const n = (v: unknown) => Number(v ?? 0);
const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * KPI of the home page. Every block is computed only for members who may see that module, and
 * record-level scopes apply (an employee limited to own clients sees their own numbers).
 * Money is counted in the organization's base currency; documents in other currencies are left out.
 */
@Injectable()
export class DashboardService {
  constructor(private readonly db: DatabaseService) {}

  async get(period: DashboardPeriod) {
    const me = currentMember();
    const can = (p: string) => me.permissions.has(p);
    const { start: localStart, bucket } = PERIODS[period];
    // [from, now) and the previous period of the same length, as timestamptz
    const from = sql`((${localStart}) AT TIME ZONE ${TZ})`;
    const prevFrom = sql`(${from} - (now() - ${from}))`;
    const [base] = (await this.db.tx.execute<{ currency: string; from: string }>(sql`
      SELECT base_currency AS currency, ${from} AS from FROM platform.tenants WHERE id = app.current_tenant_id()`)).rows;
    const currency = base!.currency;
    const out: Record<string, unknown> = { period, from: base!.from, currency };

    if (can('sales.order.read')) {
      const sales = sql`o.status <> 'canceled' AND o.currency = ${currency}`;
      const [cur] = (await this.db.tx.execute<Record<string, string>>(sql`
        SELECT count(*) FILTER (WHERE o.ordered_at >= ${from}) AS orders,
               coalesce(sum(o.total - o.returned_total) FILTER (WHERE o.ordered_at >= ${from}), 0) AS revenue,
               count(*) FILTER (WHERE o.ordered_at >= ${prevFrom} AND o.ordered_at < ${from}) AS prev_orders,
               coalesce(sum(o.total - o.returned_total) FILTER (WHERE o.ordered_at >= ${prevFrom} AND o.ordered_at < ${from}), 0) AS prev_revenue
        FROM app.orders o WHERE ${sales} AND o.ordered_at >= ${prevFrom}`)).rows;
      const [open] = (await this.db.tx.execute<Record<string, string>>(sql`
        SELECT count(*) FILTER (WHERE status = 'new') AS new, count(*) FILTER (WHERE status = 'confirmed') AS confirmed,
               count(*) FILTER (WHERE status = 'shipped') AS shipped FROM app.orders`)).rows;
      const series = (await this.db.tx.execute<{ bucket: string; revenue: string; orders: string }>(sql`
        WITH b AS (
          SELECT generate_series(date_trunc(${bucket}, ${localStart}), date_trunc(${bucket}, ${LOCAL_NOW}), ${sql.raw(`interval '1 ${bucket}'`)}) AS bucket
        )
        SELECT to_char(b.bucket, 'YYYY-MM-DD') AS bucket,
               coalesce(sum(o.total - o.returned_total), 0) AS revenue, count(o.id) AS orders
        FROM b LEFT JOIN app.orders o ON ${sales} AND o.ordered_at >= ${from}
          AND date_trunc(${bucket}, o.ordered_at AT TIME ZONE ${TZ}) = b.bucket
        GROUP BY b.bucket ORDER BY b.bucket`)).rows;
      const top = (await this.db.tx.execute<{ name: string; variant_id: string; qty: string; amount: string }>(sql`
        SELECT i.name, i.variant_id, sum(i.qty - i.qty_returned) AS qty, sum(i.line_total * (i.qty - i.qty_returned) / i.qty) AS amount
        FROM app.order_items i JOIN app.orders o ON o.id = i.order_id
        WHERE ${sales} AND o.ordered_at >= ${from} AND i.qty > i.qty_returned
        GROUP BY i.name, i.variant_id ORDER BY amount DESC LIMIT 5`)).rows;
      const orders = n(cur!.orders), revenue = r2(n(cur!.revenue));
      out.sales = {
        orders, revenue, avgOrder: orders ? r2(revenue / orders) : 0, prevOrders: n(cur!.prev_orders), prevRevenue: r2(n(cur!.prev_revenue)),
        open: { new: n(open!.new), confirmed: n(open!.confirmed), shipped: n(open!.shipped) },
        bucket, series: series.map((s) => ({ bucket: s.bucket, revenue: r2(n(s.revenue)), orders: n(s.orders) })),
        top: top.map((x) => ({ name: x.name, variantId: x.variant_id, qty: n(x.qty), amount: r2(n(x.amount)) })),
      };
    }

    if (can('crm.deal.read')) {
      const scope = scopeCondition('crm.deal.read', deals.ownerId) ?? sql`true`;
      const [d] = (await this.db.tx.execute<Record<string, string>>(sql`
        SELECT count(*) FILTER (WHERE status = 'open') AS open_count,
               coalesce(sum(amount) FILTER (WHERE status = 'open' AND currency = ${currency}), 0) AS open_amount,
               count(*) FILTER (WHERE status = 'won' AND closed_at >= ${from}) AS won,
               coalesce(sum(amount) FILTER (WHERE status = 'won' AND closed_at >= ${from} AND currency = ${currency}), 0) AS won_amount,
               count(*) FILTER (WHERE status = 'lost' AND closed_at >= ${from}) AS lost,
               count(*) FILTER (WHERE created_at >= ${from}) AS created
        FROM app.deals WHERE deleted_at IS NULL AND ${scope}`)).rows;
      const won = n(d!.won), lost = n(d!.lost);
      out.deals = {
        open: n(d!.open_count), openAmount: r2(n(d!.open_amount)), won, wonAmount: r2(n(d!.won_amount)), lost, created: n(d!.created),
        winRate: won + lost ? Math.round((won / (won + lost)) * 100) : null,
      };
    }

    if (can('crm.client.read')) {
      const cs = scopeCondition('crm.client.read', companies.ownerId) ?? sql`true`;
      const ps = scopeCondition('crm.client.read', contacts.ownerId) ?? sql`true`;
      const [c] = (await this.db.tx.execute<Record<string, string>>(sql`
        SELECT (SELECT count(*) FROM app.companies WHERE deleted_at IS NULL AND ${cs}) AS companies,
               (SELECT count(*) FROM app.companies WHERE deleted_at IS NULL AND created_at >= ${from} AND ${cs}) AS new_companies,
               (SELECT count(*) FROM app.companies WHERE deleted_at IS NULL AND created_at >= ${prevFrom} AND created_at < ${from} AND ${cs}) AS prev_companies,
               (SELECT count(*) FROM app.contacts WHERE deleted_at IS NULL AND ${ps}) AS contacts,
               (SELECT count(*) FROM app.contacts WHERE deleted_at IS NULL AND created_at >= ${from} AND ${ps}) AS new_contacts`)).rows;
      out.clients = {
        companies: n(c!.companies), newCompanies: n(c!.new_companies), prevNewCompanies: n(c!.prev_companies), contacts: n(c!.contacts), newContacts: n(c!.new_contacts),
      };
    }

    if (can('task.task.read')) {
      const [t] = (await this.db.tx.execute<Record<string, string>>(sql`
        SELECT count(*) FILTER (WHERE status = 'open') AS open,
               count(*) FILTER (WHERE status = 'open' AND due_at < now()) AS overdue,
               count(*) FILTER (WHERE status = 'done' AND completed_at >= ${from}) AS done
        FROM app.tasks WHERE assignee_id = ${me.id}`)).rows;
      out.tasks = { open: n(t!.open), overdue: n(t!.overdue), done: n(t!.done) };
    }

    if (can('finance.invoice.read')) {
      const [f] = (await this.db.tx.execute<Record<string, string>>(sql`
        SELECT coalesce(sum(total - amount_paid) FILTER (WHERE status IN ('issued','partially_paid')), 0) AS receivable,
               count(*) FILTER (WHERE status IN ('issued','partially_paid')) AS unpaid,
               coalesce(sum(total - amount_paid) FILTER (WHERE status IN ('issued','partially_paid') AND due_date < (${LOCAL_NOW})::date), 0) AS overdue_amount,
               count(*) FILTER (WHERE status IN ('issued','partially_paid') AND due_date < (${LOCAL_NOW})::date) AS overdue
        FROM app.invoices WHERE currency = ${currency}`)).rows;
      const [p] = (await this.db.tx.execute<Record<string, string>>(sql`
        SELECT coalesce(sum(amount) FILTER (WHERE direction = 'in'), 0) AS received, coalesce(sum(amount) FILTER (WHERE direction = 'out'), 0) AS refunded
        FROM app.payments WHERE currency = ${currency} AND paid_on >= (${localStart})::date`)).rows;
      out.finance = {
        receivable: r2(n(f!.receivable)), unpaid: n(f!.unpaid), overdueAmount: r2(n(f!.overdue_amount)), overdue: n(f!.overdue),
        received: r2(n(p!.received)), refunded: r2(n(p!.refunded)),
      };
    }

    if (can('inventory.stock.read')) {
      const cost = can('catalog.cost.read');
      const [s] = (await this.db.tx.execute<Record<string, string>>(sql`
        SELECT (SELECT count(*) FROM app.products WHERE deleted_at IS NULL AND is_active) AS products,
               (SELECT count(DISTINCT l.variant_id) FROM app.stock_levels l WHERE l.min_qty IS NOT NULL AND l.on_hand < l.min_qty) AS low,
               (SELECT count(DISTINCT l.variant_id) FROM app.stock_levels l WHERE l.on_hand > 0) AS in_stock,
               (SELECT coalesce(sum(l.on_hand * v.cost_price), 0) FROM app.stock_levels l JOIN app.product_variants v ON v.id = l.variant_id WHERE l.on_hand > 0) AS value,
               (SELECT count(*) FROM app.stock_lot_levels ll JOIN app.inventory_lots lot ON lot.id = ll.lot_id
                 WHERE ll.on_hand > 0 AND lot.expires_on IS NOT NULL AND lot.expires_on < (${LOCAL_NOW})::date + 30) AS expiring`)).rows;
      out.inventory = {
        products: n(s!.products), inStock: n(s!.in_stock), low: n(s!.low), expiring: n(s!.expiring), ...(cost && { value: r2(n(s!.value)) }),
      };
    }

    if (can('team.member.read')) {
      const [m] = (await this.db.tx.execute<Record<string, string>>(sql`SELECT count(*) FILTER (WHERE status = 'active') AS active, count(*) AS total FROM app.members`)).rows;
      out.team = { active: n(m!.active), total: n(m!.total) };
    }
    return out;
  }
}
