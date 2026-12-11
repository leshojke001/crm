import { z } from 'zod';
import type { PermissionCode } from './permissions';
import { SUPPORTED_CURRENCIES } from './currencies';
import { moneySchema, nonEmpty, updateOf } from './schemas';

/**
 * Paid features that a plan can switch on or off. Everything not listed here (clients, deals, tasks,
 * products, team, roles, structure, audit) is the core and always available.
 * A disabled feature removes its permissions from every member of the organization at request time,
 * so the menu, pages and API close together; the data stays and returns when the feature is enabled.
 */
export const FEATURES = {
  inventory: ['inventory.stock.read', 'inventory.document.post', 'inventory.document.cancel', 'inventory.warehouse.manage'],
  orders: ['sales.order.read', 'sales.order.manage', 'sales.order.ship', 'sales.return.manage'],
  finance: ['finance.invoice.read', 'finance.invoice.manage', 'finance.payment.create', 'finance.payment.delete'],
  b2b: ['catalog.pricelist.manage', 'crm.contract.manage', 'finance.credit.manage'],
  online_payments: ['finance.provider.manage'],
  shop: ['integration.shop.manage'],
  shipping: ['integration.carrier.manage'],
  telephony: ['integration.telephony.manage'],
  webhooks: ['integration.webhook.manage'],
  automation: ['automation.rule.manage'],
  accounting: ['accounting.journal.read', 'accounting.journal.manage', 'accounting.period.manage', 'accounting.vat.manage'],
  analytics: ['analytics.team.read'],
} as const satisfies Record<string, readonly PermissionCode[]>;

export type Feature = keyof typeof FEATURES;
export const FEATURE_CODES = Object.keys(FEATURES) as Feature[];

/** Permissions closed by the given disabled features. */
export function permissionsOfFeatures(disabled: readonly Feature[]): Set<PermissionCode> {
  return new Set(disabled.flatMap((f) => FEATURES[f] as readonly PermissionCode[]));
}

export const SUBSCRIPTION_STATUSES = ['trial', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
export const BILLING_PERIODS = ['month', 'year'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];

const planBase = z.object({
  code: z.string().trim().toLowerCase().min(2).max(40).regex(/^[a-z0-9][a-z0-9_-]*$/, 'code_invalid'),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(''),
  currency: z.enum(SUPPORTED_CURRENCIES).default('UAH'),
  /** Prices are set by the platform owner; 0 = free. */
  priceMonth: moneySchema,
  /** Null: the plan is not sold for a year. */
  priceYear: moneySchema.nullable().default(null),
  features: z.array(z.enum(FEATURE_CODES as [Feature, ...Feature[]])).max(FEATURE_CODES.length).transform((a) => [...new Set(a)]).default([]),
  /** Active employees allowed; null = unlimited. */
  maxMembers: z.number().int().min(1).max(100000).nullable().default(null),
  trialDays: z.number().int().min(0).max(90).default(0),
  /** Shown to organizations in "Plan and billing". */
  isPublic: z.boolean().default(true),
  /** Archived plans keep existing subscriptions but cannot be chosen any more. */
  isActive: z.boolean().default(true),
  /** New organizations start on this plan (with its trial). */
  isDefault: z.boolean().default(false),
  sort: z.number().int().min(0).max(1000).default(100),
});
export const createPlanSchema = planBase;
export const updatePlanSchema = updateOf(planBase.omit({ code: true })).refine(nonEmpty, 'empty_update');
export type PlanInput = z.input<typeof createPlanSchema>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date_invalid');

/** Platform admin: put an organization on a plan. */
export const setSubscriptionSchema = z.object({
  planId: z.uuid(),
  status: z.enum(SUBSCRIPTION_STATUSES).default('active'),
  period: z.enum(BILLING_PERIODS).default('month'),
  /** Last paid / trial day (inclusive). Null: open-ended (e.g. a free plan). */
  paidUntil: isoDate.nullable().default(null),
});

export const tenantStatusSchema = z.object({ status: z.enum(['active', 'suspended']) });

export const platformTenantQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(['trial', 'active', 'past_due', 'suspended', 'closed']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// ---------------------------------------------------------------- 5.2 manual subscription invoices
export const BILLING_INVOICE_STATUSES = ['issued', 'paid', 'canceled'] as const;
export type BillingInvoiceStatus = (typeof BILLING_INVOICE_STATUSES)[number];

/** An organization (or the platform owner for it) asks for an invoice for a plan and period. */
export const requestBillingInvoiceSchema = z.object({
  planId: z.uuid(),
  period: z.enum(BILLING_PERIODS).default('month'),
});

export const payBillingInvoiceSchema = z.object({
  paidOn: isoDate,
  note: z.string().trim().max(300).nullable().default(null),
});

export const billingInvoiceQuerySchema = z.object({
  status: z.enum(BILLING_INVOICE_STATUSES).optional(),
  organizationId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const optText = (max: number) => z.string().trim().max(max).default('');
export const platformSettingsSchema = z.object({
  /** Requisites printed on subscription invoices. */
  seller: z.object({
    name: optText(200), code: optText(20), iban: optText(34), bank: optText(200), address: optText(300), details: optText(500),
  }),
  /** Days to pay an invoice. */
  invoiceDueDays: z.number().int().min(1).max(60).default(5),
  /** Days after the paid period before the organization becomes read-only; null = never automatically. */
  graceDays: z.number().int().min(0).max(90).nullable().default(null),
  /** Currency of organization balances (prepaid services). */
  balanceCurrency: z.enum(SUPPORTED_CURRENCIES).default('UAH'),
  /** Smallest top-up an organization can request. */
  minTopup: z.number().min(1).max(1_000_000).default(100),
  /** Price per unit of paid services; null = the service is not offered yet. */
  usagePrices: z.object({ sms: z.number().min(0).max(1000).nullable().default(null) }).default({ sms: null }),
});
export type PlatformSettings = z.output<typeof platformSettingsSchema>;

// ---------------------------------------------------------------- 5.3 balance
export const USAGE_METRICS = ['sms'] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];
export const BALANCE_TX_KINDS = ['topup', 'usage', 'adjustment'] as const;

export const requestTopupSchema = z.object({ amount: moneySchema.refine((v) => v > 0, 'amount_invalid') });

/** Platform admin: manual correction of a balance (+ credit, − debit). */
export const balanceAdjustmentSchema = z.object({
  amount: z.union([z.number(), z.string()])
    .transform((v) => (typeof v === 'number' ? v : /^-?\d+([.,]\d{1,4})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
    .refine((v) => Number.isFinite(v) && v !== 0 && Math.abs(v) < 1e12, 'amount_invalid'),
  description: z.string().trim().min(1).max(300),
});

export const overdraftSchema = z.object({ overdraftLimit: moneySchema });
