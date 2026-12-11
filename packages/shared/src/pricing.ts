import { z } from 'zod';
import { qtySchema } from './catalog';
import { currencySchema, moneySchema, nonEmpty, optText, updateOf, uuidSchema } from './schemas';

// ---------------------------------------------------------------------------
// B2B pricing: price lists (with wholesale tiers), personal discounts, discount rules.
// ---------------------------------------------------------------------------
export const PRICE_BASE_KINDS = ['price', 'cost'] as const;
export type PriceBaseKind = (typeof PRICE_BASE_KINDS)[number];

const isoDate = z.iso.date();
/** A percentage typed as a number or as text with "," or "."; empty text is 0. */
const percent = (min: number, max: number) => z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? v : v.trim() === '' ? 0 : /^-?\d+([.,]\d{1,2})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
  .refine((v) => Number.isFinite(v) && v >= min && v <= max && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'percent_invalid');
export const discountPctSchema = percent(0, 100);

export const createPriceListSchema = z.object({
  name: z.string().trim().min(1).max(80),
  currency: currencySchema.optional(),              // default: the organization's base currency
  baseKind: z.enum(PRICE_BASE_KINDS).default('price'),
  adjustPct: percent(-100, 1000).default(0),        // −10 = 10 % below the base, 25 = 25 % markup
  isActive: z.boolean().default(true),
  comment: optText(1000),
});
export const updatePriceListSchema = updateOf(createPriceListSchema).refine(nonEmpty, 'empty_update');

const positiveQty = qtySchema.refine((v) => v > 0, 'qty_invalid');

/** Adds or changes prices; a row is a variant (by id or SKU), the quantity it starts from and the price. */
export const priceListItemsSchema = z.object({
  items: z.array(z.object({
    variantId: uuidSchema.optional(),
    sku: z.string().trim().min(1).max(64).optional(),
    minQty: positiveQty.default(1),
    price: moneySchema,
  }).refine((r) => !!r.variantId || !!r.sku, { message: 'variant_required', path: ['sku'] })).min(1).max(5000),
  /** true: the list keeps only these rows (a full re-import). */
  replace: z.boolean().default(false),
});

export const priceListItemKeySchema = z.object({ variantId: uuidSchema, minQty: positiveQty.optional() });

export const priceListItemsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const discountRuleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  companyId: uuidSchema.nullable().default(null),    // null = every customer
  categoryId: uuidSchema.nullable().default(null),   // with productId null = everything
  productId: uuidSchema.nullable().default(null),
  discountPct: discountPctSchema.refine((v) => v > 0, 'percent_invalid'),
  minQty: positiveQty.nullable().default(null),
  validFrom: isoDate.nullable().default(null),
  validTo: isoDate.nullable().default(null),
  isActive: z.boolean().default(true),
});
const ruleChecks = <T extends z.ZodType<{ categoryId?: string | null; productId?: string | null; validFrom?: string | null; validTo?: string | null }>>(s: T) => s
  .refine((r) => !(r.categoryId && r.productId), { message: 'discount_target_one', path: ['productId'] })
  .refine((r) => !r.validFrom || !r.validTo || r.validTo >= r.validFrom, { message: 'date_range_invalid', path: ['validTo'] });
export const createDiscountRuleSchema = ruleChecks(discountRuleSchema);
export const updateDiscountRuleSchema = updateOf(discountRuleSchema).refine(nonEmpty, 'empty_update');

export const discountRuleListQuerySchema = z.object({
  companyId: z.union([uuidSchema, z.literal('none')]).optional(),   // none = rules for every customer
  active: z.enum(['true', 'false', 'all']).default('all'),
});

/** Commercial terms of a customer company. */
export const companyTermsSchema = z.object({
  priceListId: uuidSchema.nullable(),
  discountPct: discountPctSchema,
}).partial().refine(nonEmpty, 'empty_update');

/** What a customer pays for the lines: used by order forms and applied by the API when a price or discount is omitted. */
export const resolvePricesSchema = z.object({
  companyId: uuidSchema.nullable().optional(),
  currency: currencySchema.optional(),
  date: isoDate.optional(),
  items: z.array(z.object({ variantId: uuidSchema, qty: positiveQty })).min(1).max(300),
});

/** A price sheet for a customer or a price list (to send or print). */
export const priceSheetQuerySchema = z.object({
  companyId: uuidSchema.optional(),
  priceListId: uuidSchema.optional(),
  categoryId: uuidSchema.optional(),
  q: z.string().trim().max(100).optional(),
});

export type PriceSource = 'base' | 'list' | 'list_rule';
export type DiscountSource = 'none' | 'personal' | 'rule';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** Price from a base by a percentage (−10 = 10 % less). */
export const adjustPrice = (base: number, adjustPct: number) => r2(base * (1 + adjustPct / 100));

/** The tier for a quantity: the row with the largest min_qty not above it. */
export function pickTier<T extends { minQty: number }>(rows: T[], qty: number): T | null {
  let best: T | null = null;
  for (const r of rows) if (r.minQty <= qty + 1e-9 && (!best || r.minQty > best.minQty)) best = r;
  return best;
}
