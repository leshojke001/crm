import { Injectable } from '@nestjs/common';
import { count, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { PERMISSION_CODES, type createRoleSchema, type updateRoleSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { memberRoles, permissions, rolePermissions, roles } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { AuditService } from '../audit/audit.service';
import { AccessService } from './access.service';

@Injectable()
export class RolesService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService, private readonly audit: AuditService) {}

  catalog() {
    return this.db.tx.select().from(permissions).orderBy(permissions.module, permissions.code);
  }

  async list() {
    const tx = this.db.tx;
    const rows = await tx.select().from(roles).orderBy(roles.createdAt);
    const perms = await tx.select({ roleId: rolePermissions.roleId, code: rolePermissions.permissionCode }).from(rolePermissions);
    const counts = await tx.select({ roleId: memberRoles.roleId, n: count() }).from(memberRoles).groupBy(memberRoles.roleId);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      systemKey: r.systemKey,
      permissions: r.systemKey === 'admin' ? [...PERMISSION_CODES] : perms.filter((p) => p.roleId === r.id).map((p) => p.code).sort(),
      memberCount: counts.find((c) => c.roleId === r.id)?.n ?? 0,
      createdAt: r.createdAt,
    }));
  }

  async get(id: string) {
    const role = (await this.list()).find((r) => r.id === id);
    if (!role) throw Errors.notFound('role_not_found');
    return role;
  }

  async create(input: z.output<typeof createRoleSchema>) {
    const actor = currentMember();
    const codes = [...new Set(input.permissions)];
    this.access.assertCanGrant(actor, codes);
    const tx = this.db.tx;
    const [exists] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.name, input.name));
    if (exists) throw Errors.conflict('role_name_taken');
    const [role] = await tx.insert(roles).values({ tenantId: actor.tenantId, name: input.name, description: input.description ?? null }).returning();
    if (codes.length) await tx.insert(rolePermissions).values(codes.map((permissionCode) => ({ tenantId: actor.tenantId, roleId: role!.id, permissionCode })));
    await this.audit.record({ action: 'role.created', entityType: 'role', entityId: role!.id, changes: { name: input.name, permissions: codes } });
    return this.get(role!.id);
  }

  async update(id: string, input: z.output<typeof updateRoleSchema>) {
    const actor = currentMember();
    const before = await this.get(id);
    if (before.systemKey === 'admin') throw Errors.forbidden('system_role_locked');
    if (before.systemKey && input.name !== undefined && input.name !== before.name) throw Errors.forbidden('system_role_rename');
    // A role that is more powerful than the actor cannot be edited by them, and they cannot grant more than they have.
    this.access.assertCanGrant(actor, before.permissions);
    const tx = this.db.tx;
    const patch: Partial<typeof roles.$inferInsert> = {};
    if (input.name !== undefined && input.name !== before.name) {
      const [taken] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.name, input.name));
      if (taken) throw Errors.conflict('role_name_taken');
      patch.name = input.name;
    }
    if (input.description !== undefined) patch.description = input.description;
    if (Object.keys(patch).length) await tx.update(roles).set(patch).where(eq(roles.id, id));
    if (input.permissions) {
      const codes = [...new Set(input.permissions)];
      this.access.assertCanGrant(actor, codes);
      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, id));
      if (codes.length) await tx.insert(rolePermissions).values(codes.map((permissionCode) => ({ tenantId: actor.tenantId, roleId: id, permissionCode })));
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
      },
    });
    return after;
  }

  async remove(id: string) {
    const actor = currentMember();
    const role = await this.get(id);
    if (role.systemKey) throw Errors.forbidden('system_role_locked');
    this.access.assertCanGrant(actor, role.permissions);
    if (role.memberCount > 0) throw Errors.conflict('role_in_use');
    await this.db.tx.delete(roles).where(eq(roles.id, id));
    await this.audit.record({ action: 'role.deleted', entityType: 'role', entityId: id, changes: { name: role.name } });
  }
}
