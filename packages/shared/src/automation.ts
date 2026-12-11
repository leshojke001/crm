import { z } from 'zod';
import { nonEmpty, updateOf } from './schemas';

// ---------------------------------------------------------------------------
// Automation rules: "when <event> happens [and conditions hold] → create a task".
// ---------------------------------------------------------------------------
export const AUTOMATION_EVENTS = [
  'deal.created', 'deal.moved', 'deal.won', 'deal.lost',
  'company.created', 'contact.created',
  'order.created', 'order.confirmed', 'order.shipped', 'order.completed', 'order.canceled', 'order.returned',
  'invoice.created', 'payment.received',
  'shipment.status_changed',
  'call.missed', 'call.completed',
] as const;
export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];
export const isAutomationEvent = (e: string): e is AutomationEvent => (AUTOMATION_EVENTS as readonly string[]).includes(e);

/** Conditions that make sense for an event (the UI shows only these; the API ignores the rest). */
export function automationConditions(event: string): ('pipelineId' | 'stageId' | 'minAmount' | 'shipmentStatus')[] {
  if (event.startsWith('deal.')) return ['pipelineId', 'stageId', 'minAmount'];
  if (event.startsWith('order.') || event === 'invoice.created' || event === 'payment.received') return ['minAmount'];
  if (event === 'shipment.status_changed') return ['shipmentStatus'];
  return [];
}

export const AUTOMATION_ASSIGNEES = ['owner', 'actor', 'member'] as const;
/** Placeholders in the task title and description. */
export const AUTOMATION_PLACEHOLDERS = ['{{name}}', '{{client}}', '{{amount}}', '{{phone}}', '{{status}}'] as const;

const ruleBase = {
  name: z.string().trim().min(1).max(200),
  event: z.enum(AUTOMATION_EVENTS),
  conditions: z.object({
    pipelineId: z.string().uuid().nullish(),
    stageId: z.string().uuid().nullish(),
    minAmount: z.number().min(0).max(1e12).nullish(),
    shipmentStatus: z.enum(['created', 'in_transit', 'arrived', 'delivered', 'returning', 'returned', 'canceled']).nullish(),
  }).default({}),
  title: z.string().trim().min(1).max(300),
  description: z.string().trim().max(2000).nullish(),
  assignee: z.enum(AUTOMATION_ASSIGNEES).default('owner'),
  memberId: z.string().uuid().nullish(),
  dueInHours: z.number().int().min(0).max(8760).nullish(),
  priority: z.number().int().min(1).max(3).default(2),
  isActive: z.boolean().default(true),
};

const memberRequired = (v: { assignee?: string; memberId?: string | null }) => v.assignee !== 'member' || !!v.memberId;
export const createAutomationRuleSchema = z.object(ruleBase).refine(memberRequired, { message: 'field_required', path: ['memberId'] });
/** The API checks the employee against the stored rule too. */
export const updateAutomationRuleSchema = updateOf(z.object(ruleBase)).refine(nonEmpty, 'empty_update');
