import { z } from 'zod';
import { SUPPORTED_LOCALES } from './locales';
import { SUPPORTED_CURRENCIES } from './currencies';
import { PERMISSION_CODES, SCOPES } from './permissions';
import { isValidEdrpou, isValidIban, isValidRnokpp, isValidVatNumber } from './ua';

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** At least 10 characters with a letter and a digit; at most 128 to bound hashing cost. */
export const passwordSchema = z
  .string()
  .min(10, 'password_too_short')
  .max(128, 'password_too_long')
  .regex(/[A-Za-zА-Яа-яІіЇїЄєҐґ]/, 'password_needs_letter')
  .regex(/\d/, 'password_needs_digit');

export const localeSchema = z.enum(SUPPORTED_LOCALES);
export const currencySchema = z.enum(SUPPORTED_CURRENCIES);
export const uuidSchema = z.uuid();

/**
 * Schema for a PATCH body: every field optional and WITHOUT defaults (zod's .partial() keeps
 * .default() values, which would silently overwrite stored fields that the client did not send),
 * and at least one field present.
 */
export function updateOf<S extends z.ZodRawShape>(schema: z.ZodObject<S>) {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(schema.shape)) shape[k] = ((v instanceof z.ZodDefault ? v.unwrap() : v) as z.ZodType).optional();
  return z.object(shape) as unknown as z.ZodObject<{ [K in keyof S]: z.ZodOptional<S[K] extends z.ZodDefault<infer I> ? I : S[K]> }>;
}
export const nonEmpty = (v: object) => Object.keys(v).length > 0;

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(40)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'slug_invalid');

export const timezoneSchema = z.string().min(1).max(64).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'timezone_invalid');

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: slugSchema.optional(),
  baseCurrency: currencySchema.default('UAH'),
  defaultLocale: localeSchema.default('uk'),
  timezone: timezoneSchema.default('Europe/Kyiv'),
  countryCode: z.string().length(2).toUpperCase().optional(),
});
export type CreateOrganizationInput = z.input<typeof createOrganizationSchema>;

export const updateOrganizationSchema = updateOf(createOrganizationSchema.omit({ slug: true })).refine(nonEmpty, 'empty_update');

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  fullName: z.string().trim().min(2).max(120),
  locale: localeSchema.default('uk'),
  organization: createOrganizationSchema.optional(),
});
export type RegisterInput = z.input<typeof registerSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
  tenantId: uuidSchema.optional(),
});

export const switchTenantSchema = z.object({ tenantId: uuidSchema });
export const tokenSchema = z.object({ token: z.string().min(20).max(200) });
export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: z.string().min(20).max(200), password: passwordSchema });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema });

export const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    locale: localeSchema,
    phone: z.string().trim().max(32).regex(/^\+?[0-9 ()-]*$/, 'phone_invalid').nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'empty_update');

export const permissionCodeSchema = z.enum(PERMISSION_CODES as [string, ...string[]]);

export const createRoleSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).nullable().optional(),
  permissions: z.array(permissionCodeSchema).max(500).default([]),
  /** Data scope per record-level permission (see SCOPES); a scoped permission without an entry gets 'all'. */
  scopes: z.partialRecord(permissionCodeSchema, z.enum(SCOPES)).optional(),
});
export const updateRoleSchema = updateOf(createRoleSchema).refine(nonEmpty, 'empty_update');

export const createInvitationSchema = z.object({
  email: emailSchema,
  roleIds: z.array(uuidSchema).min(1).max(20),
  position: z.string().trim().max(120).optional(),
});
export const acceptInvitationSchema = z.object({ tenantId: uuidSchema, token: z.string().min(20).max(200) });

export const updateMemberSchema = z
  .object({
    roleIds: z.array(uuidSchema).max(20),
    position: z.string().trim().max(120).nullable(),
    status: z.enum(['active', 'disabled']),
    branchId: uuidSchema.nullable(),
    departmentId: uuidSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'empty_update');

export const listQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});

// ---------------------------------------------------------------------------
// Company structure
// ---------------------------------------------------------------------------
export const optText = (max: number) =>
  z.string().trim().max(max).transform((v) => (v === '' ? null : v)).nullable().optional();
const digits = (v: string) => v.replace(/\s+/g, '');

const legalEntityBase = z.object({
  kind: z.enum(['company', 'fop']).default('company'),
  name: z.string().trim().min(2).max(300),
  shortName: optText(120),
  taxId: z.string().transform(digits).nullable().optional(),
  vatPayer: z.boolean().default(false),
  vatNumber: z.string().transform(digits).nullable().optional(),
  countryCode: z.string().length(2).toUpperCase().default('UA'),
  currency: currencySchema.default('UAH'),
  legalAddress: optText(500),
  iban: z.string().transform((v) => v.replace(/\s+/g, '').toUpperCase()).nullable().optional(),
  bankName: optText(200),
  directorName: optText(200),
  isDefault: z.boolean().default(false),
});

type LegalEntityShape = { kind?: string; countryCode?: string; taxId?: string | null; vatPayer?: boolean; vatNumber?: string | null; iban?: string | null };

/**
 * Ukrainian requisites are checked with official check-digit algorithms; other countries are free-form.
 * Returns the problems as { path, message } pairs. Used by the schemas and, for partial updates,
 * by the API on the merged record (an update may change only some of the related fields).
 */
export function requisiteIssues(v: LegalEntityShape): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  const ua = (v.countryCode ?? 'UA') === 'UA';
  if (v.taxId && v.kind !== undefined) {
    const ok = !ua || (v.kind === 'fop' ? isValidRnokpp(v.taxId) : isValidEdrpou(v.taxId));
    if (!ok) out.push({ path: 'taxId', message: v.kind === 'fop' ? 'rnokpp_invalid' : 'edrpou_invalid' });
  }
  if (v.vatPayer && !v.vatNumber) out.push({ path: 'vatNumber', message: 'vat_number_required' });
  if (v.vatNumber && ua && !isValidVatNumber(v.vatNumber)) out.push({ path: 'vatNumber', message: 'vat_number_invalid' });
  if (v.iban && !isValidIban(v.iban)) out.push({ path: 'iban', message: 'iban_invalid' });
  return out;
}

function checkRequisites(v: LegalEntityShape, ctx: z.RefinementCtx) {
  for (const i of requisiteIssues(v)) ctx.addIssue({ code: 'custom', path: [i.path], message: i.message });
}

export const createLegalEntitySchema = legalEntityBase.superRefine(checkRequisites);
export const updateLegalEntitySchema = updateOf(legalEntityBase)
  .superRefine(checkRequisites)
  .refine((v) => Object.keys(v).length > 0, 'empty_update');

export const createBranchSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: optText(20),
  legalEntityId: uuidSchema.nullable().optional(),
  isMain: z.boolean().default(false),
  timezone: timezoneSchema.nullable().optional(),
  address: optText(500),
  phone: z.string().trim().max(32).regex(/^\+?[0-9 ()-]*$/, 'phone_invalid').transform((v) => (v === '' ? null : v)).nullable().optional(),
});
export const updateBranchSchema = updateOf(createBranchSchema).refine(nonEmpty, 'empty_update');

export const createDepartmentSchema = z.object({
  name: z.string().trim().min(2).max(120),
  branchId: uuidSchema.nullable().optional(),
  parentId: uuidSchema.nullable().optional(),
  headMemberId: uuidSchema.nullable().optional(),
});
export const updateDepartmentSchema = updateOf(createDepartmentSchema).refine(nonEmpty, 'empty_update');

// ---------------------------------------------------------------------------
// Roles: data scopes of record-level permissions
// ---------------------------------------------------------------------------
export const scopeSchema = z.enum(SCOPES);

// ---------------------------------------------------------------------------
// CRM: clients (companies and contacts), tags, custom fields, notes, activities
// ---------------------------------------------------------------------------
const phoneSchema = z.string().trim().max(32).regex(/^\+?[0-9 ()-]*$/, 'phone_invalid').transform((v) => (v === '' ? null : v));
const optEmail = z.union([z.literal('').transform(() => null), emailSchema]).nullable().optional();
const optUrl = z
  .string()
  .trim()
  .max(300)
  .transform((v) => (v === '' ? null : /^https?:\/\//i.test(v) ? v : `https://${v}`))
  .refine((v) => v === null || /^https?:\/\/[^\s/?#.]+\.[^\s]+$/i.test(v), 'url_invalid')
  .nullable()
  .optional();

/** Values of custom fields; checked by the API against the organization's field definitions. */
export const customFieldValuesSchema = z.record(z.string().max(40), z.unknown()).default({});

/**
 * Tax id of a counterparty. Ukrainian codes (8 digits ЄДРПОУ, 10 digits РНОКПП) are checked
 * with their check digits; anything else (foreign VAT ids) is stored as entered.
 */
const counterpartyTaxId = z
  .string()
  .trim()
  .max(20)
  .transform((v) => (v === '' ? null : /^[\d\s]+$/.test(v) ? v.replace(/\s+/g, '') : v))
  .refine((v) => v === null || !/^\d{8}$/.test(v) || isValidEdrpou(v), 'edrpou_invalid')
  .refine((v) => v === null || !/^\d{10}$/.test(v) || isValidRnokpp(v), 'rnokpp_invalid')
  .nullable()
  .optional();

/** moneySchema is declared further down; companies need it earlier. */
function moneySchemaLazy() {
  return z.union([z.number(), z.string()])
    .transform((v) => (typeof v === 'number' ? v : /^\d+([.,]\d{1,4})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
    .refine((v) => Number.isFinite(v) && v >= 0 && v < 1e15, 'amount_invalid');
}

/** Percent 0–100 with up to 2 decimals; "12,5" is accepted. */
export const percentSchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? v : v.trim() === '' ? 0 : /^\d+([.,]\d{1,2})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
  .refine((v) => Number.isFinite(v) && v >= 0 && v <= 100, 'discount_invalid');

export const createCompanySchema = z.object({
  name: z.string().trim().min(2).max(200),
  legalName: optText(300),
  taxId: counterpartyTaxId,
  vatNumber: z.string().transform(digits).refine((v) => v === '' || /^\d{9,12}$/.test(v), 'vat_number_invalid').transform((v) => v || null).nullable().optional(),
  isCustomer: z.boolean().default(true),
  isSupplier: z.boolean().default(false),
  industry: optText(120),
  website: optUrl,
  email: optEmail,
  phone: phoneSchema.nullable().optional(),
  address: optText(500),
  description: optText(5000),
  currency: currencySchema.nullable().optional(),
  paymentTermsDays: z.number().int().min(0).max(365).default(0),
  priceListId: uuidSchema.nullable().optional(),
  defaultDiscountPct: percentSchema.default(0),
  // credit control: changing these needs finance.credit.manage
  creditLimit: moneySchemaLazy().nullable().optional(),
  isBlocked: z.boolean().optional(),
  blockReason: optText(300),
  blockOnOverdue: z.boolean().optional(),
  ownerId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  tagIds: z.array(uuidSchema).max(30).optional(),
  customFields: customFieldValuesSchema,
});
export const updateCompanySchema = updateOf(createCompanySchema).refine(nonEmpty, 'empty_update');

const contactBase = z.object({
  firstName: optText(80),
  lastName: optText(80),
  middleName: optText(80),
  email: optEmail,
  phone: phoneSchema.nullable().optional(),
  position: optText(120),
  birthday: z.iso.date().nullable().optional(),
  description: optText(5000),
  consentMarketing: z.boolean().default(false),
  ownerId: uuidSchema.nullable().optional(),
  tagIds: z.array(uuidSchema).max(30).optional(),
  customFields: customFieldValuesSchema,
});
const contactIdentified = (v: { firstName?: string | null; lastName?: string | null; email?: string | null; phone?: string | null }) =>
  !!(v.firstName || v.lastName || v.email || v.phone);
export const createContactSchema = contactBase
  .extend({ companyId: uuidSchema.optional(), companyRole: optText(80) })
  .refine(contactIdentified, { message: 'contact_name_required', path: ['firstName'] });
export const updateContactSchema = updateOf(contactBase).refine(nonEmpty, 'empty_update');

export const linkContactSchema = z.object({
  contactId: uuidSchema,
  role: optText(80),
  isPrimary: z.boolean().default(false),
});
export const updateLinkSchema = z.object({ role: optText(80), isPrimary: z.boolean().optional() }).refine(nonEmpty, 'empty_update');

export const clientListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  tagId: uuidSchema.optional(),
  ownerId: z.union([uuidSchema, z.literal('none')]).optional(),
  companyId: uuidSchema.optional(),
  kind: z.enum(['customer', 'supplier']).optional(),
  sort: z.enum(['name', '-name', 'created', '-created', 'updated', '-updated']).default('-created'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const TAG_COLORS = ['slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink'] as const;
export const createTagSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.enum(TAG_COLORS).default('slate'),
});
export const updateTagSchema = updateOf(createTagSchema).refine(nonEmpty, 'empty_update');

export const CUSTOM_FIELD_ENTITIES = ['company', 'contact'] as const;
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'bool', 'select', 'url'] as const;
const fieldOptions = z.array(z.string().trim().min(1).max(60)).max(50);
export const createCustomFieldSchema = z
  .object({
    entityType: z.enum(CUSTOM_FIELD_ENTITIES),
    key: z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, 'field_key_invalid'),
    label: z.string().trim().min(1).max(80),
    dataType: z.enum(CUSTOM_FIELD_TYPES),
    options: fieldOptions.nullable().optional(),
    isRequired: z.boolean().default(false),
    sortOrder: z.number().int().min(0).max(1000).default(0),
  })
  .refine((v) => v.dataType !== 'select' || (v.options && v.options.length > 0), { message: 'field_options_required', path: ['options'] });
/** The entity type, key and data type of a field cannot change: stored values depend on them. */
export const updateCustomFieldSchema = z
  .object({ label: z.string().trim().min(1).max(80), options: fieldOptions.nullable(), isRequired: z.boolean(), sortOrder: z.number().int().min(0).max(1000) })
  .partial()
  .refine(nonEmpty, 'empty_update');

/** A note or activity belongs to exactly one record: a company, a contact or a deal. */
const recordRef = { companyId: uuidSchema.optional(), contactId: uuidSchema.optional(), dealId: uuidSchema.optional() };
const oneRecord = (v: { companyId?: string; contactId?: string; dealId?: string }) =>
  (v.companyId ? 1 : 0) + (v.contactId ? 1 : 0) + (v.dealId ? 1 : 0) === 1;

export const createNoteSchema = z
  .object({ ...recordRef, body: z.string().trim().min(1).max(10_000), isPinned: z.boolean().default(false) })
  .refine(oneRecord, 'one_record_required');
export const updateNoteSchema = z
  .object({ body: z.string().trim().min(1).max(10_000), isPinned: z.boolean() })
  .partial()
  .refine(nonEmpty, 'empty_update');

export const ACTIVITY_KINDS = ['call', 'email', 'meeting', 'message', 'visit'] as const;
export const createActivitySchema = z
  .object({
    ...recordRef,
    kind: z.enum(ACTIVITY_KINDS),
    direction: z.enum(['in', 'out']).nullable().optional(),
    subject: optText(200),
    body: optText(10_000),
    occurredAt: z.iso.datetime({ offset: true }).optional(),
    durationMin: z.number().int().min(0).max(24 * 60).nullable().optional(),
  })
  .refine(oneRecord, 'one_record_required');

export const timelineQuerySchema = z
  .object({ ...recordRef, limit: z.coerce.number().int().min(1).max(100).default(50), before: z.iso.datetime({ offset: true }).optional() })
  .refine(oneRecord, 'one_record_required');

// ---------------------------------------------------------------------------
// Sales: pipelines, stages, deals
// ---------------------------------------------------------------------------
export const STAGE_KINDS = ['open', 'won', 'lost'] as const;
export const STAGE_COLORS = TAG_COLORS;
export const moneySchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === 'number' ? v : /^\d+([.,]\d{1,4})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN))
  .refine((v) => Number.isFinite(v) && v >= 0 && v < 1e15, 'amount_invalid');

export const stageInputSchema = z.object({
  id: uuidSchema.optional(),
  name: z.string().trim().min(1).max(60),
  kind: z.enum(STAGE_KINDS).default('open'),
  probability: z.number().int().min(0).max(100).nullable().optional(),
  color: z.enum(STAGE_COLORS).default('slate'),
});
/** Stages are sent as an ordered list: their position is their order. Exactly one won and one lost stage. */
const stageList = z
  .array(stageInputSchema)
  .min(3)
  .max(20)
  .refine((l) => l.filter((x) => x.kind === 'won').length === 1 && l.filter((x) => x.kind === 'lost').length === 1, 'stages_won_lost_required')
  .refine((l) => l.some((x) => x.kind === 'open'), 'stages_open_required')
  .refine((l) => new Set(l.map((x) => x.name.toLowerCase())).size === l.length, 'stage_name_duplicate');

export const createPipelineSchema = z.object({
  name: z.string().trim().min(2).max(80),
  currency: currencySchema.nullable().optional(),
  isDefault: z.boolean().default(false),
  stages: stageList,
});
export const updatePipelineSchema = updateOf(createPipelineSchema).refine(nonEmpty, 'empty_update');

export const createDealSchema = z.object({
  title: z.string().trim().min(2).max(200),
  pipelineId: uuidSchema.optional(),
  stageId: uuidSchema.optional(),
  companyId: uuidSchema.nullable().optional(),
  contactId: uuidSchema.nullable().optional(),
  amount: moneySchema.nullable().optional(),
  currency: currencySchema.optional(),
  expectedCloseDate: z.iso.date().nullable().optional(),
  source: optText(120),
  description: optText(5000),
  ownerId: uuidSchema.nullable().optional(),
  tagIds: z.array(uuidSchema).max(30).optional(),
});
export const updateDealSchema = updateOf(createDealSchema.omit({ pipelineId: true, stageId: true })).refine(nonEmpty, 'empty_update');

/** Moving a deal to another stage (also to another pipeline). A lost deal needs a reason. */
export const moveDealSchema = z.object({
  stageId: uuidSchema,
  lostReason: optText(500),
});

export const dealListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  pipelineId: uuidSchema.optional(),
  stageId: uuidSchema.optional(),
  status: z.enum(['open', 'won', 'lost']).optional(),
  ownerId: z.union([uuidSchema, z.literal('none')]).optional(),
  companyId: uuidSchema.optional(),
  contactId: uuidSchema.optional(),
  tagId: uuidSchema.optional(),
  sort: z.enum(['created', '-created', 'amount', '-amount', 'close', '-close', 'updated', '-updated']).default('-created'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const boardQuerySchema = z.object({
  pipelineId: uuidSchema.optional(),
  q: z.string().trim().max(100).optional(),
  ownerId: z.union([uuidSchema, z.literal('none')]).optional(),
});

// ---------------------------------------------------------------------------
// Tasks and reminders
// ---------------------------------------------------------------------------
export const TASK_STATUSES = ['open', 'done', 'canceled'] as const;
const dateTime = z.iso.datetime({ offset: true });
export const createTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    description: optText(5000),
    priority: z.number().int().min(1).max(3).default(2),     // 1 high, 2 normal, 3 low
    dueAt: dateTime.nullable().optional(),
    remindAt: dateTime.nullable().optional(),
    assigneeId: uuidSchema.nullable().optional(),
    companyId: uuidSchema.nullable().optional(),
    contactId: uuidSchema.nullable().optional(),
    dealId: uuidSchema.nullable().optional(),
  });
export const updateTaskSchema = updateOf(createTaskSchema)
  .extend({ status: z.enum(TASK_STATUSES).optional() })
  .refine(nonEmpty, 'empty_update');

export const taskListQuerySchema = z.object({
  assigneeId: z.union([uuidSchema, z.literal('me'), z.literal('none')]).optional(),
  createdBy: z.literal('me').optional(),
  status: z.enum([...TASK_STATUSES, 'active']).default('active'),
  due: z.enum(['overdue', 'today', 'week', 'none']).optional(),
  companyId: uuidSchema.optional(),
  contactId: uuidSchema.optional(),
  dealId: uuidSchema.optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
export const DASHBOARD_PERIODS = ['today', '7d', '30d', 'month', 'quarter', 'year'] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];
export const dashboardQuerySchema = z.object({ period: z.enum(DASHBOARD_PERIODS).default('30d') });
