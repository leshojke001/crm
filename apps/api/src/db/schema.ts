/**
 * Drizzle table definitions for the tables used by the code.
 * The source of truth for the database is the SQL in /migrations; keep these in sync.
 */
import { sql } from 'drizzle-orm';
import { boolean, customType, date, inet, integer, jsonb, numeric, pgSchema, primaryKey, text, timestamp, uuid, char } from 'drizzle-orm/pg-core';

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

// ------------------------------------------------------------------ CRM clients (0003)
const pk = (t: { tenantId: unknown; id: unknown }) => [primaryKey({ columns: [t.tenantId as never, t.id as never] })];

export const tags = app.table('tags', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  name: text('name').notNull(),
  color: text('color').notNull().default('slate'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, pk);

export const customFieldDefinitions = app.table('custom_field_definitions', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  entityType: text('entity_type').$type<'company' | 'contact'>().notNull(),
  key: text('key').notNull(),
  label: text('label').notNull(),
  dataType: text('data_type').$type<'text' | 'number' | 'date' | 'bool' | 'select' | 'url'>().notNull(),
  options: jsonb('options').$type<string[] | null>(),
  isRequired: boolean('is_required').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const companies = app.table('companies', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  name: text('name').notNull(),
  legalName: text('legal_name'),
  taxId: text('tax_id'),
  isCustomer: boolean('is_customer').notNull().default(true),
  isSupplier: boolean('is_supplier').notNull().default(false),
  industry: text('industry'),
  website: text('website'),
  email: citext('email'),
  phone: text('phone'),
  address: text('address'),
  description: text('description'),
  currency: char('currency', { length: 3 }),
  paymentTermsDays: integer('payment_terms_days').notNull().default(0),
  ownerId: uuid('owner_id'),
  branchId: uuid('branch_id'),
  createdBy: uuid('created_by'),
  customFields: jsonb('custom_fields').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  importId: uuid('import_id'),
  deletedAt: ts('deleted_at'),
}, pk);

export const contacts = app.table('contacts', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  firstName: text('first_name'),
  lastName: text('last_name'),
  middleName: text('middle_name'),
  email: citext('email'),
  phone: text('phone'),
  position: text('position'),
  birthday: date('birthday', { mode: 'string' }),
  description: text('description'),
  consentMarketing: boolean('consent_marketing').notNull().default(false),
  consentAt: ts('consent_at'),
  ownerId: uuid('owner_id'),
  createdBy: uuid('created_by'),
  customFields: jsonb('custom_fields').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  importId: uuid('import_id'),
  deletedAt: ts('deleted_at'),
}, pk);

export const companyContacts = app.table('company_contacts', {
  tenantId: uuid('tenant_id').notNull(),
  companyId: uuid('company_id').notNull(),
  contactId: uuid('contact_id').notNull(),
  role: text('role'),
  isPrimary: boolean('is_primary').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.companyId, t.contactId] })]);

export const companyTags = app.table('company_tags', {
  tenantId: uuid('tenant_id').notNull(),
  companyId: uuid('company_id').notNull(),
  tagId: uuid('tag_id').notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.companyId, t.tagId] })]);

export const contactTags = app.table('contact_tags', {
  tenantId: uuid('tenant_id').notNull(),
  contactId: uuid('contact_id').notNull(),
  tagId: uuid('tag_id').notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.contactId, t.tagId] })]);

export const notes = app.table('notes', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  body: text('body').notNull(),
  isPinned: boolean('is_pinned').notNull().default(false),
  authorId: uuid('author_id'),
  companyId: uuid('company_id'),
  contactId: uuid('contact_id'),
  dealId: uuid('deal_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const activities = app.table('activities', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  kind: text('kind').notNull(),
  direction: text('direction'),
  subject: text('subject'),
  body: text('body'),
  occurredAt: ts('occurred_at').notNull().defaultNow(),
  durationMin: integer('duration_min'),
  memberId: uuid('member_id'),
  companyId: uuid('company_id'),
  contactId: uuid('contact_id'),
  dealId: uuid('deal_id'),
  meta: jsonb('meta').notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
}, pk);

// ------------------------------------------------------------------ Sales & tasks (0004)
export const pipelines = app.table('pipelines', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  name: text('name').notNull(),
  currency: char('currency', { length: 3 }),
  isDefault: boolean('is_default').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  deletedAt: ts('deleted_at'),
}, pk);

export const pipelineStages = app.table('pipeline_stages', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  pipelineId: uuid('pipeline_id').notNull(),
  name: text('name').notNull(),
  kind: text('kind').$type<'open' | 'won' | 'lost'>().notNull().default('open'),
  probability: integer('probability'),
  color: text('color').notNull().default('slate'),
  sortOrder: integer('sort_order').notNull().default(0),
  deletedAt: ts('deleted_at'),
}, pk);

export const deals = app.table('deals', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  title: text('title').notNull(),
  pipelineId: uuid('pipeline_id').notNull(),
  stageId: uuid('stage_id').notNull(),
  status: text('status').$type<'open' | 'won' | 'lost'>().notNull().default('open'),
  companyId: uuid('company_id'),
  contactId: uuid('contact_id'),
  amount: numeric('amount', { precision: 19, scale: 4 }),
  currency: char('currency', { length: 3 }).notNull(),
  expectedCloseDate: date('expected_close_date', { mode: 'string' }),
  closedAt: ts('closed_at'),
  lostReason: text('lost_reason'),
  source: text('source'),
  description: text('description'),
  ownerId: uuid('owner_id'),
  createdBy: uuid('created_by'),
  stageChangedAt: ts('stage_changed_at').notNull().defaultNow(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  deletedAt: ts('deleted_at'),
}, pk);

export const dealStageHistory = app.table('deal_stage_history', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  dealId: uuid('deal_id').notNull(),
  fromStageId: uuid('from_stage_id'),
  toStageId: uuid('to_stage_id').notNull(),
  changedBy: uuid('changed_by'),
  changedAt: ts('changed_at').notNull().defaultNow(),
}, pk);

export const dealTags = app.table('deal_tags', {
  tenantId: uuid('tenant_id').notNull(),
  dealId: uuid('deal_id').notNull(),
  tagId: uuid('tag_id').notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.dealId, t.tagId] })]);

export const tasks = app.table('tasks', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  title: text('title').notNull(),
  description: text('description'),
  status: text('status').$type<'open' | 'done' | 'canceled'>().notNull().default('open'),
  priority: integer('priority').notNull().default(2),
  dueAt: ts('due_at'),
  remindAt: ts('remind_at'),
  reminderDismissedAt: ts('reminder_dismissed_at'),
  completedAt: ts('completed_at'),
  assigneeId: uuid('assignee_id'),
  createdBy: uuid('created_by'),
  companyId: uuid('company_id'),
  contactId: uuid('contact_id'),
  dealId: uuid('deal_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const importJobs = app.table('import_jobs', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  entity: text('entity').$type<'company' | 'contact'>().notNull(),
  fileName: text('file_name').notNull(),
  status: text('status').$type<'running' | 'completed' | 'undone'>().notNull().default('running'),
  duplicates: text('duplicates').$type<'skip' | 'update' | 'create'>().notNull(),
  options: jsonb('options').$type<Record<string, unknown>>().notNull().default({}),
  totalRows: integer('total_rows').notNull().default(0),
  created: integer('created').notNull().default(0),
  updated: integer('updated').notNull().default(0),
  skipped: integer('skipped').notNull().default(0),
  failed: integer('failed').notNull().default(0),
  errors: jsonb('errors').$type<{ n: number; errors: Record<string, string> }[]>().notNull().default([]),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
  undoneAt: ts('undone_at'),
  undoneBy: uuid('undone_by'),
}, pk);
