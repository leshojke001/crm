import { Injectable } from '@nestjs/common';
import { and, desc, eq, lt, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { createActivitySchema, createNoteSchema, timelineQuerySchema, updateNoteSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { activities, notes } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { AuditService } from '../audit/audit.service';
import { can, memberNames, requireClient, type ClientKind } from './access';

interface Ref { companyId?: string; contactId?: string }
const target = (r: Ref): [ClientKind, string] => (r.companyId ? ['company', r.companyId] : ['contact', r.contactId!]);

/**
 * Notes and interaction history (calls, meetings, e-mails...) of clients.
 * Reading needs access to the record; writing needs edit rights on it. A note can be
 * rewritten only by its author; notes and activities can be removed by their author or
 * by whoever may delete the record itself.
 */
@Injectable()
export class TimelineService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  async list(q: z.output<typeof timelineQuerySchema>) {
    const [kind, id] = target(q);
    await requireClient(this.db, kind, id);
    const tx = this.db.tx;
    const before = q.before ? new Date(q.before) : undefined;
    const noteWhere: SQL = kind === 'company' ? eq(notes.companyId, id) : eq(notes.contactId, id);
    const actWhere: SQL = kind === 'company' ? eq(activities.companyId, id) : eq(activities.contactId, id);
    const [pinned, noteRows, actRows] = await Promise.all([
      before ? Promise.resolve([]) : tx.select().from(notes).where(and(noteWhere, eq(notes.isPinned, true))).orderBy(desc(notes.createdAt)),
      tx.select().from(notes).where(and(noteWhere, eq(notes.isPinned, false), before && lt(notes.createdAt, before))).orderBy(desc(notes.createdAt)).limit(q.limit),
      tx.select().from(activities).where(and(actWhere, before && lt(activities.occurredAt, before))).orderBy(desc(activities.occurredAt)).limit(q.limit),
    ]);
    const merged = [
      ...noteRows.map((n) => ({ type: 'note' as const, at: n.createdAt, ...n })),
      ...actRows.map((a) => ({ type: 'activity' as const, at: a.occurredAt, ...a })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, q.limit);
    const names = await memberNames(this.db, [...pinned.map((n) => n.authorId), ...merged.map((x) => (x.type === 'note' ? x.authorId : x.memberId))]);
    const me = currentMember().id;
    const canDelete = await can(this.db, kind, id, 'delete');
    const canUpdate = await can(this.db, kind, id, 'update');
    const decorate = <T extends { type: 'note' | 'activity'; authorId?: string | null; memberId?: string | null }>(x: T) => {
      const author = x.type === 'note' ? x.authorId : x.memberId;
      return {
        ...x,
        authorName: author ? names.get(author) ?? null : null,
        canEdit: x.type === 'note' && author === me && canUpdate,
        canDelete: (author === me && canUpdate) || canDelete,
      };
    };
    const last = merged[merged.length - 1];
    return {
      pinned: pinned.map((n) => decorate({ type: 'note' as const, at: n.createdAt, ...n })),
      items: merged.map(decorate),
      nextBefore: merged.length === q.limit && last ? last.at.toISOString() : null,
    };
  }

  async createNote(input: z.output<typeof createNoteSchema>) {
    await requireClient(this.db, ...target(input), 'update');
    const me = currentMember();
    const [row] = await this.db.tx.insert(notes).values({ ...input, tenantId: me.tenantId, authorId: me.id }).returning();
    return row!;
  }

  async updateNote(id: string, input: z.output<typeof updateNoteSchema>) {
    const note = await this.note(id);
    await requireClient(this.db, ...target(note), 'update');
    if (input.body !== undefined && note.authorId !== currentMember().id) throw Errors.forbidden('note_not_author');
    const [row] = await this.db.tx.update(notes).set(input).where(eq(notes.id, id)).returning();
    return row!;
  }

  async removeNote(id: string) {
    const note = await this.note(id);
    await this.assertCanRemove(note, note.authorId);
    await this.db.tx.delete(notes).where(eq(notes.id, id));
    const [kind, recordId] = target(note);
    await this.audit.record({ action: 'note.deleted', entityType: kind, entityId: recordId, changes: { body: note.body.slice(0, 500) } });
  }

  async createActivity(input: z.output<typeof createActivitySchema>) {
    await requireClient(this.db, ...target(input), 'update');
    const me = currentMember();
    const { occurredAt, ...rest } = input;
    const [row] = await this.db.tx.insert(activities).values({
      ...rest, occurredAt: occurredAt ? new Date(occurredAt) : new Date(), tenantId: me.tenantId, memberId: me.id,
    }).returning();
    return row!;
  }

  async removeActivity(id: string) {
    const [a] = await this.db.tx.select().from(activities).where(eq(activities.id, id));
    if (!a || !(a.companyId || a.contactId)) throw Errors.notFound('activity_not_found');
    const ref = { companyId: a.companyId ?? undefined, contactId: a.contactId ?? undefined };
    await this.assertCanRemove(ref, a.memberId);
    await this.db.tx.delete(activities).where(eq(activities.id, id));
    const [kind, recordId] = target(ref);
    await this.audit.record({ action: 'activity.deleted', entityType: kind, entityId: recordId, changes: { kind: a.kind, subject: a.subject } });
  }

  private async note(id: string) {
    const [n] = await this.db.tx.select().from(notes).where(eq(notes.id, id));
    if (!n) throw Errors.notFound('note_not_found');
    return { ...n, companyId: n.companyId ?? undefined, contactId: n.contactId ?? undefined };
  }

  private async assertCanRemove(ref: Ref, authorId: string | null) {
    const [kind, id] = target(ref);
    await requireClient(this.db, kind, id);
    const mine = authorId === currentMember().id && (await can(this.db, kind, id, 'update'));
    if (!mine && !(await can(this.db, kind, id, 'delete'))) throw Errors.forbidden('permission_denied');
  }
}
