import { z } from 'zod';

// ---------------------------------------------------------------------------
// Accounting: chart of accounts per legal entity, double-entry journal, periods.
// ---------------------------------------------------------------------------
export const ACCOUNT_KINDS = ['active', 'passive', 'active_passive', 'off_balance'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date_invalid');
const amount = z.coerce.number().min(0).max(1e13).transform((v) => Math.round(v * 100) / 100);

/** A sub-account under an existing account, e.g. 311.1 "ПриватБанк". */
export const createAccountSchema = z.object({
  parentId: z.string().uuid(),
  code: z.string().trim().regex(/^[0-9]{2,3}\.[0-9]{1,4}$/, 'account_code_invalid'),
  name: z.string().trim().min(1).max(200),
});
export const updateAccountSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  isActive: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, 'empty_update');

export const journalLineSchema = z.object({
  accountId: z.string().uuid(),
  debit: amount.default(0),
  credit: amount.default(0),
  companyId: z.string().uuid().nullish(),
  memo: z.string().trim().max(300).nullish(),
}).refine((l) => (l.debit > 0) !== (l.credit > 0), { message: 'line_one_side', path: ['debit'] });

export const createJournalEntrySchema = z.object({
  legalEntityId: z.string().uuid(),
  date: isoDate,
  description: z.string().trim().min(1).max(500),
  lines: z.array(journalLineSchema).min(2).max(100),
}).refine((e) => Math.round(e.lines.reduce((s, l) => s + l.debit - l.credit, 0) * 100) === 0, { message: 'entry_unbalanced', path: ['lines'] });

export const journalQuerySchema = z.object({
  legalEntityId: z.string().uuid(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  accountId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const trialBalanceQuerySchema = z.object({
  legalEntityId: z.string().uuid(),
  from: isoDate,
  to: isoDate,
});

export const accountCardQuerySchema = trialBalanceQuerySchema.extend({ accountId: z.string().uuid() });

export const periodSchema = z.object({
  legalEntityId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-\d{2}$/, 'month_invalid'),
  status: z.enum(['open', 'closed']),
});

/** Accounts used by automatic postings, by code (a sub-account such as 311.1 can be chosen). */
export const POSTING_ACCOUNT_KEYS = ['receivable', 'revenueGoods', 'revenueServices', 'vat', 'cogs', 'inventory', 'bank', 'cash'] as const;
export const DEFAULT_POSTING_ACCOUNTS = {
  receivable: '361', revenueGoods: '702', revenueServices: '703', vat: '641', cogs: '902', inventory: '281', bank: '311', cash: '301',
} as const;
const accountCode = z.string().trim().regex(/^[0-9]{2,3}(\.[0-9]{1,4})?$/, 'account_code_invalid');
export const postingSettingsSchema = z.object({
  isEnabled: z.boolean(),
  startDate: isoDate,
  accounts: z.object(Object.fromEntries(POSTING_ACCOUNT_KEYS.map((k) => [k, accountCode])) as Record<(typeof POSTING_ACCOUNT_KEYS)[number], typeof accountCode>),
});

// ---------------------------------------------------------------- ПДВ
export const vatSettingsSchema = z.object({ isEnabled: z.boolean(), startDate: isoDate });
export const TAX_INVOICE_STATUSES = ['draft', 'registered', 'canceled'] as const;
export const taxInvoiceQuerySchema = z.object({
  legalEntityId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-\d{2}$/, 'month_invalid'),
  status: z.enum(TAX_INVOICE_STATUSES).optional(),
});
export const registerTaxInvoiceSchema = z.object({
  registrationNo: z.string().trim().min(1).max(40),
  registeredOn: isoDate,
});
export const cancelTaxInvoiceSchema = z.object({ reason: z.string().trim().min(1).max(300) });
/** Code of a buyer that is not a VAT payer on a tax invoice. */
export const NON_PAYER_VAT_NUMBER = '100000000000';
/** Last day to register a tax invoice in ЄРПН: events of the 1st–15th — end of the month, later — the 15th of the next month. */
export function registrationDeadline(issueDate: string): string {
  const [y, m, d] = issueDate.split('-').map(Number) as [number, number, number];
  const pad = (n: number) => String(n).padStart(2, '0');
  if (d <= 15) return `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  return m === 12 ? `${y + 1}-01-15` : `${y}-${pad(m + 1)}-15`;
}
