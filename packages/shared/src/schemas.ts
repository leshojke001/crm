import { z } from 'zod';
import { SUPPORTED_LOCALES } from './locales';
import { SUPPORTED_CURRENCIES } from './currencies';
import { PERMISSION_CODES } from './permissions';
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
const nonEmpty = (v: object) => Object.keys(v).length > 0;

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
const optText = (max: number) =>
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
