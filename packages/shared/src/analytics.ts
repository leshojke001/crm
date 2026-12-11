import { z } from 'zod';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date_invalid');
const range = z.object({ from: isoDate, to: isoDate }).refine((r) => r.from <= r.to, { message: 'period_invalid', path: ['to'] })
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 864e5 <= 366 * 3, { message: 'period_too_long', path: ['to'] });

export const SALES_GROUPS = ['period', 'manager', 'company', 'product', 'category'] as const;
export type SalesGroup = (typeof SALES_GROUPS)[number];
export const BUCKETS = ['day', 'week', 'month'] as const;

/** Sales report: shipped orders by the shipment date, net of returns. */
export const salesReportQuerySchema = z.object({
  from: isoDate, to: isoDate,
  groupBy: z.enum(SALES_GROUPS).default('period'),
  bucket: z.enum(BUCKETS).optional(),               // for groupBy=period; default by the length of the range
}).and(range);

/** Day / week / month for a chart of the range: about 10–60 columns. */
export function autoBucket(from: string, to: string): (typeof BUCKETS)[number] {
  const days = (Date.parse(to) - Date.parse(from)) / 864e5 + 1;
  return days <= 62 ? 'day' : days <= 190 ? 'week' : 'month';
}

/** KPI of employees for a period. */
export const teamReportQuerySchema = z.object({ from: isoDate, to: isoDate }).and(range);

/** Clients for a period: ABC by revenue, RFM, new and returning, lapsed. */
export const clientsReportQuerySchema = z.object({ from: isoDate, to: isoDate }).and(range);
export const CLIENT_SEGMENTS = ['champions', 'loyal', 'new', 'promising', 'at_risk', 'sleeping'] as const;
export type ClientSegment = (typeof CLIENT_SEGMENTS)[number];

/** ABC class by the cumulative share of revenue: A — first 80 %, B — next 15 %, C — the rest. */
export function abcClasses(values: number[]): ('A' | 'B' | 'C')[] {
  const total = values.reduce((s, v) => s + Math.max(v, 0), 0);
  let acc = 0;
  return values.map((v) => {
    const before = acc;
    acc += Math.max(v, 0);
    if (!total) return 'C';
    return before / total < 0.8 ? 'A' : before / total < 0.95 ? 'B' : 'C';
  });
}

/** 1–5 by quantile of v among all values (higher is better; ties share the score). */
export function quintile(v: number, all: number[]): number {
  if (all.length <= 1) return 3;
  const below = all.filter((x) => x < v).length;
  return Math.min(5, Math.floor((below / all.length) * 5) + 1);
}

export function rfmSegment(r: number, f: number, isNew: boolean): ClientSegment {
  if (isNew) return 'new';
  if (r >= 4 && f >= 4) return 'champions';
  if (f >= 4) return r <= 2 ? 'at_risk' : 'loyal';
  if (r >= 4) return 'promising';
  return r <= 2 && f >= 3 ? 'at_risk' : 'sleeping';
}

/** Stock: value, sales speed, days of cover, dead stock. */
export const stockReportQuerySchema = z.object({ from: isoDate, to: isoDate, warehouseId: z.string().uuid().optional() }).and(range);
export const STOCK_STATUSES = ['out', 'low', 'dead', 'ok'] as const;
/** Fewer days of cover than this is "low". */
export const LOW_COVER_DAYS = 14;
