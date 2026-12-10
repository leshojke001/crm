/**
 * Drizzle table definitions for the tables used by the code.
 * The source of truth for the database is the SQL in /migrations; keep these in sync.
 */
import { sql } from 'drizzle-orm';
import { boolean, customType, inet, integer, jsonb, pgSchema, primaryKey, text, timestamp, uuid, char } from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const citext = customType<{ data: string }>({ dataType: () => 'citext' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const platform = pgSchema('platform');
export const app = pgSchema('app');

export const currencies = platform.table('currencies', {
  code: char('code', { length: 3 }).primaryKey(),
  name: text('name').notNull(),
});

export const permissions = platform.table('permissions', {
  code: text('code').primaryKey(),
  module: text('module').notNull(),
  description: text('description'),
});

export const tenants = platform.table('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: citext('slug').notNull(),
  name: text('name').notNull(),
  status: text('status').notNull().default('trial'),
  baseCurrency: char('base_currency', { length: 3 }).notNull(),
  defaultLocale: text('default_locale').notNull().default('uk'),
  timezone: text('timezone').notNull().default('Europe/Kyiv'),
  countryCode: char('country_code', { length: 2 }),
  settings: jsonb('settings').notNull().default(sql`'{}'::jsonb`),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const users = platform.table('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: citext('email').notNull(),
  emailVerifiedAt: ts('email_verified_at'),
  passwordHash: text('password_hash'),
  fullName: text('full_name').notNull(),
  phone: text('phone'),
  locale: text('locale').notNull().default('uk'),
  lastLoginAt: ts('last_login_at'),
  lockedUntil: ts('locked_until'),
  failedLogins: integer('failed_logins').notNull().default(0),
  passwordChangedAt: ts('password_changed_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const refreshTokens = platform.table('refresh_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  tenantId: uuid('tenant_id'),
  tokenHash: bytea('token_hash').notNull(),
  familyId: uuid('family_id').notNull(),
  userAgent: text('user_agent'),
  ip: inet('ip'),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  replacedBy: uuid('replaced_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const userTokens = platform.table('user_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  purpose: text('purpose').$type<'verify_email' | 'reset_password'>().notNull(),
  tokenHash: bytea('token_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const members = app.table(
  'members',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    userId: uuid('user_id').notNull(),
    status: text('status').$type<'invited' | 'active' | 'disabled'>().notNull().default('active'),
    isOwner: boolean('is_owner').notNull().default(false),
    managerId: uuid('manager_id'),
    branchId: uuid('branch_id'),
    departmentId: uuid('department_id'),
    position: text('position'),
    invitedBy: uuid('invited_by'),
    joinedAt: ts('joined_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const roles = app.table(
  'roles',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    name: text('name').notNull(),
    description: text('description'),
    systemKey: text('system_key').$type<'admin' | 'employee'>(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const rolePermissions = app.table(
  'role_permissions',
  {
    tenantId: uuid('tenant_id').notNull(),
    roleId: uuid('role_id').notNull(),
    permissionCode: text('permission_code').notNull(),
    scope: text('scope').notNull().default('all'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.roleId, t.permissionCode] })],
);

export const memberRoles = app.table(
  'member_roles',
  {
    tenantId: uuid('tenant_id').notNull(),
    memberId: uuid('member_id').notNull(),
    roleId: uuid('role_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.memberId, t.roleId] })],
);

export const invitations = app.table(
  'invitations',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    email: citext('email').notNull(),
    roleIds: uuid('role_ids').array().notNull(),
    position: text('position'),
    tokenHash: bytea('token_hash').notNull(),
    invitedBy: uuid('invited_by'),
    expiresAt: ts('expires_at').notNull(),
    acceptedAt: ts('accepted_at'),
    acceptedMemberId: uuid('accepted_member_id'),
    revokedAt: ts('revoked_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const auditLog = app.table(
  'audit_log',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    occurredAt: ts('occurred_at').notNull().defaultNow(),
    actorType: text('actor_type').$type<'member' | 'api_key' | 'system' | 'platform_admin'>().notNull(),
    actorId: uuid('actor_id'),
    action: text('action').notNull(),
    entityType: text('entity_type'),
    entityId: uuid('entity_id'),
    changes: jsonb('changes'),
    ip: inet('ip'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.occurredAt, t.id] })],
);

export const legalEntities = app.table(
  'legal_entities',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    kind: text('kind').$type<'company' | 'fop'>().notNull().default('company'),
    name: text('name').notNull(),
    shortName: text('short_name'),
    taxId: text('tax_id'),
    vatPayer: boolean('vat_payer').notNull().default(false),
    vatNumber: text('vat_number'),
    countryCode: char('country_code', { length: 2 }).notNull().default('UA'),
    currency: char('currency', { length: 3 }).notNull(),
    legalAddress: text('legal_address'),
    iban: text('iban'),
    bankName: text('bank_name'),
    directorName: text('director_name'),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const branches = app.table(
  'branches',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    legalEntityId: uuid('legal_entity_id'),
    name: text('name').notNull(),
    code: text('code'),
    isMain: boolean('is_main').notNull().default(false),
    timezone: text('timezone'),
    address: text('address'),
    phone: text('phone'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const departments = app.table(
  'departments',
  {
    tenantId: uuid('tenant_id').notNull(),
    id: uuid('id').notNull().defaultRandom(),
    branchId: uuid('branch_id'),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    headMemberId: uuid('head_member_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);
