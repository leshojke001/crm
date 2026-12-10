import { and, eq, inArray, isNull } from 'drizzle-orm';
import { companies, contacts, deals, members, users } from '../../db/schema';
import type { DatabaseService } from '../../db/database.service';
import { Errors } from '../../common/errors';
import { scopeCondition } from '../../common/scope';

/** Record types with an owner, soft deletion and scoped permissions. */
export type ClientKind = 'company' | 'contact' | 'deal';
type RecordTable = typeof companies | typeof contacts | typeof deals;
export const tableOf = (k: ClientKind): RecordTable => (k === 'company' ? companies : k === 'contact' ? contacts : deals);
/** Permission family of a record type: crm.client.* or crm.deal.*. */
const perm = (k: ClientKind, action: 'read' | 'update' | 'delete') => `crm.${k === 'deal' ? 'deal' : 'client'}.${action}`;
const notFound = (k: ClientKind) => Errors.notFound(`${k}_not_found`);

/** Escapes LIKE wildcards in user input. */
export const likePattern = (q: string) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Loads a live (not deleted) client record the member can see, and checks that the given
 * permission's scope covers it: 404 when it is not visible at all, 403 when it is visible
 * but outside the scope of the requested action.
 */
export async function requireClient(db: DatabaseService, kind: ClientKind, id: string, action: 'read' | 'update' | 'delete' = 'read') {
  const t = tableOf(kind);
  const [row] = await db.tx.select({ id: t.id, ownerId: t.ownerId }).from(t)
    .where(and(eq(t.id, id), isNull(t.deletedAt), scopeCondition(perm(kind, 'read'), t.ownerId)));
  if (!row) throw notFound(kind);
  if (action !== 'read' && !(await can(db, kind, id, action))) throw Errors.forbidden('permission_denied');
  return row;
}

export async function isVisible(db: DatabaseService, kind: ClientKind, id: string) {
  const t = tableOf(kind);
  const [row] = await db.tx.select({ id: t.id }).from(t).where(and(eq(t.id, id), isNull(t.deletedAt), scopeCondition(perm(kind, 'read'), t.ownerId)));
  return !!row;
}

export async function can(db: DatabaseService, kind: ClientKind, id: string, action: 'update' | 'delete') {
  const t = tableOf(kind);
  const [ok] = await db.tx.select({ id: t.id }).from(t).where(and(eq(t.id, id), scopeCondition(perm(kind, action), t.ownerId)));
  return !!ok;
}

/** Ids among the given ones that the member may update / delete (for per-row UI hints). */
export async function allowedIds(db: DatabaseService, kind: ClientKind, ids: string[], action: 'update' | 'delete') {
  if (!ids.length) return new Set<string>();
  const t = tableOf(kind);
  const rows = await db.tx.select({ id: t.id }).from(t)
    .where(and(inArray(t.id, ids), scopeCondition(perm(kind, action), t.ownerId)));
  return new Set(rows.map((r) => r.id));
}

/** The responsible employee must be an active member of the organization. */
export async function assertActiveMember(db: DatabaseService, memberId: string) {
  const [m] = await db.tx.select({ status: members.status }).from(members).where(eq(members.id, memberId));
  if (!m || m.status !== 'active') throw Errors.badRequest('owner_not_found');
}

/** Display names of members, for "responsible" / "author" columns. */
export async function memberNames(db: DatabaseService, ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map<string, string>();
  const rows = await db.tx.select({ id: members.id, name: users.fullName }).from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(inArray(members.id, unique));
  return new Map(rows.map((r) => [r.id, r.name]));
}
