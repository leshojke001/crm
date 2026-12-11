import { z } from 'zod';
import { qtySchema } from './catalog';
import { currencySchema, moneySchema, optText, uuidSchema } from './schemas';

// ---------------------------------------------------------------------------
// Invoices and payments. Prices include VAT, like orders.
// ---------------------------------------------------------------------------
export const INVOICE_STATUSES = ['issued', 'partially_paid', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const PAYMENT_METHODS = ['bank_transfer', 'cash', 'card', 'online', 'other'] as const;

const isoDate = z.iso.date();
const pct = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? v : v.trim() === '' ? 0 : /^\d+([.,]\d{1,2})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
  .refine((v) => Number.isFinite(v) && v >= 0 && v <= 100, 'discount_invalid');

export const invoiceItemInputSchema = z.object({
  variantId: uuidSchema.nullable().optional(),
  description: z.string().trim().min(1).max(300),
  unit: z.string().trim().min(1).max(12).default('шт'),
  qty: qtySchema.refine((v) => v > 0, 'qty_invalid'),
  unitPrice: moneySchema,
  discountPct: pct.default(0),
  vatRate: z.union([z.literal(20), z.literal(14), z.literal(7), z.literal(0)]).nullable().default(null),
});

/** From an order (`orderId`: lines are copied) or by hand (`items`). */
export const createInvoiceSchema = z.object({
  orderId: uuidSchema.optional(),
  companyId: uuidSchema.nullable().optional(),
  contactId: uuidSchema.nullable().optional(),
  legalEntityId: uuidSchema.nullable().optional(),   // default: the main legal entity
  contractId: uuidSchema.nullable().optional(),      // default: the order's, else the company's contract in force
  currency: currencySchema.optional(),
  issueDate: isoDate.optional(),
  dueDate: isoDate.nullable().optional(),             // default: issue date + the company's payment terms
  comment: optText(2000),
  items: z.array(invoiceItemInputSchema).min(1).max(300).optional(),
}).refine((d) => !!d.orderId !== !!d.items, { message: 'invoice_source_required', path: ['items'] });

export const updateInvoiceSchema = z.object({
  companyId: uuidSchema.nullable().optional(),
  contactId: uuidSchema.nullable().optional(),
  legalEntityId: uuidSchema.nullable().optional(),
  issueDate: isoDate.optional(),
  dueDate: isoDate.nullable().optional(),
  comment: optText(2000),
  items: z.array(invoiceItemInputSchema).min(1).max(300).optional(),
}).refine((v) => Object.keys(v).length > 0, 'empty_update');

export const voidInvoiceSchema = z.object({ reason: optText(500) });

export const invoiceListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum([...INVOICE_STATUSES, 'unpaid', 'overdue'] as const).optional(),   // unpaid = issued + partially paid
  companyId: uuidSchema.optional(),
  contactId: uuidSchema.optional(),
  orderId: uuidSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/** A payment on an invoice (money in) or a refund on a customer return (money out). */
export const createPaymentSchema = z.object({
  invoiceId: uuidSchema.optional(),
  returnId: uuidSchema.optional(),
  method: z.enum(PAYMENT_METHODS),
  amount: moneySchema.refine((v) => v > 0, 'amount_invalid'),
  paidOn: isoDate.optional(),
  reference: optText(100),
  comment: optText(1000),
}).refine((d) => !!d.invoiceId !== !!d.returnId, { message: 'payment_target_required', path: ['invoiceId'] });

export const paymentListQuerySchema = z.object({
  direction: z.enum(['in', 'out']).optional(),
  companyId: uuidSchema.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
