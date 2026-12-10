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
  'audit.log.read': { module: 'audit' },
  'crm.client.read': { module: 'crm', scoped: true },
  'crm.client.create': { module: 'crm' },
  'crm.client.update': { module: 'crm', scoped: true },
  'crm.client.delete': { module: 'crm', scoped: true },
  'crm.settings.manage': { module: 'crm' },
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
    permissions: ['org.settings.read', 'team.member.read', 'team.role.read', 'crm.client.read', 'crm.client.create', 'crm.client.update'] as PermissionCode[],
    /** Employees see and edit only the clients they are responsible for. */
    scopes: { 'crm.client.read': 'own', 'crm.client.update': 'own' } as Partial<Record<PermissionCode, Scope>>,
  },
} as const;
export type SystemRoleKey = keyof typeof SYSTEM_ROLES;
