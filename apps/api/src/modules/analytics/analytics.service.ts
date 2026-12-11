import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { autoBucket, type salesReportQuerySchema } from '@crm/shared';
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
}
