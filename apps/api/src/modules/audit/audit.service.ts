import { Injectable } from '@nestjs/common';
import { and, desc, eq, lt, or } from 'drizzle-orm';
import { DatabaseService } from '../../db/database.service';
import { auditLog, members, users } from '../../db/schema';
import { requestContext } from '../../common/request-context';
import { Errors } from '../../common/errors';

export interface AuditEntry {
  action: string;
  entityType?: string;
  entityId?: string;
  changes?: Record<string, unknown>;
  /** Defaults to the current member; pass explicitly when there is none yet (e.g. organization creation). */
  actorId?: string | null;
  tenantId?: string;
}

/** Called for every recorded entry, in the same transaction (e.g. to queue webhooks). */
export type AuditListener = (entry: AuditEntry & { tenantId: string; actorId: string | null; occurredAt: Date }) => Promise<void>;

@Injectable()
export class AuditService {
  private readonly listeners: AuditListener[] = [];

  constructor(private readonly db: DatabaseService) {}

  subscribe(listener: AuditListener) {
    this.listeners.push(listener);
  }

  /** Appends to the audit log in the current transaction (rolled back together with the change). */
  async record(entry: AuditEntry): Promise<void> {
    const ctx = requestContext.getStore();
    const tenantId = entry.tenantId ?? ctx?.member?.tenantId;
    if (!tenantId) throw new Error('Audit entry without organization');
    const actorId = entry.actorId === undefined ? (ctx?.member?.id ?? null) : entry.actorId;
    const occurredAt = new Date();
    await this.db.tx.insert(auditLog).values({
      tenantId,
      occurredAt,
      actorType: 'member',
      actorId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      changes: entry.changes,
      ip: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      requestId: ctx?.requestId ?? null,
    });
    for (const l of this.listeners) await l({ ...entry, tenantId, actorId, occurredAt });
  }

  async list(limit: number, cursor?: string) {
    let where;
    if (cursor) {
      const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
      const date = new Date(at ?? '');
      if (!id || Number.isNaN(date.getTime())) throw Errors.badRequest('invalid_cursor');
      where = or(lt(auditLog.occurredAt, date), and(eq(auditLog.occurredAt, date), lt(auditLog.id, id)));
    }
    const rows = await this.db.tx
      .select({
        id: auditLog.id,
        occurredAt: auditLog.occurredAt,
        action: auditLog.action,
        entityType: auditLog.entityType,
        entityId: auditLog.entityId,
        changes: auditLog.changes,
        ip: auditLog.ip,
        actorId: auditLog.actorId,
        actorName: users.fullName,
        actorEmail: users.email,
      })
      .from(auditLog)
      .leftJoin(members, and(eq(members.tenantId, auditLog.tenantId), eq(members.id, auditLog.actorId)))
      .leftJoin(users, eq(users.id, members.userId))
      .where(where)
      .orderBy(desc(auditLog.occurredAt), desc(auditLog.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? Buffer.from(`${last.occurredAt.toISOString()}|${last.id}`, 'utf8').toString('base64url')
        : null;
    return { items, nextCursor };
  }
}
