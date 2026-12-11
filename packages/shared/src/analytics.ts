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
