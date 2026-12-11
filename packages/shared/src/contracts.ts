import { z } from 'zod';
import { moneySchema, optText, updateOf, uuidSchema } from './schemas';

// ---------------------------------------------------------------------------
// Contracts with customers and receivables
// ---------------------------------------------------------------------------
export const CONTRACT_STATUSES = ['draft', 'active', 'terminated'] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

const contractBase = z.object({
  companyId: uuidSchema,
  number: z.string().trim().min(1).max(50),
  title: optText(200),
  status: z.enum(CONTRACT_STATUSES).default('active'),
  signedOn: z.iso.date().nullable().optional(),
  validFrom: z.iso.date().optional(),                  // default: today
  validTo: z.iso.date().nullable().optional(),         // empty = open-ended
  /** Terms that override the company's while the contract is in force; empty = the company's. */
  paymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
  creditLimit: moneySchema.nullable().optional(),
  priceListId: uuidSchema.nullable().optional(),
  comment: optText(2000),
  ownerId: uuidSchema.nullable().optional(),
});
const datesInOrder = (v: { validFrom?: string; validTo?: string | null }) => !v.validFrom || !v.validTo || v.validTo >= v.validFrom;
export const createContractSchema = contractBase.refine(datesInOrder, { message: 'contract_dates_invalid', path: ['validTo'] });
export const updateContractSchema = updateOf(contractBase.omit({ companyId: true }))
  .refine((v) => Object.keys(v).length > 0, 'empty_update')
  .refine(datesInOrder, { message: 'contract_dates_invalid', path: ['validTo'] });
export const contractListQuerySchema = z.object({
  companyId: uuidSchema.optional(),
  q: z.string().trim().max(100).optional(),
  state: z.enum(['in_force', 'expiring', 'expired', 'draft', 'terminated']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const receivablesQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  overdue: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const statementQuerySchema = z.object({
  from: z.iso.date().optional(),   // default: start of the year
  to: z.iso.date().optional(),     // default: today
}).refine((v) => !v.from || !v.to || v.to >= v.from, { message: 'period_invalid', path: ['to'] });
