import { z } from 'zod';
import { currencySchema, moneySchema, nonEmpty, optText, updateOf, uuidSchema } from './schemas';

// ---------------------------------------------------------------------------
// Catalog: units, categories, goods and services with variants (SKU)
// ---------------------------------------------------------------------------
export const PRODUCT_KINDS = ['goods', 'service'] as const;
export const TRACKING = ['none', 'lot', 'serial'] as const;
export const VAT_RATES = [20, 14, 7, 0] as const;   // Ukrainian rates; null = not subject to VAT

/** A quantity: number or text with "," or "." and up to 4 decimals. */
export const qtySchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? v : /^-?\d+([.,]\d{1,4})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
  .refine((v) => Number.isFinite(v) && Math.abs(v) < 1e12 && Math.abs(v * 10_000 - Math.round(v * 10_000)) < 1e-6, 'qty_invalid');

export const createUnitSchema = z.object({
  code: z.string().trim().min(1).max(12),
  name: z.string().trim().min(1).max(40),
  isFractional: z.boolean().default(false),
});
export const updateUnitSchema = updateOf(createUnitSchema).refine(nonEmpty, 'empty_update');

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  parentId: uuidSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});
export const updateCategorySchema = updateOf(createCategorySchema).refine(nonEmpty, 'empty_update');

export const variantInputSchema = z.object({
  id: uuidSchema.optional(),
  name: optText(120),
  sku: z.string().trim().max(64).regex(/^[^\s]*$/, 'sku_invalid').optional().transform((v) => v || undefined),   // empty → generated
  barcode: z.string().trim().max(32).regex(/^[0-9A-Za-z-]*$/, 'barcode_invalid').nullable().optional().transform((v) => v || null),
  price: moneySchema.default(0),
  costPrice: moneySchema.nullable().optional(),
  isActive: z.boolean().default(true),
});

/** УКТ ЗЕД (goods, 4–10 digits) or ДКПП (services, e.g. 43.21) code for tax invoices. */
export const uktzedSchema = z.string().trim().transform((v) => v.replace(/\s+/g, ''))
  .refine((v) => v === '' || /^[0-9]{4,10}$|^[0-9]{2}\.[0-9]{2}(\.[0-9]{1,2}){0,2}$/.test(v), 'uktzed_invalid').transform((v) => v || null).nullable().optional();

export const createProductSchema = z.object({
  kind: z.enum(PRODUCT_KINDS).default('goods'),
  name: z.string().trim().min(2).max(200),
  description: optText(5000),
  categoryId: uuidSchema.nullable().optional(),
  unitId: uuidSchema.optional(),                       // default: the first unit (шт)
  brand: optText(80),
  vatRate: z.number().min(0).max(100).nullable().default(null),
  uktzed: uktzedSchema,
  currency: currencySchema.optional(),                 // of all prices; default: organization base currency
  tracking: z.enum(TRACKING).default('none'),
  shelfLifeDays: z.number().int().min(1).max(36_500).nullable().optional(),
  isActive: z.boolean().default(true),
  variants: z.array(variantInputSchema).min(1).max(100),
}).refine((p) => p.kind === 'goods' || p.tracking === 'none', { message: 'service_tracking', path: ['tracking'] });
export const updateProductSchema = updateOf(
  z.object({
    name: z.string().trim().min(2).max(200), description: optText(5000), categoryId: uuidSchema.nullable().optional(), unitId: uuidSchema,
    brand: optText(80), vatRate: z.number().min(0).max(100).nullable(), uktzed: uktzedSchema, currency: currencySchema, tracking: z.enum(TRACKING),
    shelfLifeDays: z.number().int().min(1).max(36_500).nullable().optional(), isActive: z.boolean(), variants: z.array(variantInputSchema).min(1).max(100),
  }),
).refine(nonEmpty, 'empty_update');

export const productListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  categoryId: uuidSchema.optional(),
  kind: z.enum(PRODUCT_KINDS).optional(),
  active: z.enum(['true', 'false', 'all']).default('true'),
  stock: z.enum(['in', 'out', 'low']).optional(),
  warehouseId: uuidSchema.optional(),
  sort: z.enum(['name', '-name', 'created', '-created', 'price', '-price']).default('name'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

// ---------------------------------------------------------------------------
// Warehouses and stock documents
// ---------------------------------------------------------------------------
export const createWarehouseSchema = z.object({
  name: z.string().trim().min(2).max(80),
  code: optText(20),
  branchId: uuidSchema.nullable().optional(),
  address: optText(300),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
  allowNegativeStock: z.boolean().default(false),
});
export const updateWarehouseSchema = updateOf(createWarehouseSchema).refine(nonEmpty, 'empty_update');

export const STOCK_DOCUMENT_KINDS = ['receipt', 'write_off', 'transfer', 'count'] as const;
export type StockDocumentKind = (typeof STOCK_DOCUMENT_KINDS)[number];
/** Shipments and returns are posted by orders. */
export const STOCK_DOCUMENT_ALL_KINDS = [...STOCK_DOCUMENT_KINDS, 'shipment', 'return'] as const;
const isoDate = z.iso.date();

export const stockLineSchema = z.object({
  variantId: uuidSchema,
  qty: qtySchema,
  unitCost: moneySchema.nullable().optional(),
  lotNumber: optText(64),            // receipt of lot goods: new or existing lot
  manufacturedOn: isoDate.nullable().optional(),
  expiresOn: isoDate.nullable().optional(),
  lotId: uuidSchema.nullable().optional(),        // write-off / transfer / count: a particular lot (else first-expiring first)
  serials: z.array(z.string().trim().min(1).max(80)).max(1000).optional(),
});

export const createStockDocumentSchema = z.object({
  kind: z.enum(STOCK_DOCUMENT_KINDS),
  warehouseId: uuidSchema,
  toWarehouseId: uuidSchema.nullable().optional(),
  supplierId: uuidSchema.nullable().optional(),
  docDate: isoDate.optional(),
  supplierRef: optText(60),
  comment: optText(1000),
  currency: currencySchema.optional(),
  lines: z.array(stockLineSchema).min(1).max(500),
})
  .refine((d) => (d.kind === 'transfer') === !!d.toWarehouseId, { message: 'transfer_target_required', path: ['toWarehouseId'] })
  .refine((d) => d.kind !== 'transfer' || d.toWarehouseId !== d.warehouseId, { message: 'transfer_same_warehouse', path: ['toWarehouseId'] })
  .refine((d) => d.lines.every((l) => (d.kind === 'count' ? l.qty >= 0 : l.qty > 0)), { message: 'qty_invalid', path: ['lines'] });

export const stockDocumentListQuerySchema = z.object({
  kind: z.enum(STOCK_DOCUMENT_ALL_KINDS).optional(),
  warehouseId: uuidSchema.optional(),
  variantId: uuidSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const movementListQuerySchema = z.object({
  productId: uuidSchema.optional(),
  variantId: uuidSchema.optional(),
  warehouseId: uuidSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const stockLevelPatchSchema = z.object({ minQty: qtySchema.nullable() });
