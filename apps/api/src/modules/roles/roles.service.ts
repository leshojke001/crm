import { Injectable } from '@nestjs/common';
import { count, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { isScoped, PERMISSION_CODES, type createRoleSchema, type Scope, type updateRoleSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { memberRoles, permissions, rolePermissions, roles } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { AuditService } from '../audit/audit.service';
import { AccessService, type Grants } from './access.service';

/** Grants from a role payload: scoped permissions take the requested scope (default 'all'). */
function toGrants(codes: string[], scopes: Partial<Record<string, Scope>> = {}): Grants {
  return new Map([...new Set(codes)].map((c) => [c, isScoped(c) ? (scopes[c] ?? 'all') : 'all']));
}
const grantsOfView = (r: { permissions: string[]; scopes: Record<string, Scope> }): Grants =>
  new Map(r.permissions.map((c) => [c, r.scopes[c] ?? 'all']));

const scopedOf = (g: Grants) => Object.fromEntries([...g].filter(([c]) => isScoped(c)));

function scopeChanges(before: Record<string, Scope>, after: Record<string, Scope>) {
  const out: Record<string, { from: Scope | null; to: Scope | null }> = {};
  for (const c of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[c] && after[c] && before[c] !== after[c]) out[c] = { from: before[c], to: after[c] };
  }
  return Object.keys(out).length ? { scopes: out } : {};
}

@Injectable()
export class RolesService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService, private readonly audit: AuditService) {}

  catalog() {
    return this.db.tx.select().from(permissions).orderBy(permissions.module, permissions.code);
  }

  async list() {
    const tx = this.db.tx;
    const rows = await tx.select().from(roles).orderBy(roles.createdAt);
    const perms = await tx.select({ roleId: rolePermissions.roleId, code: rolePermissions.permissionCode, scope: rolePermissions.scope }).from(rolePermissions);
    const counts = await tx.select({ roleId: memberRoles.roleId, n: count() }).from(memberRoles).groupBy(memberRoles.roleId);
    return rows.map((r) => {
      const own = r.systemKey === 'admin' ? [] : perms.filter((p) => p.roleId === r.id);
      return {
      id: r.id,
      name: r.name,
      description: r.description,
      systemKey: r.systemKey,
      permissions: r.systemKey === 'admin' ? [...PERMISSION_CODES] : own.map((p) => p.code).sort(),
      /** Scope of each scoped permission of the role; admin has 'all' everywhere. */
      scopes: Object.fromEntries(
        r.systemKey === 'admin'
          ? PERMISSION_CODES.filter(isScoped).map((c) => [c, 'all'])
          : own.filter((p) => isScoped(p.code)).map((p) => [p.code, p.scope]),
      ) as Record<string, Scope>,
      memberCount: counts.find((c) => c.roleId === r.id)?.n ?? 0,
      createdAt: r.createdAt,
      };
    });
  }

  async get(id: string) {
    const role = (await this.list()).find((r) => r.id === id);
    if (!role) throw Errors.notFound('role_not_found');
    return role;
  }

  async create(input: z.output<typeof createRoleSchema>) {
    const actor = currentMember();
    const grants = toGrants(input.permissions, input.scopes);
    this.access.assertCanGrant(actor, grants);
    const tx = this.db.tx;
    const [exists] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.name, input.name));
    if (exists) throw Errors.conflict('role_name_taken');
    const [role] = await tx.insert(roles).values({ tenantId: actor.tenantId, name: input.name, description: input.description ?? null }).returning();
    await this.writeGrants(role!.id, grants);
    await this.audit.record({ action: 'role.created', entityType: 'role', entityId: role!.id, changes: { name: input.name, permissions: [...grants.keys()], scopes: scopedOf(grants) } });
    return this.get(role!.id);
  }

  async update(id: string, input: z.output<typeof updateRoleSchema>) {
    const actor = currentMember();
    const before = await this.get(id);
    if (before.systemKey === 'admin') throw Errors.forbidden('system_role_locked');
    if (before.systemKey && input.name !== undefined && input.name !== before.name) throw Errors.forbidden('system_role_rename');
    // A role that is more powerful than the actor cannot be edited by them, and they cannot grant more than they have.
    this.access.assertCanGrant(actor, grantsOfView(before));
    const tx = this.db.tx;
    const patch: Partial<typeof roles.$inferInsert> = {};
    if (input.name !== undefined && input.name !== before.name) {
      const [taken] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.name, input.name));
      if (taken) throw Errors.conflict('role_name_taken');
      patch.name = input.name;
    }
    if (input.description !== undefined) patch.description = input.description;
    if (Object.keys(patch).length) await tx.update(roles).set(patch).where(eq(roles.id, id));
    if (input.permissions || input.scopes) {
      // scopes alone keep the permission list; permissions alone keep the current scopes
      const grants = toGrants(input.permissions ?? before.permissions, { ...before.scopes, ...input.scopes });
      this.access.assertCanGrant(actor, grants);
      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, id));
      await this.writeGrants(id, grants);
    }
    const after = await this.get(id);
    await this.audit.record({
      action: 'role.updated', entityType: 'role', entityId: id,
      changes: {
        ...(before.name !== after.name && { name: { from: before.name, to: after.name } }),
        ...(before.description !== after.description && { description: { from: before.description, to: after.description } }),
        ...(input.permissions && {
          permissionsAdded: after.permissions.filter((p) => !before.permissions.includes(p)),
          permissionsRemoved: before.permissions.filter((p) => !after.permissions.includes(p)),
        }),
        ...scopeChanges(before.scopes, after.scopes),
      },
    });
    return after;
  }

  private async writeGrants(roleId: string, grants: Grants) {
    const { tenantId } = currentMember();
    if (grants.size) await this.db.tx.insert(rolePermissions).values([...grants].map(([permissionCode, scope]) => ({ tenantId, roleId, permissionCode, scope })));
  }

  async remove(id: string) {
    const actor = currentMember();
    const role = await this.get(id);
    if (role.systemKey) throw Errors.forbidden('system_role_locked');
    this.access.assertCanGrant(actor, grantsOfView(role));
    if (role.memberCount > 0) throw Errors.conflict('role_in_use');
    await this.db.tx.delete(roles).where(eq(roles.id, id));
    await this.audit.record({ action: 'role.deleted', entityType: 'role', entityId: id, changes: { name: role.name } });
  }
}
