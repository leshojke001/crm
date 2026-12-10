import { Injectable } from '@nestjs/common';
import { and, count, eq, inArray, isNull, lte, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { createTaskSchema, taskListQuerySchema, updateTaskSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { companies, contacts, deals, tasks } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { scopeCondition, scopeOf } from '../../common/scope';
import { AuditService } from '../audit/audit.service';
import { assertActiveMember, likePattern, memberNames, requireClient } from './access';

type Task = typeof tasks.$inferSelect;

/** "Today" and "this week" follow the organization's time zone. */
const orgToday = sql`(date_trunc('day', now() AT TIME ZONE (SELECT timezone FROM platform.tenants WHERE id = app.current_tenant_id())) AT TIME ZONE (SELECT timezone FROM platform.tenants WHERE id = app.current_tenant_id()))`;

/**
 * Tasks and reminders. A task is "owned" by its assignee for data scopes, and its creator
 * always sees it too. Linked records (company, contact, deal) must be visible to the member.
 */
@Injectable()
export class TasksService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  private visible() {
    return scopeCondition('task.task.read', tasks.assigneeId, tasks.createdBy);
  }

  async list(q: z.output<typeof taskListQuerySchema>) {
    const tx = this.db.tx;
    const me = currentMember().id;
    const where: (SQL | undefined)[] = [this.visible()];
    if (q.status === 'active') where.push(eq(tasks.status, 'open')); else where.push(eq(tasks.status, q.status));
    if (q.assigneeId) where.push(q.assigneeId === 'none' ? isNull(tasks.assigneeId) : eq(tasks.assigneeId, q.assigneeId === 'me' ? me : q.assigneeId));
    if (q.createdBy) where.push(eq(tasks.createdBy, me));
    if (q.companyId) where.push(eq(tasks.companyId, q.companyId));
    if (q.contactId) where.push(eq(tasks.contactId, q.contactId));
    if (q.dealId) where.push(eq(tasks.dealId, q.dealId));
    if (q.q) where.push(sql`lower(${tasks.title}) LIKE ${likePattern(q.q)}`);
    if (q.due === 'overdue') where.push(sql`${tasks.dueAt} < now()`);
    if (q.due === 'today') where.push(sql`${tasks.dueAt} < ${orgToday} + interval '1 day'`);
    if (q.due === 'week') where.push(sql`${tasks.dueAt} < ${orgToday} + interval '7 days'`);
    if (q.due === 'none') where.push(isNull(tasks.dueAt));
    const cond = and(...where);
    const [{ total }] = (await tx.select({ total: count() }).from(tasks).where(cond)) as [{ total: number }];
    const rows = await tx.select().from(tasks).where(cond)
      .orderBy(sql`${tasks.dueAt} asc nulls last`, tasks.priority, tasks.createdAt)
      .limit(q.limit).offset((q.page - 1) * q.limit);
    return { items: await this.decorate(rows), total, page: q.page, limit: q.limit };
  }

  private async decorate(rows: Task[]) {
    const tx = this.db.tx;
    const ids = (k: 'companyId' | 'contactId' | 'dealId') => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
    const [cos, cts, dls, names, editable] = await Promise.all([
      ids('companyId').length ? tx.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, ids('companyId'))) : [],
      ids('contactId').length ? tx.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone }).from(contacts).where(inArray(contacts.id, ids('contactId'))) : [],
      ids('dealId').length ? tx.select({ id: deals.id, title: deals.title }).from(deals).where(inArray(deals.id, ids('dealId'))) : [],
      memberNames(this.db, rows.flatMap((r) => [r.assigneeId, r.createdBy])),
      rows.length ? tx.select({ id: tasks.id }).from(tasks).where(and(inArray(tasks.id, rows.map((r) => r.id)), scopeCondition('task.task.update', tasks.assigneeId, tasks.createdBy))) : [],
    ]);
    const canDelete = rows.length ? new Set((await tx.select({ id: tasks.id }).from(tasks)
      .where(and(inArray(tasks.id, rows.map((r) => r.id)), scopeCondition('task.task.delete', tasks.assigneeId, tasks.createdBy)))).map((r) => r.id)) : new Set<string>();
    const now = Date.now();
    return rows.map((r) => {
      const ct = cts.find((c) => c.id === r.contactId);
      return {
        ...r,
        overdue: r.status === 'open' && !!r.dueAt && r.dueAt.getTime() < now,
        assigneeName: r.assigneeId ? names.get(r.assigneeId) ?? null : null,
        createdByName: r.createdBy ? names.get(r.createdBy) ?? null : null,
        company: r.companyId ? { id: r.companyId, name: cos.find((c) => c.id === r.companyId)?.name ?? null } : null,
        contact: r.contactId ? { id: r.contactId, name: ct ? [ct.lastName, ct.firstName].filter(Boolean).join(' ') || ct.email || ct.phone : null } : null,
        deal: r.dealId ? { id: r.dealId, title: dls.find((d) => d.id === r.dealId)?.title ?? null } : null,
        canEdit: editable.some((e) => e.id === r.id),
        canDelete: canDelete.has(r.id),
      };
    });
  }

  async get(id: string) {
    const [row] = await this.db.tx.select().from(tasks).where(and(eq(tasks.id, id), this.visible()));
    if (!row) throw Errors.notFound('task_not_found');
    return (await this.decorate([row]))[0]!;
  }

  async create(input: z.output<typeof createTaskSchema>) {
    const me = currentMember();
    const assigneeId = input.assigneeId === undefined ? me.id : input.assigneeId;
    if (assigneeId && assigneeId !== me.id) await assertActiveMember(this.db, assigneeId);
    await this.assertLinks(input);
    const [row] = await this.db.tx.insert(tasks).values({
      ...input, assigneeId, tenantId: me.tenantId, createdBy: me.id,
      dueAt: input.dueAt ? new Date(input.dueAt) : null, remindAt: input.remindAt ? new Date(input.remindAt) : null,
    }).returning();
    return this.get(row!.id);
  }

  async update(id: string, input: z.output<typeof updateTaskSchema>) {
    const tx = this.db.tx;
    const before = await this.get(id);
    if (!before.canEdit) throw Errors.forbidden('permission_denied');
    if (input.assigneeId) await assertActiveMember(this.db, input.assigneeId);
    await this.assertLinks(input);
    const patch: Partial<typeof tasks.$inferInsert> = {
      ...input,
      dueAt: input.dueAt === undefined ? undefined : input.dueAt ? new Date(input.dueAt) : null,
      remindAt: input.remindAt === undefined ? undefined : input.remindAt ? new Date(input.remindAt) : null,
    };
    for (const k of Object.keys(patch) as (keyof typeof patch)[]) if (patch[k] === undefined) delete patch[k];
    if (input.remindAt !== undefined) patch.reminderDismissedAt = null; // a new reminder time shows again
    if (input.status && input.status !== before.status) patch.completedAt = input.status === 'done' ? new Date() : null;
    await tx.update(tasks).set(patch).where(eq(tasks.id, id));
    return this.get(id);
  }

  async remove(id: string) {
    const t = await this.get(id);
    if (!t.canDelete) throw Errors.forbidden('permission_denied');
    await this.db.tx.delete(tasks).where(eq(tasks.id, id));
    await this.audit.record({ action: 'task.deleted', entityType: 'task', entityId: id, changes: { title: t.title } });
  }

  /** Due reminders of the current member plus counters for the header. */
  async reminders() {
    const tx = this.db.tx;
    const me = currentMember().id;
    const rows = await tx.select().from(tasks).where(and(
      eq(tasks.assigneeId, me), eq(tasks.status, 'open'), isNull(tasks.reminderDismissedAt), lte(tasks.remindAt, sql`now()`),
    )).orderBy(tasks.remindAt).limit(50);
    const [{ overdue }] = (await tx.select({ overdue: count() }).from(tasks)
      .where(and(eq(tasks.assigneeId, me), eq(tasks.status, 'open'), sql`${tasks.dueAt} < now()`))) as [{ overdue: number }];
    const [{ today }] = (await tx.select({ today: count() }).from(tasks)
      .where(and(eq(tasks.assigneeId, me), eq(tasks.status, 'open'), sql`${tasks.dueAt} >= now()`, sql`${tasks.dueAt} < ${orgToday} + interval '1 day'`))) as [{ today: number }];
    return { reminders: await this.decorate(rows), overdue, today };
  }

  /** Hides a fired reminder (only for the assignee; the task stays open). */
  async dismissReminder(id: string) {
    const rows = await this.db.tx.update(tasks).set({ reminderDismissedAt: new Date() })
      .where(and(eq(tasks.id, id), eq(tasks.assigneeId, currentMember().id))).returning({ id: tasks.id });
    if (!rows.length) throw Errors.notFound('task_not_found');
  }

  private async assertLinks(v: { companyId?: string | null; contactId?: string | null; dealId?: string | null }) {
    const check = async (kind: 'company' | 'contact' | 'deal', id?: string | null) => {
      if (id) await requireClient(this.db, kind, id).catch(() => { throw Errors.badRequest(`${kind}_not_found`); });
    };
    await check('company', v.companyId);
    await check('contact', v.contactId);
    await check('deal', v.dealId);
  }

  /** Whether the member may see tasks of others at all (for UI filters). */
  canSeeOthers() { return scopeOf('task.task.read') !== 'own'; }
}
