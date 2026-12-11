import { z } from 'zod';
import { qtySchema } from './catalog';
import { currencySchema, moneySchema, optText, updateOf, uuidSchema } from './schemas';

// ---------------------------------------------------------------------------
// Customer prices: price lists with quantity tiers. Prices include VAT, like the base price.
// ---------------------------------------------------------------------------
const signedPct = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? v : v.trim() === '' ? 0 : /^-?\d+([.,]\d{1,2})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
  .refine((v) => Number.isFinite(v) && v >= -100 && v <= 100, 'price_adjustment_invalid');

const priceListBase = z.object({
  name: z.string().trim().min(1).max(100),
  currency: currencySchema.optional(),            // default: the organization's base currency
  /** For variants not in the list: base price × (1 − pct/100). Negative = markup. */
  baseDiscountPct: signedPct.default(0),
  validFrom: z.iso.date().nullable().optional(),
  validTo: z.iso.date().nullable().optional(),
  isActive: z.boolean().default(true),
  comment: optText(1000),
});
const datesInOrder = (v: { validFrom?: string | null; validTo?: string | null }) => !v.validFrom || !v.validTo || v.validTo >= v.validFrom;
export const createPriceListSchema = priceListBase.refine(datesInOrder, { message: 'price_list_dates_invalid', path: ['validTo'] });
export const updatePriceListSchema = updateOf(priceListBase.omit({ currency: true }))
  .refine((v) => Object.keys(v).length > 0, 'empty_update')
  .refine(datesInOrder, { message: 'price_list_dates_invalid', path: ['validTo'] });

export const priceListItemSchema = z.object({
  variantId: uuidSchema,
  minQty: qtySchema.refine((v) => v > 0, 'qty_invalid').default(1),
  price: moneySchema,
});
/** The whole list of prices is sent at once (the editor saves the table). */
export const priceListItemsSchema = z.object({
  items: z.array(priceListItemSchema).max(5000)
    .refine((l) => new Set(l.map((x) => `${x.variantId}:${x.minQty}`)).size === l.length, 'price_tier_duplicate'),
});

/** Prices a customer would get: used by the order and invoice forms before saving. */
export const priceQuoteSchema = z.object({
  companyId: uuidSchema.nullable().optional(),
  contractId: uuidSchema.nullable().optional(),     // default: the company's contract in force
  currency: currencySchema.optional(),
  items: z.array(z.object({ variantId: uuidSchema, qty: qtySchema.refine((v) => v > 0, 'qty_invalid').default(1) })).min(1).max(300),
});
