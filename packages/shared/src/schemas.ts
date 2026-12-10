import { z } from 'zod';
import { SUPPORTED_LOCALES } from './locales';
import { SUPPORTED_CURRENCIES } from './currencies';
import { PERMISSION_CODES } from './permissions';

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

export const updateOrganizationSchema = createOrganizationSchema
  .omit({ slug: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'empty_update');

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
export const updateRoleSchema = createRoleSchema.partial().refine((v) => Object.keys(v).length > 0, 'empty_update');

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
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'empty_update');

export const listQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});
