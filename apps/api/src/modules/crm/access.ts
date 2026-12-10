import { and, eq, inArray, isNull } from 'drizzle-orm';
import { companies, contacts, members, users } from '../../db/schema';
import type { DatabaseService } from '../../db/database.service';
import { Errors } from '../../common/errors';
import { scopeCondition } from '../../common/scope';

export type ClientTable = typeof companies | typeof contacts;
export type ClientKind = 'company' | 'contact';
export const tableOf = (k: ClientKind): ClientTable => (k === 'company' ? companies : contacts);
const notFound = (k: ClientKind) => Errors.notFound(k === 'company' ? 'company_not_found' : 'contact_not_found');

/** Escapes LIKE wildcards in user input. */
export const likePattern = (q: string) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Loads a live (not deleted) client record the member can see, and checks that the given
 * permission's scope covers it: 404 when it is not visible at all, 403 when it is visible
 * but outside the scope of the requested action.
 */
export async function requireClient(db: DatabaseService, kind: ClientKind, id: string, action: 'read' | 'update' | 'delete' = 'read') {
  const t = tableOf(kind);
  const [row] = await db.tx.select({ id: t.id, ownerId: t.ownerId, customFields: t.customFields }).from(t)
    .where(and(eq(t.id, id), isNull(t.deletedAt), scopeCondition('crm.client.read', t.ownerId)));
  if (!row) throw notFound(kind);
  if (action !== 'read' && !(await can(db, kind, id, action))) throw Errors.forbidden('permission_denied');
  return row;
}

export async function isVisible(db: DatabaseService, kind: ClientKind, id: string) {
  const t = tableOf(kind);
  const [row] = await db.tx.select({ id: t.id }).from(t).where(and(eq(t.id, id), isNull(t.deletedAt), scopeCondition('crm.client.read', t.ownerId)));
  return !!row;
}

export async function can(db: DatabaseService, kind: ClientKind, id: string, action: 'update' | 'delete') {
  const t = tableOf(kind);
  const [ok] = await db.tx.select({ id: t.id }).from(t).where(and(eq(t.id, id), scopeCondition(`crm.client.${action}`, t.ownerId)));
  return !!ok;
}

/** Ids among the given ones that the member may update / delete (for per-row UI hints). */
export async function allowedIds(db: DatabaseService, kind: ClientKind, ids: string[], action: 'update' | 'delete') {
  if (!ids.length) return new Set<string>();
  const t = tableOf(kind);
  const rows = await db.tx.select({ id: t.id }).from(t)
    .where(and(inArray(t.id, ids), scopeCondition(`crm.client.${action}`, t.ownerId)));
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
