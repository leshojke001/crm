import { Injectable } from '@nestjs/common';
import { and, eq, ilike, or, inArray, SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { updateMemberSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { memberRoles, members, roles, users } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../roles/access.service';
import { StructureService } from '../structure/structure.service';
import { BillingService } from '../platform/billing.service';

@Injectable()
export class MembersService {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService, private readonly audit: AuditService, private readonly structure: StructureService, private readonly billing: BillingService) {}

  async list(q?: string, id?: string, filter: { branchId?: string; departmentId?: string } = {}) {
    const tx = this.db.tx;
    const conditions: SQL[] = [];
    if (id) conditions.push(eq(members.id, id));
    if (filter.branchId) conditions.push(eq(members.branchId, filter.branchId));
    if (filter.departmentId) conditions.push(eq(members.departmentId, filter.departmentId));
    if (q) {
      const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      conditions.push(or(ilike(users.fullName, pattern), ilike(users.email, pattern), ilike(members.position, pattern))!);
    }
    const rows = await tx
      .select({
        id: members.id, userId: members.userId, status: members.status, isOwner: members.isOwner, position: members.position,
        branchId: members.branchId, departmentId: members.departmentId,
        joinedAt: members.joinedAt, fullName: users.fullName, email: users.email, phone: users.phone,
      })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(users.fullName);
    const ids = rows.map((r) => r.id);
    const assigned = ids.length
      ? await tx.select({ memberId: memberRoles.memberId, id: roles.id, name: roles.name, systemKey: roles.systemKey })
          .from(memberRoles)
          .innerJoin(roles, and(eq(roles.tenantId, memberRoles.tenantId), eq(roles.id, memberRoles.roleId)))
          .where(inArray(memberRoles.memberId, ids))
      : [];
    return rows.map((r) => ({
      ...r,
      roles: assigned.filter((a) => a.memberId === r.id).map(({ id, name, systemKey }) => ({ id, name, systemKey })),
    }));
  }

  async get(id: string) {
    const [m] = await this.list(undefined, id);
    if (!m) throw Errors.notFound('member_not_found');
    return m;
  }

  async update(id: string, input: z.output<typeof updateMemberSchema>) {
    const actor = currentMember();
    const target = await this.get(id);
    const touchesAccess = input.roleIds !== undefined || input.status !== undefined;
    if (touchesAccess && target.isOwner) throw Errors.forbidden('owner_locked');
    if (touchesAccess && target.id === actor.id) throw Errors.forbidden('cannot_modify_self');
    // Nobody may manage a member who is more powerful than themselves, or hand out more than they hold.
    if (!actor.isOwner && target.id !== actor.id) {
      this.access.assertCanGrant(actor, await this.access.grantsOfRoles(target.roles.map((r) => r.id)));
    }
    const tx = this.db.tx;
    const changes: Record<string, unknown> = {};
    if (input.roleIds) {
      const roleIds = [...new Set(input.roleIds)];
      this.access.assertCanGrant(actor, await this.access.grantsOfRoles(roleIds));
      await tx.delete(memberRoles).where(eq(memberRoles.memberId, id));
      if (roleIds.length) await tx.insert(memberRoles).values(roleIds.map((roleId) => ({ tenantId: actor.tenantId, memberId: id, roleId })));
      const names = roleIds.length ? await tx.select({ name: roles.name }).from(roles).where(inArray(roles.id, roleIds)) : [];
      changes.roles = { from: target.roles.map((r) => r.name), to: names.map((r) => r.name) };
    }
    const patch: Partial<typeof members.$inferInsert> = {};
    if (input.position !== undefined && input.position !== target.position) {
      patch.position = input.position;
      changes.position = { from: target.position, to: input.position };
    }
    if (input.branchId !== undefined || input.departmentId !== undefined) {
      const branchId = input.branchId !== undefined ? input.branchId : target.branchId;
      const departmentId = input.departmentId !== undefined ? input.departmentId : target.departmentId;
      await this.structure.assertPlacement(branchId, departmentId);
      if (branchId !== target.branchId) { patch.branchId = branchId; changes.branchId = { from: target.branchId, to: branchId }; }
      if (departmentId !== target.departmentId) { patch.departmentId = departmentId; changes.departmentId = { from: target.departmentId, to: departmentId }; }
    }
    if (input.status !== undefined && input.status !== target.status) {
      if (input.status === 'active') await this.billing.assertMemberCapacity(actor.tenantId);
      patch.status = input.status;
      changes.status = { from: target.status, to: input.status };
    }
    if (Object.keys(patch).length) await tx.update(members).set(patch).where(eq(members.id, id));
    if (Object.keys(changes).length) await this.audit.record({ action: 'member.updated', entityType: 'member', entityId: id, changes });
    return this.get(id);
  }
}
