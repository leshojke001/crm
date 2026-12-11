import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { autoBucket, type salesReportQuerySchema, type teamReportQuerySchema } from '@crm/shared';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';

const TZ = sql`(SELECT timezone FROM platform.tenants WHERE id = app.current_tenant_id())`;
const n = (v: unknown) => Number(v ?? 0);
const r2 = (x: number) => Math.round(x * 100) / 100;
/** Local date d (YYYY-MM-DD) 00:00 in the organization's time zone as timestamptz. */
const at = (d: string) => sql`(${d}::timestamp AT TIME ZONE ${TZ})`;
const addDays = (d: string, k: number) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 864e5).toISOString().slice(0, 10);

export interface Totals { orders: number; qty: number; revenue: number; net: number; cost?: number; margin?: number; marginPct?: number | null }

/**
 * Reports. Money in the organization's base currency (documents in other currencies are left out).
 * Sales = shipped orders by the shipment date, less returned quantities; net = without VAT; cost = what the shipped
 * goods cost (lot / serial cost, else the last purchase price) less goods returned to stock — only with catalog.cost.read.
 */
@Injectable()
export class AnalyticsService {
  constructor(private readonly db: DatabaseService) {}

  private async currency() {
    const [t] = (await this.db.tx.execute<{ c: string }>(sql`SELECT base_currency AS c FROM platform.tenants WHERE id = app.current_tenant_id()`)).rows;
    return t!.c;
  }

  /** Lines of shipped orders in [from, to] with their cost: one row per order and variant. */
  private salesLines(currency: string, from: string, to: string) {
    return sql`
      lines AS (
        SELECT o.id AS order_id, o.owner_id, o.company_id, i.variant_id, max(i.name) AS name, max(p.category_id::text)::uuid AS category_id,
               (o.shipped_at AT TIME ZONE ${TZ})::date AS day,
               sum(i.qty - i.qty_returned) AS qty,
               sum(i.line_total * (i.qty - i.qty_returned) / i.qty) AS revenue,
               sum((i.line_total - i.tax_total) * (i.qty - i.qty_returned) / i.qty) AS net
        FROM app.orders o
        JOIN app.order_items i ON i.order_id = o.id AND i.qty > 0
        JOIN app.product_variants v ON v.id = i.variant_id
        JOIN app.products p ON p.id = v.product_id
        WHERE o.status IN ('shipped', 'completed') AND o.currency = ${currency}
          AND o.shipped_at >= ${at(from)} AND o.shipped_at < ${at(addDays(to, 1))}
        GROUP BY o.tenant_id, o.id, i.variant_id
      ),
      cost AS (
        SELECT d.order_id, m.variant_id, sum(-m.qty * coalesce(m.unit_cost, pv.cost_price, 0)) AS cost
        FROM app.stock_movements m
        JOIN app.stock_documents d ON d.id = m.document_id
        JOIN app.product_variants pv ON pv.id = m.variant_id
        WHERE d.kind IN ('shipment', 'return') AND d.order_id IN (SELECT order_id FROM lines)
        GROUP BY d.order_id, m.variant_id
      ),
      x AS (SELECT l.*, coalesce(c.cost, 0) AS cost FROM lines l LEFT JOIN cost c ON c.order_id = l.order_id AND c.variant_id = l.variant_id)`;
  }

  private totals(r: Record<string, unknown>, withCost: boolean): Totals {
    const net = r2(n(r.net));
    const cost = r2(n(r.cost));
    return {
      orders: n(r.orders), qty: n(r.qty), revenue: r2(n(r.revenue)), net,
      ...(withCost && { cost, margin: r2(net - cost), marginPct: net ? Math.round(((net - cost) / net) * 1000) / 10 : null }),
    };
  }

  async sales(q: z.output<typeof salesReportQuerySchema>) {
    const me = currentMember();
    const withCost = me.permissions.has('catalog.cost.read');
    const currency = await this.currency();
    const agg = sql`count(DISTINCT x.order_id) AS orders, coalesce(sum(x.qty), 0) AS qty, coalesce(sum(x.revenue), 0) AS revenue,
                    coalesce(sum(x.net), 0) AS net, coalesce(sum(x.cost), 0) AS cost`;
    const days = Math.round((Date.parse(q.to) - Date.parse(q.from)) / 864e5) + 1;
    const prevFrom = addDays(q.from, -days), prevTo = addDays(q.from, -1);
    const [total] = (await this.db.tx.execute<Record<string, unknown>>(sql`WITH ${this.salesLines(currency, q.from, q.to)} SELECT ${agg} FROM x`)).rows;
    const [prev] = (await this.db.tx.execute<Record<string, unknown>>(sql`WITH ${this.salesLines(currency, prevFrom, prevTo)} SELECT ${agg} FROM x`)).rows;

    let rows: Record<string, unknown>[];
    const bucket = q.bucket ?? autoBucket(q.from, q.to);
    if (q.groupBy === 'period') {
      rows = (await this.db.tx.execute<Record<string, unknown>>(sql`
        WITH ${this.salesLines(currency, q.from, q.to)},
        b AS (SELECT generate_series(date_trunc(${bucket}, ${q.from}::date), date_trunc(${bucket}, ${q.to}::date), ${sql.raw(`interval '1 ${bucket}'`)})::date AS key)
        SELECT to_char(b.key, 'YYYY-MM-DD') AS key, NULL AS label, ${agg}
        FROM b LEFT JOIN x ON date_trunc(${bucket}, x.day)::date = b.key GROUP BY b.key ORDER BY b.key`)).rows;
    } else {
      const dims: Record<string, { key: SQL; label: SQL; join: SQL }> = {
        manager: { key: sql`x.owner_id`, label: sql`u.full_name`,
          join: sql`LEFT JOIN app.members mm ON mm.id = x.owner_id LEFT JOIN platform.users u ON u.id = mm.user_id` },
        company: { key: sql`x.company_id`, label: sql`c.name`, join: sql`LEFT JOIN app.companies c ON c.id = x.company_id` },
        product: { key: sql`x.variant_id`, label: sql`max(x.name) || ' · ' || max(pv.sku)`, join: sql`LEFT JOIN app.product_variants pv ON pv.id = x.variant_id` },
        category: { key: sql`x.category_id`, label: sql`pc.name`, join: sql`LEFT JOIN app.product_categories pc ON pc.id = x.category_id` },
      };
      const d = dims[q.groupBy]!;
      const label = q.groupBy === 'product' ? d.label : sql`max(${d.label})`;
      rows = (await this.db.tx.execute<Record<string, unknown>>(sql`
        WITH ${this.salesLines(currency, q.from, q.to)}
        SELECT ${d.key}::text AS key, ${label} AS label, ${agg}
        FROM x ${d.join} GROUP BY ${d.key} ORDER BY sum(x.revenue) DESC NULLS LAST LIMIT 500`)).rows;
    }
    const t = this.totals(total!, withCost);
    return {
      from: q.from, to: q.to, currency, groupBy: q.groupBy, ...(q.groupBy === 'period' && { bucket }), withCost,
      totals: t, previous: { from: prevFrom, to: prevTo, ...this.totals(prev!, withCost) },
      rows: rows.map((r) => ({
        key: (r.key as string | null) ?? null, label: (r.label as string | null) ?? null, ...this.totals(r, withCost),
        share: t.revenue ? Math.round((n(r.revenue) / t.revenue) * 1000) / 10 : 0,
      })),
    };
  }

  /**
   * KPI of employees: sales (shipped orders they are responsible for), deals, tasks, calls and new clients.
   * Without analytics.team.read a member sees only their own row. Blocks follow the viewer's module permissions.
   */
  async team(q: z.output<typeof teamReportQuerySchema>) {
    const me = currentMember();
    const can = (p: string) => me.permissions.has(p);
    const all = can('analytics.team.read');
    const currency = await this.currency();
    const from = at(q.from), to = at(addDays(q.to, 1));
    const who = all ? sql`true` : sql`m.id = ${me.id}`;
    const members = (await this.db.tx.execute<{ id: string; name: string; status: string }>(sql`
      SELECT m.id, u.full_name AS name, m.status FROM app.members m JOIN platform.users u ON u.id = m.user_id
      WHERE ${who} ORDER BY u.full_name`)).rows;
    const by = async (query: SQL) => new Map((await this.db.tx.execute<Record<string, unknown>>(query)).rows.map((r) => [r.member_id as string, r]));
    const sales = can('sales.order.read') ? await by(sql`
      WITH ${this.salesLines(currency, q.from, q.to)}
      SELECT x.owner_id AS member_id, count(DISTINCT x.order_id) AS orders, sum(x.revenue) AS revenue, sum(x.net) AS net, sum(x.cost) AS cost
      FROM x WHERE x.owner_id IS NOT NULL GROUP BY x.owner_id`) : null;
    const deals = can('crm.deal.read') ? await by(sql`
      SELECT owner_id AS member_id,
             count(*) FILTER (WHERE created_at >= ${from} AND created_at < ${to}) AS created,
             count(*) FILTER (WHERE status = 'won' AND closed_at >= ${from} AND closed_at < ${to}) AS won,
             coalesce(sum(amount) FILTER (WHERE status = 'won' AND closed_at >= ${from} AND closed_at < ${to} AND currency = ${currency}), 0) AS won_amount,
             count(*) FILTER (WHERE status = 'lost' AND closed_at >= ${from} AND closed_at < ${to}) AS lost,
             count(*) FILTER (WHERE status = 'open') AS open
      FROM app.deals WHERE deleted_at IS NULL AND owner_id IS NOT NULL GROUP BY owner_id`) : null;
    const tasks = can('task.task.read') ? await by(sql`
      SELECT assignee_id AS member_id,
             count(*) FILTER (WHERE status = 'done' AND completed_at >= ${from} AND completed_at < ${to}) AS done,
             count(*) FILTER (WHERE status = 'done' AND completed_at >= ${from} AND completed_at < ${to} AND due_at IS NOT NULL AND completed_at <= due_at) AS on_time,
             count(*) FILTER (WHERE status = 'done' AND completed_at >= ${from} AND completed_at < ${to} AND due_at IS NOT NULL) AS with_due,
             count(*) FILTER (WHERE status = 'open' AND due_at < now()) AS overdue
      FROM app.tasks WHERE assignee_id IS NOT NULL GROUP BY assignee_id`) : null;
    const calls = can('crm.client.read') ? await by(sql`
      SELECT member_id,
             count(*) FILTER (WHERE direction = 'out') AS outgoing,
             count(*) FILTER (WHERE direction = 'in' AND status = 'answered') AS answered,
             count(*) FILTER (WHERE direction = 'in' AND status IN ('missed', 'no_answer')) AS missed,
             coalesce(sum(talk_sec), 0) AS talk_sec
      FROM app.calls WHERE member_id IS NOT NULL AND started_at >= ${from} AND started_at < ${to} GROUP BY member_id`) : null;
    const clients = can('crm.client.read') ? await by(sql`
      SELECT created_by AS member_id, count(*) AS created FROM (
        SELECT created_by FROM app.companies WHERE created_at >= ${from} AND created_at < ${to} AND deleted_at IS NULL
        UNION ALL SELECT created_by FROM app.contacts WHERE created_at >= ${from} AND created_at < ${to} AND deleted_at IS NULL
      ) c WHERE created_by IS NOT NULL GROUP BY created_by`) : null;
    const withCost = can('catalog.cost.read');
    const rows = members
      .map((m) => {
        const s = sales?.get(m.id), d = deals?.get(m.id), t = tasks?.get(m.id), c = calls?.get(m.id), cl = clients?.get(m.id);
        const won = n(d?.won), lost = n(d?.lost);
        return {
          memberId: m.id, name: m.name, active: m.status === 'active',
          ...(sales && { sales: { orders: n(s?.orders), revenue: r2(n(s?.revenue)), ...(withCost && { margin: r2(n(s?.net) - n(s?.cost)) }) } }),
          ...(deals && { deals: { created: n(d?.created), won, wonAmount: r2(n(d?.won_amount)), lost, open: n(d?.open), winRate: won + lost ? Math.round((won / (won + lost)) * 1000) / 10 : null } }),
          ...(tasks && { tasks: { done: n(t?.done), overdue: n(t?.overdue), onTimePct: n(t?.with_due) ? Math.round((n(t?.on_time) / n(t?.with_due)) * 1000) / 10 : null } }),
          ...(calls && { calls: { outgoing: n(c?.outgoing), answered: n(c?.answered), missed: n(c?.missed), talkMin: Math.round(n(c?.talk_sec) / 60) } }),
          ...(clients && { newClients: n(cl?.created) }),
        };
      })
      // former employees only when they did something in the period
      .filter((r) => r.active || [r.sales?.orders, r.deals?.created, r.deals?.won, r.tasks?.done, r.calls?.outgoing, r.calls?.answered, r.newClients].some((v) => v));
    return { from: q.from, to: q.to, currency, all, withCost, rows };
  }
}
