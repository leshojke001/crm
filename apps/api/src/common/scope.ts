import { eq, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Scope } from '@crm/shared';
import { currentMember } from './request-context';

/** The member's scope for a permission, or null when they do not hold it. */
export function scopeOf(code: string): Scope | null {
  const m = currentMember();
  if (!m.permissions.has(code)) return null;
  return m.scopes.get(code) ?? 'all';
}

/**
 * SQL condition limiting records (by their responsible employee) to the member's scope:
 * own — the member is responsible; department — responsible is in the member's department or
 * any department below it; branch — responsible works in the member's branch.
 * A member without a department / branch falls back to 'own'. Returns undefined for 'all'.
 * Records without a responsible employee are visible only with scope 'all'.
 */
export function scopeCondition(code: string, ownerCol: AnyPgColumn, ...alsoMine: AnyPgColumn[]): SQL | undefined {
  const m = currentMember();
  const scope = scopeOf(code);
  if (scope === null) return sql`false`;
  if (scope === 'all') return undefined;
  // e.g. a task is also the creator's own
  const own = alsoMine.length ? sql`(${sql.join([eq(ownerCol, m.id), ...alsoMine.map((c) => eq(c, m.id))], sql` OR `)})` : eq(ownerCol, m.id);
  if (scope === 'department' && m.departmentId) {
    return sql`(${own} OR ${ownerCol} IN (
      WITH RECURSIVE d AS (
        SELECT id FROM app.departments WHERE id = ${m.departmentId}
        UNION SELECT c.id FROM app.departments c JOIN d ON c.parent_id = d.id
      )
      SELECT mm.id FROM app.members mm WHERE mm.department_id IN (SELECT id FROM d)))`;
  }
  if (scope === 'branch' && m.branchId) {
    return sql`(${own} OR ${ownerCol} IN (SELECT mm.id FROM app.members mm WHERE mm.branch_id = ${m.branchId}))`;
  }
  return own;
}
