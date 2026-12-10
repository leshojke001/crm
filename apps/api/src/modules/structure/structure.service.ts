import { Injectable } from '@nestjs/common';
import { and, count, eq, isNull, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { requisiteIssues } from '@crm/shared';
import type {
  createBranchSchema, createDepartmentSchema, createLegalEntitySchema,
  updateBranchSchema, updateDepartmentSchema, updateLegalEntitySchema,
} from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { branches, departments, legalEntities, members } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { AuditService } from '../audit/audit.service';

type Row = Record<string, unknown>;

/** Field-level diff for the audit log: { field: { from, to } }. */
function diff(before: Row, after: Row, keys: string[]) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of keys) if (before[k] !== after[k]) out[k] = { from: before[k] ?? null, to: after[k] ?? null };
  return out;
}

/**
 * Legal entities, branches (offices) and departments of an organization.
 * Removal is soft (archived with deleted_at) so that documents keep their references.
 */
@Injectable()
export class StructureService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  // ---------------------------------------------------------------- legal entities
  listLegalEntities() {
    return this.db.tx.select().from(legalEntities).where(isNull(legalEntities.deletedAt)).orderBy(sql`${legalEntities.isDefault} desc`, legalEntities.name);
  }

  private async legalEntity(id: string) {
    const [row] = await this.db.tx.select().from(legalEntities).where(and(eq(legalEntities.id, id), isNull(legalEntities.deletedAt)));
    if (!row) throw Errors.notFound('legal_entity_not_found');
    return row;
  }

  async createLegalEntity(input: z.output<typeof createLegalEntitySchema>) {
    const tx = this.db.tx;
    const { tenantId } = currentMember();
    const [{ n }] = (await tx.select({ n: count() }).from(legalEntities).where(isNull(legalEntities.deletedAt))) as [{ n: number }];
    const isDefault = input.isDefault || n === 0; // the first one becomes the default
    if (isDefault) await tx.update(legalEntities).set({ isDefault: false }).where(eq(legalEntities.isDefault, true));
    await this.assertTaxIdFree(input.countryCode, input.taxId ?? null);
    const [row] = await tx.insert(legalEntities).values({ ...input, tenantId, isDefault, vatNumber: input.vatPayer ? input.vatNumber : (input.vatNumber ?? null) }).returning();
    await this.audit.record({ action: 'legal_entity.created', entityType: 'legal_entity', entityId: row!.id, changes: { name: row!.name, taxId: row!.taxId } });
    return row!;
  }

  async updateLegalEntity(id: string, input: z.output<typeof updateLegalEntitySchema>) {
    const tx = this.db.tx;
    const before = await this.legalEntity(id);
    const merged = { ...before, ...input };
    const issues = requisiteIssues(merged);
    if (issues.length) throw Errors.badRequest('validation_failed', issues.map((i) => ({ ...i, code: 'custom' })));
    if (input.taxId !== undefined || input.countryCode !== undefined) await this.assertTaxIdFree(merged.countryCode, merged.taxId, id);
    if (input.isDefault === false && before.isDefault) throw Errors.badRequest('default_legal_entity_required');
    if (input.isDefault && !before.isDefault) await tx.update(legalEntities).set({ isDefault: false }).where(eq(legalEntities.isDefault, true));
    const [after] = await tx.update(legalEntities).set(input).where(eq(legalEntities.id, id)).returning();
    const changes = diff(before, after!, Object.keys(input));
    if (Object.keys(changes).length) await this.audit.record({ action: 'legal_entity.updated', entityType: 'legal_entity', entityId: id, changes });
    return after!;
  }

  async archiveLegalEntity(id: string) {
    const tx = this.db.tx;
    const le = await this.legalEntity(id);
    const [{ n }] = (await tx.select({ n: count() }).from(branches).where(and(eq(branches.legalEntityId, id), isNull(branches.deletedAt)))) as [{ n: number }];
    if (n > 0) throw Errors.conflict('legal_entity_in_use');
    await tx.update(legalEntities).set({ deletedAt: new Date(), isDefault: false }).where(eq(legalEntities.id, id));
    if (le.isDefault) {
      // promote the oldest remaining one so that documents always have a default seller
      const [next] = await tx.select({ id: legalEntities.id }).from(legalEntities).where(isNull(legalEntities.deletedAt)).orderBy(legalEntities.createdAt).limit(1);
      if (next) await tx.update(legalEntities).set({ isDefault: true }).where(eq(legalEntities.id, next.id));
    }
    await this.audit.record({ action: 'legal_entity.archived', entityType: 'legal_entity', entityId: id, changes: { name: le.name } });
  }

  private async assertTaxIdFree(countryCode: string, taxId: string | null, exceptId?: string) {
    if (!taxId) return;
    const [dup] = await this.db.tx.select({ id: legalEntities.id }).from(legalEntities).where(and(
      eq(legalEntities.countryCode, countryCode), eq(legalEntities.taxId, taxId), isNull(legalEntities.deletedAt),
      exceptId ? ne(legalEntities.id, exceptId) : undefined,
    ));
    if (dup) throw Errors.conflict('tax_id_taken');
  }

  // ---------------------------------------------------------------- branches
  async listBranches() {
    const tx = this.db.tx;
    const rows = await tx.select().from(branches).where(isNull(branches.deletedAt)).orderBy(sql`${branches.isMain} desc`, branches.name);
    const counts = await tx.select({ id: members.branchId, n: count() }).from(members).where(eq(members.status, 'active')).groupBy(members.branchId);
    return rows.map((b) => ({ ...b, memberCount: counts.find((c) => c.id === b.id)?.n ?? 0 }));
  }

  private async branch(id: string) {
    const [row] = await this.db.tx.select().from(branches).where(and(eq(branches.id, id), isNull(branches.deletedAt)));
    if (!row) throw Errors.notFound('branch_not_found');
    return row;
  }

  async createBranch(input: z.output<typeof createBranchSchema>) {
    const tx = this.db.tx;
    const { tenantId } = currentMember();
    if (input.legalEntityId) await this.legalEntity(input.legalEntityId);
    const [{ n }] = (await tx.select({ n: count() }).from(branches).where(isNull(branches.deletedAt))) as [{ n: number }];
    const isMain = input.isMain || n === 0;
    if (isMain) await tx.update(branches).set({ isMain: false }).where(eq(branches.isMain, true));
    await this.assertBranchNameFree(input.name);
    const [row] = await tx.insert(branches).values({ ...input, tenantId, isMain }).returning();
    await this.audit.record({ action: 'branch.created', entityType: 'branch', entityId: row!.id, changes: { name: row!.name } });
    return row!;
  }

  async updateBranch(id: string, input: z.output<typeof updateBranchSchema>) {
    const tx = this.db.tx;
    const before = await this.branch(id);
    if (input.legalEntityId) await this.legalEntity(input.legalEntityId);
    if (input.name && input.name.toLowerCase() !== before.name.toLowerCase()) await this.assertBranchNameFree(input.name);
    if (input.isMain === false && before.isMain) throw Errors.badRequest('main_branch_required');
    if (input.isMain && !before.isMain) await tx.update(branches).set({ isMain: false }).where(eq(branches.isMain, true));
    const [after] = await tx.update(branches).set(input).where(eq(branches.id, id)).returning();
    const changes = diff(before, after!, Object.keys(input));
    if (Object.keys(changes).length) await this.audit.record({ action: 'branch.updated', entityType: 'branch', entityId: id, changes });
    return after!;
  }

  async archiveBranch(id: string) {
    const tx = this.db.tx;
    const b = await this.branch(id);
    const [{ n }] = (await tx.select({ n: count() }).from(members).where(eq(members.branchId, id))) as [{ n: number }];
    const [{ d }] = (await tx.select({ d: count() }).from(departments).where(and(eq(departments.branchId, id), isNull(departments.deletedAt)))) as [{ d: number }];
    if (n > 0 || d > 0) throw Errors.conflict('branch_in_use');
    await tx.update(branches).set({ deletedAt: new Date(), isMain: false }).where(eq(branches.id, id));
    if (b.isMain) {
      const [next] = await tx.select({ id: branches.id }).from(branches).where(isNull(branches.deletedAt)).orderBy(branches.createdAt).limit(1);
      if (next) await tx.update(branches).set({ isMain: true }).where(eq(branches.id, next.id));
    }
    await this.audit.record({ action: 'branch.archived', entityType: 'branch', entityId: id, changes: { name: b.name } });
  }

  private async assertBranchNameFree(name: string) {
    const [dup] = await this.db.tx.select({ id: branches.id }).from(branches)
      .where(and(sql`lower(${branches.name}) = lower(${name})`, isNull(branches.deletedAt)));
    if (dup) throw Errors.conflict('branch_name_taken');
  }

  // ---------------------------------------------------------------- departments
  async listDepartments() {
    const tx = this.db.tx;
    const rows = await tx.select().from(departments).where(isNull(departments.deletedAt)).orderBy(departments.name);
    const counts = await tx.select({ id: members.departmentId, n: count() }).from(members).where(eq(members.status, 'active')).groupBy(members.departmentId);
    return rows.map((d) => ({ ...d, memberCount: counts.find((c) => c.id === d.id)?.n ?? 0 }));
  }

  async department(id: string) {
    const [row] = await this.db.tx.select().from(departments).where(and(eq(departments.id, id), isNull(departments.deletedAt)));
    if (!row) throw Errors.notFound('department_not_found');
    return row;
  }

  private async checkDepartmentRefs(input: { branchId?: string | null; parentId?: string | null; headMemberId?: string | null }, selfId?: string) {
    if (input.branchId) await this.branch(input.branchId);
    if (input.headMemberId) {
      const [m] = await this.db.tx.select({ id: members.id }).from(members).where(eq(members.id, input.headMemberId));
      if (!m) throw Errors.badRequest('member_not_found');
    }
    if (input.parentId) {
      await this.department(input.parentId);
      if (selfId) {
        // the new parent must not be the department itself or one of its descendants
        const { rows } = await this.db.tx.execute<{ id: string }>(sql`
          with recursive sub as (
            select id from app.departments where id = ${selfId}
            union all
            select d.id from app.departments d join sub on d.parent_id = sub.id where d.deleted_at is null
          ) select id from sub where id = ${input.parentId}`);
        if (rows.length) throw Errors.badRequest('department_cycle');
      }
    }
  }

  async createDepartment(input: z.output<typeof createDepartmentSchema>) {
    const { tenantId } = currentMember();
    await this.checkDepartmentRefs(input);
    const [row] = await this.db.tx.insert(departments).values({ ...input, tenantId }).returning();
    await this.audit.record({ action: 'department.created', entityType: 'department', entityId: row!.id, changes: { name: row!.name } });
    return row!;
  }

  async updateDepartment(id: string, input: z.output<typeof updateDepartmentSchema>) {
    const before = await this.department(id);
    await this.checkDepartmentRefs(input, id);
    const [after] = await this.db.tx.update(departments).set(input).where(eq(departments.id, id)).returning();
    const changes = diff(before, after!, Object.keys(input));
    if (Object.keys(changes).length) await this.audit.record({ action: 'department.updated', entityType: 'department', entityId: id, changes });
    return after!;
  }

  async archiveDepartment(id: string) {
    const tx = this.db.tx;
    const d = await this.department(id);
    const [{ n }] = (await tx.select({ n: count() }).from(members).where(eq(members.departmentId, id))) as [{ n: number }];
    const [{ c }] = (await tx.select({ c: count() }).from(departments).where(and(eq(departments.parentId, id), isNull(departments.deletedAt)))) as [{ c: number }];
    if (n > 0 || c > 0) throw Errors.conflict('department_in_use');
    await tx.update(departments).set({ deletedAt: new Date() }).where(eq(departments.id, id));
    await this.audit.record({ action: 'department.archived', entityType: 'department', entityId: id, changes: { name: d.name } });
  }

  /** Used by members: a branch/department must exist (and not be archived). */
  async assertPlacement(branchId: string | null | undefined, departmentId: string | null | undefined) {
    if (branchId) await this.branch(branchId);
    if (departmentId) {
      const dep = await this.department(departmentId);
      if (branchId && dep.branchId && dep.branchId !== branchId) throw Errors.badRequest('department_branch_mismatch');
    }
  }
}
