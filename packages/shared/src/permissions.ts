/**
 * Permission catalog known to the code. The database table platform.permissions is seeded
 * from the same list by migrations; a test checks that the two stay in sync.
 * Code format: <module>.<entity>.<action>.
 */
export const PERMISSIONS = {
  'org.settings.read': { module: 'org' },
  'org.settings.update': { module: 'org' },
  'org.structure.manage': { module: 'org' },
  'team.member.read': { module: 'team' },
  'team.member.invite': { module: 'team' },
  'team.member.update': { module: 'team' },
  'team.role.read': { module: 'team' },
  'team.role.manage': { module: 'team' },
  'analytics.team.read': { module: 'team' },
  'audit.log.read': { module: 'audit' },
  'crm.client.read': { module: 'crm', scoped: true },
  'crm.client.create': { module: 'crm' },
  'crm.client.update': { module: 'crm', scoped: true },
  'crm.client.delete': { module: 'crm', scoped: true },
  'crm.client.import': { module: 'crm' },
  'crm.settings.manage': { module: 'crm' },
  'crm.contract.manage': { module: 'crm' },
  'crm.deal.read': { module: 'sales', scoped: true },
  'crm.deal.create': { module: 'sales' },
  'crm.deal.update': { module: 'sales', scoped: true },
  'crm.deal.delete': { module: 'sales', scoped: true },
  'crm.pipeline.manage': { module: 'sales' },
  'task.task.read': { module: 'tasks', scoped: true },
  'task.task.create': { module: 'tasks' },
  'task.task.update': { module: 'tasks', scoped: true },
  'task.task.delete': { module: 'tasks', scoped: true },
  'catalog.product.read': { module: 'catalog' },
  'catalog.product.manage': { module: 'catalog' },
  'catalog.cost.read': { module: 'catalog' },
  'catalog.pricelist.manage': { module: 'catalog' },
  'inventory.stock.read': { module: 'inventory' },
  'inventory.document.post': { module: 'inventory' },
  'inventory.document.cancel': { module: 'inventory' },
  'inventory.warehouse.manage': { module: 'inventory' },
  'sales.order.read': { module: 'orders' },
  'sales.order.manage': { module: 'orders' },
  'sales.order.ship': { module: 'orders' },
  'sales.return.manage': { module: 'orders' },
  'finance.invoice.read': { module: 'finance' },
  'finance.invoice.manage': { module: 'finance' },
  'finance.payment.create': { module: 'finance' },
  'finance.payment.delete': { module: 'finance' },
  'finance.credit.manage': { module: 'finance' },
  'finance.provider.manage': { module: 'finance' },
  'integration.shop.manage': { module: 'integrations' },
  'integration.webhook.manage': { module: 'integrations' },
  'integration.carrier.manage': { module: 'integrations' },
  'integration.telephony.manage': { module: 'integrations' },
  'automation.rule.manage': { module: 'tasks' },
  'accounting.journal.read': { module: 'accounting' },
  'accounting.journal.manage': { module: 'accounting' },
  'accounting.period.manage': { module: 'accounting' },
  'accounting.vat.manage': { module: 'accounting' },
} as const satisfies Record<string, { module: string; scoped?: boolean }>;

export type PermissionCode = keyof typeof PERMISSIONS;
export const PERMISSION_CODES = Object.keys(PERMISSIONS) as PermissionCode[];

/**
 * Data scope of a record-level permission: which records it applies to.
 * own — records the member is responsible for; department / branch — records of members in the same
 * department / branch; all — every record of the organization.
 */
export const SCOPES = ['own', 'department', 'branch', 'all'] as const;
export type Scope = (typeof SCOPES)[number];
export const scopeRank = (s: Scope) => SCOPES.indexOf(s);

export function isScoped(code: string): boolean {
  return isPermissionCode(code) && 'scoped' in PERMISSIONS[code] && PERMISSIONS[code].scoped === true;
}

export function isPermissionCode(value: string): value is PermissionCode {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}

/** System roles created for every new organization. The owner flag on a member grants everything. */
export const SYSTEM_ROLES = {
  admin: { permissions: PERMISSION_CODES, scopes: {} as Partial<Record<PermissionCode, Scope>> },
  employee: {
    permissions: ['org.settings.read', 'team.member.read', 'team.role.read', 'crm.client.read', 'crm.client.create', 'crm.client.update', 'crm.contract.manage',
      'crm.deal.read', 'crm.deal.create', 'crm.deal.update', 'task.task.read', 'task.task.create', 'task.task.update',
      'catalog.product.read', 'inventory.stock.read',
      'sales.order.read', 'sales.order.manage', 'sales.order.ship', 'sales.return.manage',
      'finance.invoice.read', 'finance.invoice.manage', 'finance.payment.create'] as PermissionCode[],
    /** Employees work with all clients; narrower scopes (own / department / branch) are set per role when needed. */
    scopes: {} as Partial<Record<PermissionCode, Scope>>,
  },
} as const;
export type SystemRoleKey = keyof typeof SYSTEM_ROLES;
