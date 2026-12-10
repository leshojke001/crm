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
} as const;

export type PermissionCode = keyof typeof PERMISSIONS;
export const PERMISSION_CODES = Object.keys(PERMISSIONS) as PermissionCode[];

export function isPermissionCode(value: string): value is PermissionCode {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}

/** System roles created for every new organization. The owner flag on a member grants everything. */
export const SYSTEM_ROLES = {
  admin: { permissions: PERMISSION_CODES },
  employee: { permissions: ['org.settings.read', 'team.member.read', 'team.role.read'] as PermissionCode[] },
} as const;
export type SystemRoleKey = keyof typeof SYSTEM_ROLES;
