/**
 * Drizzle table definitions for the tables used by the code.
 * The source of truth for the database is the SQL in /migrations; keep these in sync.
 */
import { sql } from 'drizzle-orm';
import { bigserial, boolean, customType, date, inet, integer, jsonb, numeric, pgSchema, primaryKey, text, timestamp, uuid, char } from 'drizzle-orm/pg-core';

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
  isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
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
  vatNumber: text('vat_number'),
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
  priceListId: uuid('price_list_id'),
  defaultDiscountPct: numeric('default_discount_pct', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
  creditLimit: numeric('credit_limit', { precision: 19, scale: 4, mode: 'number' }),
  isBlocked: boolean('is_blocked').notNull().default(false),
  blockReason: text('block_reason'),
  blockOnOverdue: boolean('block_on_overdue').notNull().default(false),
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
  automationRuleId: uuid('automation_rule_id'),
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

// ---------------------------------------------------------------- catalog & inventory (0006)
const qty = (name: string) => numeric(name, { precision: 19, scale: 4, mode: 'number' });

export const units = app.table('units', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  isFractional: boolean('is_fractional').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
}, pk);

export const productCategories = app.table('product_categories', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  parentId: uuid('parent_id'),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
}, pk);

export const products = app.table('products', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  kind: text('kind').$type<'goods' | 'service'>().notNull().default('goods'),
  name: text('name').notNull(),
  description: text('description'),
  categoryId: uuid('category_id'),
  unitId: uuid('unit_id').notNull(),
  brand: text('brand'),
  vatRate: numeric('vat_rate', { precision: 5, scale: 2, mode: 'number' }),
  uktzed: text('uktzed'),
  tracking: text('tracking').$type<'none' | 'lot' | 'serial'>().notNull().default('none'),
  shelfLifeDays: integer('shelf_life_days'),
  isActive: boolean('is_active').notNull().default(true),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  deletedAt: ts('deleted_at'),
}, pk);

export const productVariants = app.table('product_variants', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  productId: uuid('product_id').notNull(),
  name: text('name'),
  sku: text('sku').notNull(),
  barcode: text('barcode'),
  price: qty('price').notNull().default(0),
  costPrice: qty('cost_price'),
  currency: char('currency', { length: 3 }).notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  deletedAt: ts('deleted_at'),
}, pk);

export const warehouses = app.table('warehouses', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  name: text('name').notNull(),
  code: text('code'),
  branchId: uuid('branch_id'),
  address: text('address'),
  isDefault: boolean('is_default').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  allowNegativeStock: boolean('allow_negative_stock').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const stockLevels = app.table('stock_levels', {
  tenantId: uuid('tenant_id').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  variantId: uuid('variant_id').notNull(),
  onHand: qty('on_hand').notNull().default(0),
  reserved: qty('reserved').notNull().default(0),
  minQty: qty('min_qty'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.warehouseId, t.variantId] })]);

export const inventoryLots = app.table('inventory_lots', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  variantId: uuid('variant_id').notNull(),
  lotNumber: text('lot_number').notNull(),
  supplierId: uuid('supplier_id'),
  manufacturedOn: date('manufactured_on'),
  expiresOn: date('expires_on'),
  unitCost: qty('unit_cost'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, pk);

export const stockLotLevels = app.table('stock_lot_levels', {
  tenantId: uuid('tenant_id').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  variantId: uuid('variant_id').notNull(),
  lotId: uuid('lot_id').notNull(),
  onHand: qty('on_hand').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.tenantId, t.warehouseId, t.lotId] })]);

export const serialNumbers = app.table('serial_numbers', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  variantId: uuid('variant_id').notNull(),
  serial: text('serial').notNull(),
  status: text('status').$type<'in_stock' | 'sold' | 'written_off' | 'canceled'>().notNull().default('in_stock'),
  warehouseId: uuid('warehouse_id'),
  unitCost: qty('unit_cost'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const stockDocuments = app.table('stock_documents', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  kind: text('kind').$type<'receipt' | 'write_off' | 'transfer' | 'count' | 'shipment' | 'return'>().notNull(),
  number: integer('number').notNull(),
  status: text('status').$type<'posted' | 'canceled'>().notNull().default('posted'),
  warehouseId: uuid('warehouse_id').notNull(),
  toWarehouseId: uuid('to_warehouse_id'),
  supplierId: uuid('supplier_id'),
  docDate: date('doc_date').notNull().default(sql`current_date`),
  supplierRef: text('supplier_ref'),
  comment: text('comment'),
  currency: char('currency', { length: 3 }),
  orderId: uuid('order_id'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  canceledAt: ts('canceled_at'),
  canceledBy: uuid('canceled_by'),
}, pk);

export const stockDocumentLines = app.table('stock_document_lines', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  documentId: uuid('document_id').notNull(),
  lineNo: integer('line_no').notNull(),
  variantId: uuid('variant_id').notNull(),
  qty: qty('qty').notNull(),
  unitCost: qty('unit_cost'),
  lotNumber: text('lot_number'),
  manufacturedOn: date('manufactured_on'),
  expiresOn: date('expires_on'),
}, pk);

export const stockMovements = app.table('stock_movements', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  warehouseId: uuid('warehouse_id').notNull(),
  variantId: uuid('variant_id').notNull(),
  qty: qty('qty').notNull(),
  reason: text('reason').$type<'receipt' | 'write_off' | 'transfer_in' | 'transfer_out' | 'count' | 'cancel' | 'sale' | 'return'>().notNull(),
  lotId: uuid('lot_id'),
  serialId: uuid('serial_id'),
  unitCost: qty('unit_cost'),
  documentId: uuid('document_id'),
  lineId: uuid('line_id'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, pk);

// ---------------------------------------------------------------- orders and returns (0007)
export type OrderStatus = 'new' | 'confirmed' | 'shipped' | 'completed' | 'canceled';
export const orders = app.table('orders', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  number: integer('number').notNull(),
  status: text('status').$type<OrderStatus>().notNull().default('new'),
  companyId: uuid('company_id'),
  contractId: uuid('contract_id'),
  contactId: uuid('contact_id'),
  dealId: uuid('deal_id'),
  warehouseId: uuid('warehouse_id').notNull(),
  ownerId: uuid('owner_id'),
  currency: char('currency', { length: 3 }).notNull(),
  subtotal: qty('subtotal').notNull().default(0),
  discountTotal: qty('discount_total').notNull().default(0),
  taxTotal: qty('tax_total').notNull().default(0),
  total: qty('total').notNull().default(0),
  returnedTotal: qty('returned_total').notNull().default(0),
  deliveryAddress: text('delivery_address'),
  comment: text('comment'),
  orderedAt: ts('ordered_at').notNull().defaultNow(),
  confirmedAt: ts('confirmed_at'),
  shippedAt: ts('shipped_at'),
  completedAt: ts('completed_at'),
  canceledAt: ts('canceled_at'),
  cancelReason: text('cancel_reason'),
  source: text('source').$type<'manual' | 'opencart'>().notNull().default('manual'),
  integrationId: uuid('integration_id'),
  externalId: text('external_id'),
  externalNumber: text('external_number'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const orderItems = app.table('order_items', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  orderId: uuid('order_id').notNull(),
  lineNo: integer('line_no').notNull(),
  variantId: uuid('variant_id').notNull(),
  name: text('name').notNull(),
  sku: text('sku').notNull(),
  unit: text('unit').notNull(),
  qty: qty('qty').notNull(),
  unitPrice: qty('unit_price').notNull(),
  discountPct: numeric('discount_pct', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
  vatRate: numeric('vat_rate', { precision: 5, scale: 2, mode: 'number' }),
  discountTotal: qty('discount_total').notNull().default(0),
  taxTotal: qty('tax_total').notNull().default(0),
  lineTotal: qty('line_total').notNull(),
  qtyShipped: qty('qty_shipped').notNull().default(0),
  qtyReturned: qty('qty_returned').notNull().default(0),
}, pk);

export const orderStatusHistory = app.table('order_status_history', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  orderId: uuid('order_id').notNull(),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  comment: text('comment'),
  changedBy: uuid('changed_by'),
  changedAt: ts('changed_at').notNull().default(sql`clock_timestamp()`),
}, pk);

export const returns = app.table('returns', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  number: integer('number').notNull(),
  orderId: uuid('order_id').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  reason: text('reason'),
  refundAmount: qty('refund_amount').notNull().default(0),
  currency: char('currency', { length: 3 }).notNull(),
  stockDocumentId: uuid('stock_document_id'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, pk);

export const returnItems = app.table('return_items', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  returnId: uuid('return_id').notNull(),
  orderItemId: uuid('order_item_id').notNull(),
  qty: qty('qty').notNull(),
  restock: boolean('restock').notNull().default(true),
  amount: qty('amount').notNull().default(0),
  serials: text('serials').array().notNull().default(sql`'{}'::text[]`),
}, pk);

// ---------------------------------------------------------------- invoices and payments (0008)
export type InvoiceStatus = 'issued' | 'partially_paid' | 'paid' | 'void';
export const invoices = app.table('invoices', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  number: integer('number').notNull(),
  status: text('status').$type<InvoiceStatus>().notNull().default('issued'),
  companyId: uuid('company_id'),
  contractId: uuid('contract_id'),
  contactId: uuid('contact_id'),
  orderId: uuid('order_id'),
  legalEntityId: uuid('legal_entity_id'),
  currency: char('currency', { length: 3 }).notNull(),
  subtotal: qty('subtotal').notNull().default(0),
  discountTotal: qty('discount_total').notNull().default(0),
  taxTotal: qty('tax_total').notNull().default(0),
  total: qty('total').notNull().default(0),
  amountPaid: qty('amount_paid').notNull().default(0),
  issueDate: date('issue_date').notNull().default(sql`current_date`),
  dueDate: date('due_date'),
  comment: text('comment'),
  voidReason: text('void_reason'),
  voidedAt: ts('voided_at'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const invoiceItems = app.table('invoice_items', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  invoiceId: uuid('invoice_id').notNull(),
  lineNo: integer('line_no').notNull(),
  variantId: uuid('variant_id'),
  orderItemId: uuid('order_item_id'),
  description: text('description').notNull(),
  unit: text('unit').notNull(),
  qty: qty('qty').notNull(),
  unitPrice: qty('unit_price').notNull(),
  discountPct: numeric('discount_pct', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
  vatRate: numeric('vat_rate', { precision: 5, scale: 2, mode: 'number' }),
  discountTotal: qty('discount_total').notNull().default(0),
  taxTotal: qty('tax_total').notNull().default(0),
  lineTotal: qty('line_total').notNull(),
}, pk);

export const payments = app.table('payments', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  direction: text('direction').$type<'in' | 'out'>().notNull(),
  method: text('method').$type<'cash' | 'bank_transfer' | 'card' | 'online' | 'other'>().notNull(),
  amount: qty('amount').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  invoiceId: uuid('invoice_id'),
  returnId: uuid('return_id'),
  companyId: uuid('company_id'),
  paidOn: date('paid_on').notNull().default(sql`current_date`),
  reference: text('reference'),
  comment: text('comment'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, pk);

// ---------------------------------------------------------------- price lists (0009)
export const priceLists = app.table('price_lists', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  name: text('name').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  baseDiscountPct: numeric('base_discount_pct', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
  validFrom: date('valid_from'),
  validTo: date('valid_to'),
  isActive: boolean('is_active').notNull().default(true),
  comment: text('comment'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const priceListItems = app.table('price_list_items', {
  tenantId: uuid('tenant_id').notNull(),
  priceListId: uuid('price_list_id').notNull(),
  variantId: uuid('variant_id').notNull(),
  minQty: qty('min_qty').notNull().default(1),
  price: qty('price').notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.priceListId, t.variantId, t.minQty] })]);

// ---------------------------------------------------------------- contracts (0010)
export const contracts = app.table('contracts', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  companyId: uuid('company_id').notNull(),
  number: text('number').notNull(),
  title: text('title'),
  status: text('status').$type<'draft' | 'active' | 'terminated'>().notNull().default('active'),
  signedOn: date('signed_on', { mode: 'string' }),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }),
  paymentTermsDays: integer('payment_terms_days'),
  creditLimit: numeric('credit_limit', { precision: 19, scale: 4, mode: 'number' }),
  priceListId: uuid('price_list_id'),
  comment: text('comment'),
  ownerId: uuid('owner_id'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

// ---------------------------------------------------------------- shop integrations (0011)
export const integrations = app.table('integrations', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  kind: text('kind').$type<'opencart'>().notNull().default('opencart'),
  name: text('name').notNull(),
  shopUrl: text('shop_url'),
  warehouseId: uuid('warehouse_id').notNull(),
  priceListId: uuid('price_list_id'),
  memberId: uuid('member_id').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  lastFeedAt: ts('last_feed_at'),
  lastOrderAt: ts('last_order_at'),
  lastError: text('last_error'),
  lastErrorAt: ts('last_error_at'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const integrationKeys = platform.table('integration_keys', {
  keyHash: bytea('key_hash').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  integrationId: uuid('integration_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

// ---------------------------------------------------------------- webhooks (0012)
export const webhookEndpoints = app.table('webhook_endpoints', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  url: text('url').notNull(),
  description: text('description'),
  events: text('events').array().notNull(),
  secretEnc: bytea('secret_enc').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  failureCount: integer('failure_count').notNull().default(0),
  disabledReason: text('disabled_reason'),
  lastSuccessAt: ts('last_success_at'),
  lastFailureAt: ts('last_failure_at'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const webhookDeliveries = app.table('webhook_deliveries', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  endpointId: uuid('endpoint_id').notNull(),
  eventId: uuid('event_id').notNull(),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  status: text('status').$type<'pending' | 'delivered' | 'failed'>().notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: ts('next_attempt_at'),
  responseStatus: integer('response_status'),
  responseBody: text('response_body'),
  error: text('error'),
  createdAt: ts('created_at').notNull().defaultNow(),
  deliveredAt: ts('delivered_at'),
}, pk);

export const webhookQueue = platform.table('webhook_queue', {
  deliveryId: uuid('delivery_id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  dueAt: ts('due_at').notNull().defaultNow(),
});

// ---------------------------------------------------------------- online payments (0013)
export const paymentProviders = app.table('payment_providers', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  kind: text('kind').$type<'liqpay' | 'monobank'>().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  isTest: boolean('is_test').notNull().default(false),
  publicKey: text('public_key'),
  secretEnc: bytea('secret_enc').notNull(),
  settings: jsonb('settings').$type<{ monobankPubKey?: string }>().notNull().default({}),
  memberId: uuid('member_id').notNull(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const onlinePayments = app.table('online_payments', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  invoiceId: uuid('invoice_id').notNull(),
  kind: text('kind').$type<'liqpay' | 'monobank'>().notNull(),
  amount: qty('amount').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  status: text('status').$type<'created' | 'processing' | 'success' | 'failure' | 'reversed' | 'expired'>().notNull().default('created'),
  externalId: text('external_id'),
  pageUrl: text('page_url'),
  paymentId: uuid('payment_id'),
  error: text('error'),
  lastEvent: jsonb('last_event').$type<Record<string, unknown>>(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const onlinePaymentRefs = platform.table('online_payment_refs', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
});

// ---------------------------------------------------------------- delivery services (0014)
export interface CarrierSettings {
  /** Ukrposhta: the sender client. */
  senderUuid?: string;
  senderRef?: string; senderName?: string; contactRef?: string; contactName?: string; senderPhone?: string;
  city?: { ref: string; name: string }; warehouse?: { ref: string; name: string };
  defaultPayer?: 'sender' | 'recipient'; defaultDescription?: string | null; defaultWeight?: number;
}
export const shippingCarriers = app.table('shipping_carriers', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  kind: text('kind').$type<'novaposhta' | 'ukrposhta'>().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  secretEnc: bytea('secret_enc').notNull(),
  settings: jsonb('settings').$type<CarrierSettings>().notNull().default({}),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export interface ShipmentRecipient {
  lastName: string; firstName: string; middleName?: string | null; phone: string;
  city: { ref: string; name: string }; warehouse: { ref: string; name: string; postomat?: boolean };
}
export const shipments = app.table('shipments', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  orderId: uuid('order_id').notNull(),
  carrier: text('carrier').$type<'novaposhta' | 'ukrposhta'>().notNull(),
  trackingNumber: text('tracking_number').notNull(),
  externalRef: text('external_ref'),
  status: text('status').$type<'created' | 'in_transit' | 'arrived' | 'delivered' | 'returning' | 'returned' | 'canceled'>().notNull().default('created'),
  statusCode: text('status_code'),
  statusText: text('status_text'),
  recipient: jsonb('recipient').$type<ShipmentRecipient>().notNull(),
  payer: text('payer').$type<'sender' | 'recipient'>().notNull(),
  weight: numeric('weight', { precision: 10, scale: 3, mode: 'number' }).notNull(),
  seats: integer('seats').notNull().default(1),
  declaredValue: qty('declared_value').notNull(),
  codAmount: qty('cod_amount'),
  deliveryCost: qty('delivery_cost'),
  estimatedDelivery: date('estimated_delivery', { mode: 'string' }),
  deliveredAt: ts('delivered_at'),
  trackedAt: ts('tracked_at'),
  lastEvent: jsonb('last_event').$type<Record<string, unknown>>(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const shipmentTracking = platform.table('shipment_tracking', {
  shipmentId: uuid('shipment_id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  dueAt: ts('due_at').notNull().defaultNow(),
});

// ---------------------------------------------------------------- IP telephony (0015)
export const telephonyProviders = app.table('telephony_providers', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  kind: text('kind').$type<'binotel' | 'ringostat'>().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  secretEnc: bytea('secret_enc').notNull(),
  hookEnc: bytea('hook_enc').notNull(),
  settings: jsonb('settings').$type<{ projectId?: string }>().notNull().default({}),
  missedTasks: boolean('missed_tasks').notNull().default(true),
  memberId: uuid('member_id').notNull(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const phoneExtensions = app.table('phone_extensions', {
  tenantId: uuid('tenant_id').notNull(),
  memberId: uuid('member_id').notNull(),
  extension: text('extension').notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.memberId] })]);

export const calls = app.table('calls', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  provider: text('provider').$type<'binotel' | 'ringostat'>().notNull(),
  externalId: text('external_id').notNull(),
  direction: text('direction').$type<'in' | 'out'>().notNull(),
  status: text('status').$type<'ringing' | 'answered' | 'missed' | 'no_answer'>().notNull(),
  phone: text('phone').notNull(),
  extension: text('extension'),
  memberId: uuid('member_id'),
  companyId: uuid('company_id'),
  contactId: uuid('contact_id'),
  startedAt: ts('started_at').notNull(),
  waitSec: integer('wait_sec'),
  talkSec: integer('talk_sec'),
  recordingUrl: text('recording_url'),
  activityId: uuid('activity_id'),
  taskId: uuid('task_id'),
  lastEvent: jsonb('last_event').$type<Record<string, unknown>>(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const telephonyHooks = platform.table('telephony_hooks', {
  tokenHash: bytea('token_hash').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  providerId: uuid('provider_id').notNull(),
});

// ---------------------------------------------------------------- automation rules (0016)
export interface AutomationConditions { pipelineId?: string | null; stageId?: string | null; minAmount?: number | null; shipmentStatus?: string | null }
export interface AutomationParams {
  title: string; description?: string | null; assignee: 'owner' | 'actor' | 'member'; memberId?: string | null; dueInHours?: number | null; priority: number;
}
export const automationRules = app.table('automation_rules', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  name: text('name').notNull(),
  event: text('event').notNull(),
  conditions: jsonb('conditions').$type<AutomationConditions>().notNull().default({}),
  action: text('action').$type<'create_task'>().notNull().default('create_task'),
  params: jsonb('params').$type<AutomationParams>().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  runs: integer('runs').notNull().default(0),
  lastRunAt: ts('last_run_at'),
  lastError: text('last_error'),
  lastErrorAt: ts('last_error_at'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

// ---------------------------------------------------------------- accounting (0017)
export const coaTemplates = platform.table('coa_templates', {
  countryCode: char('country_code', { length: 2 }).notNull(),
  code: text('code').notNull(),
  parentCode: text('parent_code'),
  kind: text('kind').$type<'active' | 'passive' | 'active_passive' | 'off_balance'>().notNull(),
  name: jsonb('name').$type<{ uk: string; en: string }>().notNull(),
}, (t) => [primaryKey({ columns: [t.countryCode, t.code] })]);

export const accounts = app.table('accounts', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  legalEntityId: uuid('legal_entity_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  nameEn: text('name_en'),
  parentId: uuid('parent_id'),
  kind: text('kind').$type<'active' | 'passive' | 'active_passive' | 'off_balance'>().notNull(),
  isPostable: boolean('is_postable').notNull().default(true),
  isSystem: boolean('is_system').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

export const fiscalPeriods = app.table('fiscal_periods', {
  tenantId: uuid('tenant_id').notNull(),
  legalEntityId: uuid('legal_entity_id').notNull(),
  periodMonth: date('period_month', { mode: 'string' }).notNull(),
  status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
  closedBy: uuid('closed_by'),
  closedAt: ts('closed_at'),
}, (t) => [primaryKey({ columns: [t.tenantId, t.legalEntityId, t.periodMonth] })]);

export const journalEntries = app.table('journal_entries', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  legalEntityId: uuid('legal_entity_id').notNull(),
  number: integer('number').notNull(),
  entryDate: date('entry_date', { mode: 'string' }).notNull(),
  description: text('description').notNull(),
  sourceType: text('source_type').notNull().default('manual'),
  sourceId: uuid('source_id'),
  status: text('status').$type<'posted' | 'reversed'>().notNull().default('posted'),
  reversalOfId: uuid('reversal_of_id'),
  total: numeric('total', { precision: 19, scale: 2, mode: 'number' }).notNull(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, pk);

export const journalLines = app.table('journal_lines', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  entryId: uuid('entry_id').notNull(),
  legalEntityId: uuid('legal_entity_id').notNull(),
  accountId: uuid('account_id').notNull(),
  debit: numeric('debit', { precision: 19, scale: 2, mode: 'number' }).notNull().default(0),
  credit: numeric('credit', { precision: 19, scale: 2, mode: 'number' }).notNull().default(0),
  companyId: uuid('company_id'),
  memo: text('memo'),
}, pk);

export interface PostingAccounts {
  receivable: string; revenueGoods: string; revenueServices: string; vat: string; cogs: string; inventory: string; bank: string; cash: string;
}
export const postingSettings = app.table('posting_settings', {
  tenantId: uuid('tenant_id').notNull(),
  legalEntityId: uuid('legal_entity_id').notNull(),
  isEnabled: boolean('is_enabled').notNull().default(false),
  startDate: date('start_date', { mode: 'string' }).notNull(),
  accounts: jsonb('accounts').$type<PostingAccounts>().notNull(),
  lastError: text('last_error'),
  lastErrorAt: ts('last_error_at'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.legalEntityId] })]);

// ---------------------------------------------------------------- ПДВ (0019)
export const vatSettings = app.table('vat_settings', {
  tenantId: uuid('tenant_id').notNull(),
  legalEntityId: uuid('legal_entity_id').notNull(),
  isEnabled: boolean('is_enabled').notNull().default(false),
  startDate: date('start_date', { mode: 'string' }).notNull(),
  lastError: text('last_error'),
  lastErrorAt: ts('last_error_at'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.legalEntityId] })]);

export interface TaxInvoiceLine { name: string; uktzed: string | null; unit: string; qty: number; price: number; base: number; vatRate: number | null; vat: number }
export const taxInvoices = app.table('tax_invoices', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  legalEntityId: uuid('legal_entity_id').notNull(),
  kind: text('kind').$type<'tax_invoice' | 'adjustment'>().notNull(),
  number: integer('number').notNull(),
  issueDate: date('issue_date', { mode: 'string' }).notNull(),
  firstEvent: text('first_event').$type<'shipment' | 'payment' | 'return'>().notNull(),
  companyId: uuid('company_id'),
  buyerName: text('buyer_name').notNull(),
  buyerVatNumber: text('buyer_vat_number').notNull(),
  nonPayer: boolean('non_payer').notNull().default(false),
  orderId: uuid('order_id'),
  invoiceId: uuid('invoice_id'),
  paymentId: uuid('payment_id'),
  returnId: uuid('return_id'),
  correctsId: uuid('corrects_id'),
  total: qty('total').notNull(),
  baseAmount: qty('base_amount').notNull(),
  vatAmount: qty('vat_amount').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  lines: jsonb('lines').$type<TaxInvoiceLine[]>().notNull(),
  deadline: date('deadline', { mode: 'string' }).notNull(),
  status: text('status').$type<'draft' | 'registered' | 'canceled'>().notNull().default('draft'),
  registrationNo: text('registration_no'),
  registeredOn: date('registered_on', { mode: 'string' }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, pk);

// ---------------------------------------------------------------- stage 5: plans & subscriptions
export const plans = platform.table('plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: citext('code').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  currency: char('currency', { length: 3 }).notNull(),
  priceMonth: numeric('price_month', { precision: 19, scale: 4, mode: 'number' }).notNull(),
  priceYear: numeric('price_year', { precision: 19, scale: 4, mode: 'number' }),
  features: text('features').array().notNull().default(sql`'{}'::text[]`),
  maxMembers: integer('max_members'),
  trialDays: integer('trial_days').notNull().default(0),
  isPublic: boolean('is_public').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  isDefault: boolean('is_default').notNull().default(false),
  sort: integer('sort').notNull().default(100),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const subscriptions = platform.table('subscriptions', {
  tenantId: uuid('tenant_id').primaryKey(),
  planId: uuid('plan_id').notNull(),
  status: text('status').notNull(),
  period: text('period').notNull().default('month'),
  paidUntil: date('paid_until', { mode: 'string' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const adminLog = platform.table('admin_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  at: ts('at').notNull().defaultNow(),
  userId: uuid('user_id'),
  tenantId: uuid('tenant_id'),
  action: text('action').notNull(),
  details: jsonb('details').notNull().default(sql`'{}'::jsonb`),
});

export const platformSettings = platform.table('settings', {
  id: boolean('id').primaryKey().default(true),
  data: jsonb('data').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const billingInvoices = platform.table('billing_invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  number: text('number').notNull(),
  kind: text('kind').notNull().default('subscription'),
  planId: uuid('plan_id'),
  planName: text('plan_name'),
  period: text('period'),
  periodFrom: date('period_from', { mode: 'string' }),
  periodTo: date('period_to', { mode: 'string' }),
  amount: numeric('amount', { precision: 19, scale: 4, mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  status: text('status').notNull().default('issued'),
  issuedOn: date('issued_on', { mode: 'string' }).notNull(),
  dueOn: date('due_on', { mode: 'string' }).notNull(),
  paidOn: date('paid_on', { mode: 'string' }),
  note: text('note'),
  createdBy: uuid('created_by'),
  paidBy: uuid('paid_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const tenantBalances = platform.table('tenant_balances', {
  tenantId: uuid('tenant_id').primaryKey(),
  balance: numeric('balance', { precision: 19, scale: 4, mode: 'number' }).notNull().default(0),
  overdraftLimit: numeric('overdraft_limit', { precision: 19, scale: 4, mode: 'number' }).notNull().default(0),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const balanceTransactions = platform.table('balance_transactions', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  kind: text('kind').notNull(),
  amount: numeric('amount', { precision: 19, scale: 4, mode: 'number' }).notNull(),
  metric: text('metric'),
  quantity: numeric('quantity', { precision: 19, scale: 4, mode: 'number' }),
  unitPrice: numeric('unit_price', { precision: 19, scale: 4, mode: 'number' }),
  description: text('description').notNull(),
  ref: text('ref'),
  billingInvoiceId: uuid('billing_invoice_id'),
  idempotencyKey: text('idempotency_key'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
