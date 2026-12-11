import { Injectable } from '@nestjs/common';
import { inArray, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { LOW_COVER_DAYS, abcClasses, autoBucket, quintile, rfmSegment, type clientsReportQuerySchema, type stockReportQuerySchema, type salesReportQuerySchema, type teamReportQuerySchema } from '@crm/shared';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import { companies, contacts } from '../../db/schema';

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
        SELECT o.id AS order_id, o.owner_id, o.company_id, o.contact_id, i.variant_id, max(i.name) AS name, max(p.category_id::text)::uuid AS category_id,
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

  /**
   * Clients (a company, or a contact for orders without a company) who bought in the period, ranked by revenue,
   * with ABC class, RFM scores (recency of the last purchase, number of orders, revenue — 1..5 among these clients),
   * a segment, and whether the first purchase ever was in the period. Lapsed: bought before, not in the period.
   */
  async clients(q: z.output<typeof clientsReportQuerySchema>) {
    const currency = await this.currency();
    const client = sql`coalesce('c:' || x.company_id::text, 'p:' || x.contact_id::text)`;
    const rows = (await this.db.tx.execute<Record<string, unknown>>(sql`
      WITH ${this.salesLines(currency, q.from, q.to)},
      per AS (SELECT ${client} AS key, count(DISTINCT x.order_id) AS orders, sum(x.revenue) AS revenue, sum(x.net) AS net
              FROM x WHERE coalesce(x.company_id, x.contact_id) IS NOT NULL GROUP BY 1),
      hist AS (SELECT coalesce('c:' || o.company_id::text, 'p:' || o.contact_id::text) AS key,
                      min(o.shipped_at AT TIME ZONE ${TZ})::date AS first_on, max(o.shipped_at AT TIME ZONE ${TZ})::date AS last_on, count(*) AS orders_ever
               FROM app.orders o WHERE o.status IN ('shipped', 'completed') AND o.shipped_at < ${at(addDays(q.to, 1))}
                 AND coalesce(o.company_id, o.contact_id) IS NOT NULL GROUP BY 1)
      SELECT per.*, hist.first_on, hist.last_on, hist.orders_ever FROM per JOIN hist USING (key) ORDER BY per.revenue DESC`)).rows;
    const lapsed = (await this.db.tx.execute<Record<string, unknown>>(sql`
      SELECT coalesce('c:' || o.company_id::text, 'p:' || o.contact_id::text) AS key, max(o.shipped_at AT TIME ZONE ${TZ})::date AS last_on, count(*) AS orders_ever,
             sum(o.total - o.returned_total) FILTER (WHERE o.currency = ${currency}) AS revenue_ever
      FROM app.orders o WHERE o.status IN ('shipped', 'completed') AND coalesce(o.company_id, o.contact_id) IS NOT NULL
      GROUP BY 1 HAVING max(o.shipped_at) < ${at(q.from)}
      ORDER BY max(o.shipped_at) DESC LIMIT 50`)).rows;
    const lapsedCount = Number((await this.db.tx.execute<{ c: string }>(sql`
      SELECT count(*) AS c FROM (SELECT 1 FROM app.orders o WHERE o.status IN ('shipped', 'completed') AND coalesce(o.company_id, o.contact_id) IS NOT NULL
        GROUP BY coalesce(o.company_id, o.contact_id) HAVING max(o.shipped_at) < ${at(q.from)}) t`)).rows[0]!.c);
    const names = await this.clientNames([...rows, ...lapsed].map((r) => r.key as string));
    const toDay = Date.parse(`${q.to}T00:00:00Z`);
    const recency = rows.map((r) => (toDay - Date.parse(`${r.last_on as string}T00:00:00Z`)) / 864e5);
    const freq = rows.map((r) => n(r.orders)), money = rows.map((r) => n(r.revenue));
    const abc = abcClasses(money);
    const total = money.reduce((a, b) => a + b, 0);
    const out = rows.map((r, i) => {
      const isNew = (r.first_on as string) >= q.from;
      const R = quintile(-recency[i]!, recency.map((x) => -x)), F = quintile(freq[i]!, freq), M = quintile(money[i]!, money);
      return {
        key: r.key as string, ...names.get(r.key as string)!, orders: n(r.orders), revenue: r2(n(r.revenue)), net: r2(n(r.net)),
        avgOrder: n(r.orders) ? r2(n(r.revenue) / n(r.orders)) : 0, share: total ? Math.round((n(r.revenue) / total) * 1000) / 10 : 0,
        firstOn: r.first_on as string, lastOn: r.last_on as string, ordersEver: n(r.orders_ever), daysSinceLast: Math.round(recency[i]!),
        abc: abc[i]!, rfm: { r: R, f: F, m: M }, segment: rfmSegment(R, F, isNew), isNew,
      };
    });
    const count = (k: string, v: unknown) => out.filter((x) => (x as Record<string, unknown>)[k] === v).length;
    const rev = (k: string, v: unknown) => r2(out.filter((x) => (x as Record<string, unknown>)[k] === v).reduce((a, x) => a + x.revenue, 0));
    return {
      from: q.from, to: q.to, currency,
      summary: {
        clients: out.length, revenue: r2(total), new: count('isNew', true), returning: count('isNew', false), newRevenue: rev('isNew', true), lapsed: lapsedCount,
        abc: Object.fromEntries((['A', 'B', 'C'] as const).map((c) => [c, { clients: count('abc', c), revenue: rev('abc', c) }])),
        segments: Object.fromEntries(['champions', 'loyal', 'new', 'promising', 'at_risk', 'sleeping'].map((sg) => [sg, count('segment', sg)])),
      },
      rows: out,
      lapsed: lapsed.map((r) => ({ key: r.key as string, ...names.get(r.key as string)!, lastOn: r.last_on as string, ordersEver: n(r.orders_ever), revenueEver: r2(n(r.revenue_ever)) })),
    };
  }

  private async clientNames(keys: string[]) {
    const ids = (p: string) => [...new Set(keys.filter((k) => k.startsWith(p)).map((k) => k.slice(2)))];
    const co = ids('c:'), ct = ids('p:');
    const out = new Map<string, { type: 'company' | 'contact'; id: string; name: string }>();
    if (co.length) for (const r of await this.db.tx.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, co))) out.set(`c:${r.id}`, { type: 'company', id: r.id, name: r.name });
    if (ct.length) for (const r of await this.db.tx.select({ id: contacts.id, name: sql<string>`coalesce(nullif(trim(coalesce(${contacts.lastName}, '') || ' ' || coalesce(${contacts.firstName}, '')), ''), ${contacts.email}::text, ${contacts.phone})` }).from(contacts).where(inArray(contacts.id, ct))) out.set(`p:${r.id}`, { type: 'contact', id: r.id, name: r.name });
    for (const k of keys) if (!out.has(k)) out.set(k, { type: k.startsWith('c:') ? 'company' : 'contact', id: k.slice(2), name: '—' });
    return out;
  }

  /**
   * Goods in stock now and how fast they sell: units sold in the period (sales less returns), average per day, days of cover,
   * turnover, last sale. Status: out — sold in the period but none left; low — below the minimum or under LOW_COVER_DAYS of
   * cover; dead — in stock but not sold in the period. Value (lot / serial cost, else the last purchase price) only with catalog.cost.read.
   */
  async stock(q: z.output<typeof stockReportQuerySchema>) {
    const withCost = currentMember().permissions.has('catalog.cost.read');
    const wh = (col: SQL) => (q.warehouseId ? sql`${col} = ${q.warehouseId}` : sql`true`);
    const from = at(q.from), to = at(addDays(q.to, 1));
    const days = Math.round((Date.parse(q.to) - Date.parse(q.from)) / 864e5) + 1;
    const rows = (await this.db.tx.execute<Record<string, unknown>>(sql`
      WITH levels AS (
        SELECT variant_id, sum(on_hand) AS on_hand, sum(reserved) AS reserved, sum(min_qty) AS min_qty
        FROM app.stock_levels WHERE ${wh(sql`warehouse_id`)} GROUP BY variant_id
      ), lotval AS (
        SELECT l.variant_id, sum(l.on_hand * lot.unit_cost) AS v, sum(l.on_hand) AS q
        FROM app.stock_lot_levels l JOIN app.inventory_lots lot ON lot.id = l.lot_id
        WHERE lot.unit_cost IS NOT NULL AND ${wh(sql`l.warehouse_id`)} GROUP BY l.variant_id
      ), serval AS (
        SELECT variant_id, sum(unit_cost) AS v, count(*) AS q FROM app.serial_numbers
        WHERE status = 'in_stock' AND unit_cost IS NOT NULL AND ${wh(sql`warehouse_id`)} GROUP BY variant_id
      ), sold AS (
        SELECT variant_id,
               coalesce(sum(-qty) FILTER (WHERE reason IN ('sale', 'return') AND created_at >= ${from} AND created_at < ${to}), 0) AS sold,
               max(created_at) FILTER (WHERE reason = 'sale') AS last_sale
        FROM app.stock_movements WHERE ${wh(sql`warehouse_id`)} GROUP BY variant_id
      )
      SELECT pv.id, p.id AS product_id, p.name, pv.name AS variant_name, pv.sku, u.code AS unit, pc.name AS category,
             coalesce(lv.on_hand, 0) AS on_hand, coalesce(lv.reserved, 0) AS reserved, lv.min_qty,
             coalesce(lotval.v, 0) + coalesce(serval.v, 0)
               + greatest(coalesce(lv.on_hand, 0) - coalesce(lotval.q, 0) - coalesce(serval.q, 0), 0) * coalesce(pv.cost_price, 0) AS value,
             coalesce(sold.sold, 0) AS sold, (sold.last_sale AT TIME ZONE ${TZ})::date AS last_sale
      FROM app.product_variants pv
      JOIN app.products p ON p.id = pv.product_id AND p.kind = 'goods'
      LEFT JOIN app.units u ON u.id = p.unit_id
      LEFT JOIN app.product_categories pc ON pc.id = p.category_id
      LEFT JOIN levels lv ON lv.variant_id = pv.id
      LEFT JOIN lotval ON lotval.variant_id = pv.id
      LEFT JOIN serval ON serval.variant_id = pv.id
      LEFT JOIN sold ON sold.variant_id = pv.id
      WHERE coalesce(lv.on_hand, 0) <> 0 OR coalesce(sold.sold, 0) <> 0
      ORDER BY value DESC, p.name LIMIT 2000`)).rows;
    const out = rows.map((r) => {
      const onHand = n(r.on_hand), sold = n(r.sold), perDay = sold > 0 ? sold / days : 0;
      const cover = perDay > 0 ? Math.round(Math.max(onHand, 0) / perDay) : null;
      const min = r.min_qty === null ? null : n(r.min_qty);
      const status = onHand <= 0 ? (sold > 0 ? 'out' : 'ok')
        : sold <= 0 ? 'dead'
        : (min !== null && onHand <= min) || (cover !== null && cover < LOW_COVER_DAYS) ? 'low' : 'ok';
      return {
        variantId: r.id as string, productId: r.product_id as string, name: r.variant_name ? `${r.name as string} · ${r.variant_name as string}` : (r.name as string),
        sku: r.sku as string, unit: (r.unit as string | null) ?? '', category: (r.category as string | null) ?? null,
        onHand, reserved: n(r.reserved), minQty: min, sold, perDay: Math.round(perDay * 100) / 100, coverDays: cover,
        turnover: onHand > 0 ? Math.round((sold / onHand) * 100) / 100 : null, lastSale: (r.last_sale as string | null) ?? null, status,
        ...(withCost && { value: r2(n(r.value)) }),
      };
    });
    const by = (st: string) => out.filter((x) => x.status === st);
    const value = (xs: typeof out) => (withCost ? r2(xs.reduce((a, x) => a + (x.value ?? 0), 0)) : undefined);
    return {
      from: q.from, to: q.to, days, warehouseId: q.warehouseId ?? null, withCost, lowCoverDays: LOW_COVER_DAYS,
      summary: {
        inStock: out.filter((x) => x.onHand > 0).length, units: out.reduce((a, x) => a + Math.max(x.onHand, 0), 0), value: value(out),
        out: by('out').length, low: by('low').length, dead: by('dead').length, deadValue: value(by('dead')),
      },
      rows: withCost ? out.sort((a, b) => (b.value ?? 0) - (a.value ?? 0)) : out,
    };
  }
}
