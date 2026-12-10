import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, exists, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { boardQuerySchema, createDealSchema, dealListQuerySchema, moveDealSchema, updateDealSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { companies, contacts, deals, dealStageHistory, dealTags, pipelineStages, tags, tenants } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { scopeCondition } from '../../common/scope';
import { AuditService } from '../audit/audit.service';
import { assertActiveMember, can, isVisible, likePattern, memberNames, requireClient } from './access';
import { diff } from './companies.service';
import { PipelinesService } from './pipelines.service';
import { TagsService } from './tags.service';

type Deal = typeof deals.$inferSelect;
const AUDITED: (keyof Deal)[] = ['title', 'companyId', 'contactId', 'amount', 'currency', 'expectedCloseDate', 'source', 'ownerId'];
const BOARD_LIMIT = 100;

/** Amount as a number (numeric comes from the driver as a string). */
const money = (v: string | null) => (v === null ? null : Number(v));
const contactName = (c: { firstName: string | null; lastName: string | null; email: string | null; phone: string | null }) =>
  [c.lastName, c.firstName].filter(Boolean).join(' ') || c.email || c.phone || '';

@Injectable()
export class DealsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly pipelines: PipelinesService,
    private readonly tagsService: TagsService,
  ) {}

  private baseWhere(f: { q?: string; ownerId?: string; tagId?: string }): (SQL | undefined)[] {
    const where: (SQL | undefined)[] = [isNull(deals.deletedAt), scopeCondition('crm.deal.read', deals.ownerId)];
    if (f.q) where.push(sql`(lower(${deals.title}) LIKE ${likePattern(f.q)} OR ${deals.companyId} IN (SELECT id FROM app.companies WHERE lower(name) LIKE ${likePattern(f.q)}))`);
    if (f.ownerId) where.push(f.ownerId === 'none' ? isNull(deals.ownerId) : eq(deals.ownerId, f.ownerId));
    if (f.tagId) where.push(exists(this.db.tx.select({ x: sql`1` }).from(dealTags).where(and(eq(dealTags.dealId, deals.id), eq(dealTags.tagId, f.tagId)))));
    return where;
  }

  /** Rows with display names of the related company, contact, stage and owner. */
  private async decorate(rows: Deal[]) {
    const tx = this.db.tx;
    const ids = rows.map((r) => r.id);
    const companyIds = [...new Set(rows.map((r) => r.companyId).filter((x): x is string => !!x))];
    const contactIds = [...new Set(rows.map((r) => r.contactId).filter((x): x is string => !!x))];
    const [cos, cts, owners, tagMap, stages] = await Promise.all([
      companyIds.length ? tx.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, companyIds)) : [],
      contactIds.length ? tx.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone }).from(contacts).where(inArray(contacts.id, contactIds)) : [],
      memberNames(this.db, rows.map((r) => r.ownerId)),
      this.tagsOf(ids),
      tx.select({ id: pipelineStages.id, name: pipelineStages.name, kind: pipelineStages.kind, color: pipelineStages.color }).from(pipelineStages)
        .where(inArray(pipelineStages.id, [...new Set(rows.map((r) => r.stageId))].concat('00000000-0000-0000-0000-000000000000'))),
    ]);
    return rows.map((r) => ({
      id: r.id, title: r.title, pipelineId: r.pipelineId, stageId: r.stageId, status: r.status,
      amount: money(r.amount), currency: r.currency, expectedCloseDate: r.expectedCloseDate, closedAt: r.closedAt,
      companyId: r.companyId, companyName: cos.find((c) => c.id === r.companyId)?.name ?? null,
      contactId: r.contactId, contactName: (() => { const c = cts.find((x) => x.id === r.contactId); return c ? contactName(c) : null; })(),
      ownerId: r.ownerId, ownerName: r.ownerId ? owners.get(r.ownerId) ?? null : null,
      stage: stages.find((s) => s.id === r.stageId) ?? null,
      tags: tagMap.get(r.id) ?? [], stageChangedAt: r.stageChangedAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
    }));
  }

  async list(q: z.output<typeof dealListQuerySchema>) {
    const tx = this.db.tx;
    const where = this.baseWhere(q);
    if (q.pipelineId) where.push(eq(deals.pipelineId, q.pipelineId));
    if (q.stageId) where.push(eq(deals.stageId, q.stageId));
    if (q.status) where.push(eq(deals.status, q.status));
    if (q.companyId) where.push(eq(deals.companyId, q.companyId));
    if (q.contactId) where.push(eq(deals.contactId, q.contactId));
    const cond = and(...where);
    const order = {
      created: asc(deals.createdAt), '-created': desc(deals.createdAt), amount: sql`${deals.amount} asc nulls first`, '-amount': sql`${deals.amount} desc nulls last`,
      close: sql`${deals.expectedCloseDate} asc nulls last`, '-close': sql`${deals.expectedCloseDate} desc nulls last`,
      updated: asc(deals.updatedAt), '-updated': desc(deals.updatedAt),
    }[q.sort];
    const [{ total }] = (await tx.select({ total: count() }).from(deals).where(cond)) as [{ total: number }];
    const rows = await tx.select().from(deals).where(cond).orderBy(order, asc(deals.id)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { items: await this.decorate(rows), total, page: q.page, limit: q.limit };
  }

  /** Kanban board of one pipeline: stages with their deals, counts and sums per currency. */
  async board(q: z.output<typeof boardQuerySchema>) {
    const tx = this.db.tx;
    const pipeline = q.pipelineId ? await this.pipelines.get(q.pipelineId) : await this.pipelines.defaultPipeline();
    const cond = and(...this.baseWhere(q), eq(deals.pipelineId, pipeline.id));
    const totals = await tx.select({ stageId: deals.stageId, currency: deals.currency, n: count(), sum: sql<string>`coalesce(sum(${deals.amount}), 0)` })
      .from(deals).where(cond).groupBy(deals.stageId, deals.currency);
    const rows = await tx.select().from(deals).where(cond).orderBy(desc(deals.stageChangedAt));
    const byStage = new Map<string, Deal[]>();
    for (const r of rows) {
      const l = byStage.get(r.stageId) ?? [];
      if (l.length < BOARD_LIMIT) byStage.set(r.stageId, [...l, r]);
    }
    const decorated = await this.decorate([...byStage.values()].flat());
    return {
      pipeline: { id: pipeline.id, name: pipeline.name, currency: pipeline.currency },
      stages: pipeline.stages.map((s) => {
        const t = totals.filter((x) => x.stageId === s.id);
        return {
          id: s.id, name: s.name, kind: s.kind, color: s.color, probability: s.probability,
          count: t.reduce((a, x) => a + x.n, 0),
          sums: t.map((x) => ({ currency: x.currency, amount: Number(x.sum) })).filter((x) => x.amount > 0),
          deals: decorated.filter((d) => d.stageId === s.id),
        };
      }),
    };
  }

  async get(id: string) {
    await requireClient(this.db, 'deal', id);
    const tx = this.db.tx;
    const [row] = await tx.select().from(deals).where(eq(deals.id, id));
    const [d] = await this.decorate([row!]);
    const history = await tx.select().from(dealStageHistory).where(eq(dealStageHistory.dealId, id)).orderBy(desc(dealStageHistory.changedAt));
    const stageIds = [...new Set(history.flatMap((h) => [h.fromStageId, h.toStageId]).filter((x): x is string => !!x))];
    const stageNames = stageIds.length ? await tx.select({ id: pipelineStages.id, name: pipelineStages.name }).from(pipelineStages).where(inArray(pipelineStages.id, stageIds)) : [];
    const names = await memberNames(this.db, [...history.map((h) => h.changedBy), row!.createdBy]);
    const sn = (sid: string | null) => (sid ? stageNames.find((s) => s.id === sid)?.name ?? null : null);
    return {
      ...d!,
      source: row!.source, description: row!.description, lostReason: row!.lostReason,
      createdByName: row!.createdBy ? names.get(row!.createdBy) ?? null : null,
      history: history.map((h) => ({ at: h.changedAt, from: sn(h.fromStageId), to: sn(h.toStageId), by: h.changedBy ? names.get(h.changedBy) ?? null : null })),
      canEdit: await can(this.db, 'deal', id, 'update'),
      canDelete: await can(this.db, 'deal', id, 'delete'),
    };
  }

  async create(input: z.output<typeof createDealSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const { tagIds, pipelineId, stageId, ...data } = input;
    let pipeline, stage;
    if (stageId) {
      ({ pipeline, stage } = await this.pipelines.stage(stageId));
      if (pipelineId && pipelineId !== pipeline.id) throw Errors.badRequest('stage_not_found');
    } else {
      const p = pipelineId ? await this.pipelines.get(pipelineId) : await this.pipelines.defaultPipeline();
      pipeline = p;
      stage = p.stages.find((s) => s.kind === 'open');
      if (!stage) throw Errors.badRequest('stage_not_found');
    }
    const ownerId = data.ownerId === undefined ? me.id : data.ownerId;
    if (ownerId && ownerId !== me.id) await assertActiveMember(this.db, ownerId);
    await this.assertRelated(data.companyId, data.contactId);
    const currency = data.currency ?? pipeline.currency ?? (await this.baseCurrency());
    const tagList = await this.tagsService.assertExist(tagIds ?? []);
    const [row] = await tx.insert(deals).values({
      ...data, amount: data.amount == null ? null : String(data.amount), currency, ownerId, tenantId: me.tenantId, createdBy: me.id,
      pipelineId: pipeline.id, stageId: stage.id, status: stage.kind, closedAt: stage.kind === 'open' ? null : new Date(),
    }).returning();
    await tx.insert(dealStageHistory).values({ tenantId: me.tenantId, dealId: row!.id, fromStageId: null, toStageId: stage.id, changedBy: me.id });
    if (tagList.length) await tx.insert(dealTags).values(tagList.map((tagId) => ({ tenantId: me.tenantId, dealId: row!.id, tagId })));
    await this.audit.record({ action: 'deal.created', entityType: 'deal', entityId: row!.id, changes: { title: row!.title, amount: money(row!.amount), currency } });
    return this.get(row!.id);
  }

  async update(id: string, input: z.output<typeof updateDealSchema>) {
    const tx = this.db.tx;
    await requireClient(this.db, 'deal', id, 'update');
    const [before] = await tx.select().from(deals).where(eq(deals.id, id));
    const { tagIds, ...data } = input;
    if (data.ownerId) await assertActiveMember(this.db, data.ownerId);
    await this.assertRelated(data.companyId, data.contactId);
    const patch: Partial<typeof deals.$inferInsert> = { ...data, amount: data.amount === undefined ? undefined : data.amount === null ? null : String(data.amount) };
    if (patch.amount === undefined) delete patch.amount;
    const [after] = Object.keys(patch).length ? await tx.update(deals).set(patch).where(eq(deals.id, id)).returning() : [before];
    const changes: Record<string, unknown> = diff({ ...before!, amount: money(before!.amount) }, { ...after!, amount: money(after!.amount) }, AUDITED);
    if (tagIds !== undefined) {
      const next = await this.tagsService.assertExist(tagIds);
      const prev = ((await this.tagsOf([id])).get(id) ?? []).map((t) => t.name);
      await tx.delete(dealTags).where(eq(dealTags.dealId, id));
      if (next.length) await tx.insert(dealTags).values(next.map((tagId) => ({ tenantId: after!.tenantId, dealId: id, tagId })));
      const now = ((await this.tagsOf([id])).get(id) ?? []).map((t) => t.name);
      if (prev.join() !== now.join()) changes.tags = { from: prev, to: now };
    }
    if (Object.keys(changes).length) await this.audit.record({ action: 'deal.updated', entityType: 'deal', entityId: id, changes });
    if (!(await isVisible(this.db, 'deal', id))) return { id, ownerId: after!.ownerId, accessLost: true as const };
    return this.get(id);
  }

  /** Moves a deal to a stage (possibly of another pipeline); won / lost stages close the deal. */
  async move(id: string, input: z.output<typeof moveDealSchema>) {
    const tx = this.db.tx;
    await requireClient(this.db, 'deal', id, 'update');
    const [before] = await tx.select().from(deals).where(eq(deals.id, id));
    const { pipeline, stage } = await this.pipelines.stage(input.stageId);
    if (before!.stageId === stage.id) return this.get(id);
    const me = currentMember();
    await tx.update(deals).set({
      pipelineId: pipeline.id, stageId: stage.id, status: stage.kind, stageChangedAt: new Date(),
      closedAt: stage.kind === 'open' ? null : before!.status === stage.kind ? before!.closedAt : new Date(),
      lostReason: stage.kind === 'lost' ? input.lostReason ?? before!.lostReason : null,
    }).where(eq(deals.id, id));
    await tx.insert(dealStageHistory).values({ tenantId: me.tenantId, dealId: id, fromStageId: before!.stageId, toStageId: stage.id, changedBy: me.id });
    const [from] = await tx.select({ name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.id, before!.stageId));
    await this.audit.record({
      action: stage.kind === 'won' ? 'deal.won' : stage.kind === 'lost' ? 'deal.lost' : 'deal.moved', entityType: 'deal', entityId: id,
      changes: { stage: { from: from?.name ?? null, to: stage.name }, ...(stage.kind === 'lost' && input.lostReason && { lostReason: input.lostReason }) },
    });
    return this.get(id);
  }

  async remove(id: string) {
    await requireClient(this.db, 'deal', id, 'delete');
    const [d] = await this.db.tx.update(deals).set({ deletedAt: new Date() }).where(eq(deals.id, id)).returning({ title: deals.title });
    await this.audit.record({ action: 'deal.deleted', entityType: 'deal', entityId: id, changes: { title: d!.title } });
  }

  private async assertRelated(companyId?: string | null, contactId?: string | null) {
    if (companyId) await requireClient(this.db, 'company', companyId).catch(() => { throw Errors.badRequest('company_not_found'); });
    if (contactId) await requireClient(this.db, 'contact', contactId).catch(() => { throw Errors.badRequest('contact_not_found'); });
  }

  private async baseCurrency() {
    const [t] = await this.db.tx.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, currentMember().tenantId));
    return t!.c;
  }

  private async tagsOf(ids: string[]) {
    const out = new Map<string, { id: string; name: string; color: string }[]>();
    if (!ids.length) return out;
    const rows = await this.db.tx.select({ dealId: dealTags.dealId, id: tags.id, name: tags.name, color: tags.color })
      .from(dealTags).innerJoin(tags, and(eq(tags.tenantId, dealTags.tenantId), eq(tags.id, dealTags.tagId)))
      .where(inArray(dealTags.dealId, ids)).orderBy(sql`lower(${tags.name})`);
    for (const r of rows) out.set(r.dealId, [...(out.get(r.dealId) ?? []), { id: r.id, name: r.name, color: r.color }]);
    return out;
  }
}
