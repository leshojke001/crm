import { z } from 'zod';
import { optText } from './schemas';

// ---------------------------------------------------------------------------
// Webhooks: events an external system can subscribe to. The payload carries the change and, where the record still
// exists, its current state (`object`) as the API returns it.
// ---------------------------------------------------------------------------
export const WEBHOOK_EVENTS = [
  'company.created', 'company.updated', 'company.deleted',
  'contact.created', 'contact.updated', 'contact.deleted',
  'deal.created', 'deal.updated', 'deal.deleted',
  'order.created', 'order.updated', 'order.confirmed', 'order.shipped', 'order.completed', 'order.canceled', 'order.returned',
  'invoice.created', 'invoice.updated', 'invoice.voided',
  'payment.received', 'payment.refunded', 'payment.deleted',
  'product.created', 'product.updated', 'product.deleted',
  'shipment.created', 'shipment.status_changed', 'shipment.canceled',
  'call.completed', 'call.missed',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const WEBHOOK_GROUPS = [...new Set(WEBHOOK_EVENTS.map((e) => e.split('.')[0]!))];

/** 'order.created', 'order.*' or '*'. */
export function webhookMatches(patterns: readonly string[], event: string): boolean {
  return patterns.some((p) => p === '*' || p === event || (p.endsWith('.*') && event.startsWith(p.slice(0, -1))));
}
export const isWebhookEvent = (e: string): e is WebhookEvent => (WEBHOOK_EVENTS as readonly string[]).includes(e);

const pattern = z.string().refine((p) => p === '*' || isWebhookEvent(p) || (p.endsWith('.*') && WEBHOOK_GROUPS.includes(p.slice(0, -2))), 'webhook_event_invalid');
/** http(s), no credentials in the URL. The API also refuses private addresses in production. */
const url = z.string().trim().max(500).regex(/^https?:\/\/[^\s/@]+(\/[^\s]*)?$/i, 'url_invalid');

export const createWebhookSchema = z.object({
  url,
  description: optText(200),
  events: z.array(pattern).min(1).max(50).transform((a) => [...new Set(a)]),
});

export const updateWebhookSchema = z.object({
  url: url.optional(),
  description: optText(200),
  events: z.array(pattern).min(1).max(50).transform((a) => [...new Set(a)]).optional(),
  isActive: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, 'empty_update');

export const webhookDeliveriesQuerySchema = z.object({
  status: z.enum(['pending', 'delivered', 'failed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
