import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { FEATURE_CODES, isScoped, PERMISSION_CODES, permissionsOfFeatures, scopeRank, type Feature, type Scope } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { memberRoles, members, plans, rolePermissions, roles, subscriptions, tenants } from '../../db/schema';
import type { MemberInfo } from '../../common/request-context';
import { Errors } from '../../common/errors';

/** Permission code → data scope. Non-scoped permissions are stored with scope 'all'. */
export type Grants = Map<string, Scope>;

const everything = (): Grants => new Map(PERMISSION_CODES.map((c) => [c, 'all' as Scope]));

/** Merges grants of several roles: a permission gets the widest scope any of the roles gives. */
function merge(rows: { code: string; scope: string }[]): Grants {
  const out: Grants = new Map();
  for (const r of rows) {
    const s = r.scope as Scope;
    const prev = out.get(r.code);
    if (!prev || scopeRank(s) > scopeRank(prev)) out.set(r.code, s);
  }
  return out;
}

/**
 * Resolves what a member may do. The organization owner and members with the system
 * "admin" role have every permission with scope 'all', including ones added by future releases.
 */
@Injectable()
export class AccessService {
  constructor(private readonly db: DatabaseService) {}

  async loadMember(userId: string, tenantId: string): Promise<MemberInfo | null> {
    const tx = this.db.tx;
    const [m] = await tx
      .select({ id: members.id, isOwner: members.isOwner, status: members.status, branchId: members.branchId, departmentId: members.departmentId })
      .from(members)
      .where(and(eq(members.tenantId, tenantId), eq(members.userId, userId)));
    if (!m || m.status !== 'active') return null;
    const grants = await this.grantsOf(m.id, m.isOwner);
    const features = await this.featuresOf(tenantId);
    // A feature outside the plan closes its permissions for everyone, the owner included.
    const closed = permissionsOfFeatures(FEATURE_CODES.filter((f) => !features.has(f)));
    for (const code of closed) grants.delete(code);
    return {
      id: m.id, tenantId, isOwner: m.isOwner, branchId: m.branchId, departmentId: m.departmentId,
      permissions: new Set(grants.keys()),
      scopes: new Map([...grants].filter(([c]) => isScoped(c))),
      features,
      tenantStatus: await this.tenantStatus(tenantId),
    };
  }

  async tenantStatus(tenantId: string): Promise<string> {
    const [t] = await this.db.tx.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, tenantId));
    return t?.status ?? 'active';
  }

  /** Features of the organization's plan; an organization without a subscription has all of them. */
  async featuresOf(tenantId: string): Promise<Set<Feature>> {
    const [row] = await this.db.tx
      .select({ features: plans.features })
      .from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(eq(subscriptions.tenantId, tenantId));
    if (!row) return new Set(FEATURE_CODES);
    return new Set(row.features.filter((f): f is Feature => (FEATURE_CODES as string[]).includes(f)));
  }

  async grantsOf(memberId: string, isOwner: boolean): Promise<Grants> {
    if (isOwner) return everything();
    const assigned = await this.db.tx
      .select({ id: roles.id })
      .from(memberRoles)
      .innerJoin(roles, and(eq(roles.tenantId, memberRoles.tenantId), eq(roles.id, memberRoles.roleId)))
      .where(eq(memberRoles.memberId, memberId));
    return this.grantsOfRoles(assigned.map((r) => r.id), false);
  }

  /** Effective grants of a set of roles (used to prevent privilege escalation). */
  async grantsOfRoles(roleIds: string[], strict = true): Promise<Grants> {
    if (!roleIds.length) return new Map();
    const tx = this.db.tx;
    const found = await tx.select({ id: roles.id, systemKey: roles.systemKey }).from(roles).where(inArray(roles.id, roleIds));
    if (strict && found.length !== new Set(roleIds).size) throw Errors.badRequest('role_not_found');
    if (found.some((r) => r.systemKey === 'admin')) return everything();
    const rows = await tx
      .select({ code: rolePermissions.permissionCode, scope: rolePermissions.scope })
      .from(rolePermissions)
      .where(inArray(rolePermissions.roleId, found.map((r) => r.id)));
    return merge(rows);
  }

  /** A non-owner can only hand out permissions they hold themselves, with at most their own scope. */
  assertCanGrant(actor: MemberInfo, granted: Grants) {
    if (actor.isOwner) return;
    for (const [code, scope] of granted) {
      if (!actor.permissions.has(code)) throw Errors.forbidden('cannot_grant_more_than_own');
      const own = actor.scopes.get(code);
      if (own && scopeRank(scope) > scopeRank(own)) throw Errors.forbidden('cannot_grant_more_than_own');
    }
  }
}
