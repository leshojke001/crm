import { z } from 'zod';
import { qtySchema } from './catalog';
import { currencySchema, moneySchema, optText, uuidSchema } from './schemas';

// ---------------------------------------------------------------------------
// Online shop integrations (OpenCart). The shop authenticates with an API key (header X-Api-Key).
// ---------------------------------------------------------------------------
export const INTEGRATION_KINDS = ['opencart'] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];
/** Key format: andq_ + 43 URL-safe characters. Only its hash is stored. */
export const INTEGRATION_KEY_HEADER = 'x-api-key';

const shopUrl = z.string().trim().max(300)
  .refine((v) => v === '' || /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(v), 'url_invalid')
  .transform((v) => (v === '' ? null : v.replace(/\/+$/, '')))
  .nullable().optional();

export const createIntegrationSchema = z.object({
  kind: z.enum(INTEGRATION_KINDS).default('opencart'),
  name: z.string().trim().min(1).max(100),
  shopUrl,
  warehouseId: uuidSchema,
  priceListId: uuidSchema.nullable().optional(),
  memberId: uuidSchema.optional(),            // default: the creator
});

export const updateIntegrationSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  shopUrl,
  warehouseId: uuidSchema.optional(),
  priceListId: uuidSchema.nullable().optional(),
  memberId: uuidSchema.optional(),
  isActive: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, 'empty_update');

/** An order pushed by the shop. Prices are what the customer paid per unit, VAT included. */
export const shopOrderSchema = z.object({
  externalId: z.string().trim().min(1).max(64),
  number: z.string().trim().max(64).optional(),
  currency: currencySchema,
  customer: z.object({
    firstName: optText(100),
    lastName: optText(100),
    email: z.string().trim().max(254).transform((v) => (v === '' ? null : v.toLowerCase())).nullable().optional()
      .refine((v) => v == null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'email_invalid'),
    phone: optText(40),
  }).default({}),
  deliveryAddress: optText(500),
  comment: optText(2000),
  items: z.array(z.object({
    sku: z.string().trim().min(1).max(80),
    name: optText(300),
    qty: qtySchema.refine((v) => v > 0, 'qty_invalid'),
    unitPrice: moneySchema,
  })).min(1).max(300),
});

/** The feed is paged by SKU so that a big catalog never needs one huge response. */
export const shopFeedQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
});
