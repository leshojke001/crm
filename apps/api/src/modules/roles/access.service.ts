import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { PERMISSION_CODES } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { memberRoles, members, rolePermissions, roles } from '../../db/schema';
import type { MemberInfo } from '../../common/request-context';
import { Errors } from '../../common/errors';

/**
 * Resolves what a member may do. The organization owner and members with the system
 * "admin" role have every permission, including ones added by future releases.
 */
@Injectable()
export class AccessService {
  constructor(private readonly db: DatabaseService) {}

  async loadMember(userId: string, tenantId: string): Promise<MemberInfo | null> {
    const tx = this.db.tx;
    const [m] = await tx
      .select({ id: members.id, isOwner: members.isOwner, status: members.status })
      .from(members)
      .where(and(eq(members.tenantId, tenantId), eq(members.userId, userId)));
    if (!m || m.status !== 'active') return null;
    return { id: m.id, tenantId, isOwner: m.isOwner, permissions: await this.permissionsOf(m.id, m.isOwner) };
  }

  async permissionsOf(memberId: string, isOwner: boolean): Promise<Set<string>> {
    if (isOwner) return new Set(PERMISSION_CODES);
    const tx = this.db.tx;
    const assigned = await tx
      .select({ id: roles.id, systemKey: roles.systemKey })
      .from(memberRoles)
      .innerJoin(roles, and(eq(roles.tenantId, memberRoles.tenantId), eq(roles.id, memberRoles.roleId)))
      .where(eq(memberRoles.memberId, memberId));
    if (assigned.some((r) => r.systemKey === 'admin')) return new Set(PERMISSION_CODES);
    if (!assigned.length) return new Set();
    const rows = await tx
      .selectDistinct({ code: rolePermissions.permissionCode })
      .from(rolePermissions)
      .where(inArray(rolePermissions.roleId, assigned.map((r) => r.id)));
    return new Set(rows.map((r) => r.code));
  }

  /** Effective permissions granted by a set of roles (used to prevent privilege escalation). */
  async permissionsOfRoles(roleIds: string[]): Promise<Set<string>> {
    if (!roleIds.length) return new Set();
    const tx = this.db.tx;
    const found = await tx.select({ id: roles.id, systemKey: roles.systemKey }).from(roles).where(inArray(roles.id, roleIds));
    if (found.length !== new Set(roleIds).size) throw Errors.badRequest('role_not_found');
    if (found.some((r) => r.systemKey === 'admin')) return new Set(PERMISSION_CODES);
    const rows = await tx
      .selectDistinct({ code: rolePermissions.permissionCode })
      .from(rolePermissions)
      .where(inArray(rolePermissions.roleId, roleIds));
    return new Set(rows.map((r) => r.code));
  }

  /** A non-owner can only hand out permissions they hold themselves. */
  assertCanGrant(actor: MemberInfo, granted: Iterable<string>) {
    if (actor.isOwner) return;
    for (const p of granted) if (!actor.permissions.has(p)) throw Errors.forbidden('cannot_grant_more_than_own');
  }
}
