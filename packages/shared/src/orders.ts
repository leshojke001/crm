import { z } from 'zod';
import { qtySchema } from './catalog';
import { currencySchema, moneySchema, optText, uuidSchema } from './schemas';

// ---------------------------------------------------------------------------
// Orders and returns. Prices include VAT; the API recalculates every total.
// ---------------------------------------------------------------------------
export const ORDER_STATUSES = ['new', 'confirmed', 'shipped', 'completed', 'canceled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** Items can change while goods are still in the warehouse. */
export const ORDER_EDITABLE: readonly OrderStatus[] = ['new', 'confirmed'];

const pctSchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? v : v.trim() === '' ? 0 : /^\d+([.,]\d{1,2})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
  .refine((v) => Number.isFinite(v) && v >= 0 && v <= 100, 'discount_invalid');

export const orderItemInputSchema = z.object({
  variantId: uuidSchema,
  qty: qtySchema.refine((v) => v > 0, 'qty_invalid'),
  unitPrice: moneySchema.optional(),          // default: the customer's price (price list or base price)
  discountPct: pctSchema.optional(),          // default: the company's personal discount
});

export const createOrderSchema = z.object({
  companyId: uuidSchema.nullable().optional(),
  contactId: uuidSchema.nullable().optional(),
  dealId: uuidSchema.nullable().optional(),
  contractId: uuidSchema.nullable().optional(), // default: the company's contract in force
  warehouseId: uuidSchema.optional(),         // default: the main warehouse
  ownerId: uuidSchema.nullable().optional(),  // default: the creator
  currency: currencySchema.optional(),        // default: the organization's base currency
  deliveryAddress: optText(500),
  comment: optText(2000),
  items: z.array(orderItemInputSchema).min(1).max(300),
});

export const updateOrderSchema = z.object({
  companyId: uuidSchema.nullable().optional(),
  contactId: uuidSchema.nullable().optional(),
  dealId: uuidSchema.nullable().optional(),
  contractId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.optional(),
  ownerId: uuidSchema.nullable().optional(),
  deliveryAddress: optText(500),
  comment: optText(2000),
  items: z.array(orderItemInputSchema).min(1).max(300).optional(),
}).refine((v) => Object.keys(v).length > 0, 'empty_update');

export const orderListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum([...ORDER_STATUSES, 'open'] as const).optional(),   // open = new + confirmed + shipped
  companyId: uuidSchema.optional(),
  contactId: uuidSchema.optional(),
  dealId: uuidSchema.optional(),
  ownerId: z.union([uuidSchema, z.literal('me')]).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const orderCancelSchema = z.object({ reason: optText(500) });
/** override: confirm over the credit limit / despite a stop (finance.credit.manage). */
export const orderConfirmSchema = z.object({ override: z.boolean().default(false) });

/** Shipment: serial numbers for serial goods and, optionally, which lot to take. */
export const shipOrderSchema = z.object({
  override: z.boolean().default(false),
  items: z.array(z.object({
    itemId: uuidSchema,
    lotId: uuidSchema.nullable().optional(),
    serials: z.array(z.string().trim().min(1).max(80)).max(1000).optional(),
  })).max(300).default([]),
});

export const createReturnSchema = z.object({
  warehouseId: uuidSchema.optional(),         // default: the order's warehouse
  reason: optText(500),
  items: z.array(z.object({
    itemId: uuidSchema,
    qty: qtySchema.refine((v) => v > 0, 'qty_invalid'),
    restock: z.boolean().default(true),
    serials: z.array(z.string().trim().min(1).max(80)).max(1000).optional(),
  })).min(1).max(300),
});

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** Line money: prices include VAT, the discount is a percentage of the line, VAT is extracted from the result. */
export function priceLine(qty: number, unitPrice: number, discountPct: number, vatRate: number | null) {
  const gross = r2(qty * unitPrice);
  const discount = r2((gross * discountPct) / 100);
  const total = r2(gross - discount);
  const tax = vatRate ? r2((total * vatRate) / (100 + vatRate)) : 0;
  return { gross, discount, total, tax };
}
