import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { createPipelineSchema, updatePipelineSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { deals, pipelines, pipelineStages } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { AuditService } from '../audit/audit.service';

type StageInput = z.output<typeof createPipelineSchema>['stages'][number];

/**
 * Sales pipelines and their stages. A pipeline always has open stages plus exactly one
 * "won" and one "lost" stage; a deal's status follows the kind of its stage.
 */
@Injectable()
export class PipelinesService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  async list() {
    const tx = this.db.tx;
    const rows = await tx.select().from(pipelines).where(isNull(pipelines.deletedAt))
      .orderBy(sql`${pipelines.isDefault} desc`, pipelines.sortOrder, pipelines.name);
    if (!rows.length) return [];
    const stages = await tx.select().from(pipelineStages)
      .where(and(inArray(pipelineStages.pipelineId, rows.map((p) => p.id)), isNull(pipelineStages.deletedAt)))
      .orderBy(pipelineStages.sortOrder);
    const counts = await tx.select({ stageId: deals.stageId, n: count() }).from(deals).where(isNull(deals.deletedAt)).groupBy(deals.stageId);
    return rows.map((p) => ({
      ...p,
      stages: stages.filter((s) => s.pipelineId === p.id).map((s) => ({ ...s, dealCount: counts.find((c) => c.stageId === s.id)?.n ?? 0 })),
    }));
  }

  async get(id: string) {
    const p = (await this.list()).find((x) => x.id === id);
    if (!p) throw Errors.notFound('pipeline_not_found');
    return p;
  }

  async defaultPipeline() {
    const all = await this.list();
    const p = all.find((x) => x.isDefault) ?? all[0];
    if (!p) throw Errors.badRequest('pipeline_not_found');
    return p;
  }

  /** A live stage with its pipeline. */
  async stage(stageId: string) {
    const [s] = await this.db.tx.select({ stage: pipelineStages, pipeline: pipelines }).from(pipelineStages)
      .innerJoin(pipelines, and(eq(pipelines.tenantId, pipelineStages.tenantId), eq(pipelines.id, pipelineStages.pipelineId)))
      .where(and(eq(pipelineStages.id, stageId), isNull(pipelineStages.deletedAt), isNull(pipelines.deletedAt)));
    if (!s) throw Errors.badRequest('stage_not_found');
    return s;
  }

  async create(input: z.output<typeof createPipelineSchema>) {
    const tx = this.db.tx;
    const { tenantId } = currentMember();
    await this.assertNameFree(input.name);
    const [{ n }] = (await tx.select({ n: count() }).from(pipelines).where(isNull(pipelines.deletedAt))) as [{ n: number }];
    const isDefault = input.isDefault || n === 0;
    if (isDefault) await tx.update(pipelines).set({ isDefault: false }).where(eq(pipelines.isDefault, true));
    const [p] = await tx.insert(pipelines).values({ tenantId, name: input.name, currency: input.currency ?? null, isDefault, sortOrder: n }).returning();
    await tx.insert(pipelineStages).values(input.stages.map((s, i) => this.stageRow(s, p!.id, i)));
    await this.audit.record({ action: 'pipeline.created', entityType: 'pipeline', entityId: p!.id, changes: { name: p!.name, stages: input.stages.map((s) => s.name) } });
    return this.get(p!.id);
  }

  async update(id: string, input: z.output<typeof updatePipelineSchema>) {
    const tx = this.db.tx;
    const before = await this.get(id);
    if (input.name && input.name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(input.name, id);
    if (input.isDefault === false && before.isDefault) throw Errors.badRequest('default_pipeline_required');
    if (input.isDefault && !before.isDefault) await tx.update(pipelines).set({ isDefault: false }).where(eq(pipelines.isDefault, true));
    const patch: Partial<typeof pipelines.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.currency !== undefined) patch.currency = input.currency;
    if (input.isDefault !== undefined) patch.isDefault = input.isDefault;
    if (Object.keys(patch).length) await tx.update(pipelines).set(patch).where(eq(pipelines.id, id));
    if (input.stages) await this.syncStages(before, input.stages);
    const after = await this.get(id);
    await this.audit.record({
      action: 'pipeline.updated', entityType: 'pipeline', entityId: id,
      changes: {
        ...(before.name !== after.name && { name: { from: before.name, to: after.name } }),
        ...(input.stages && { stages: { from: before.stages.map((s) => s.name), to: after.stages.map((s) => s.name) } }),
      },
    });
    return after;
  }

  /**
   * Applies an ordered stage list: known ids are updated, new ones created, missing ones archived.
   * A stage with deals cannot be removed or change its kind (the deals' status depends on it).
   */
  private async syncStages(before: Awaited<ReturnType<PipelinesService['get']>>, list: StageInput[]) {
    const tx = this.db.tx;
    const known = new Map(before.stages.map((s) => [s.id, s]));
    for (const s of list) if (s.id && !known.has(s.id)) throw Errors.badRequest('stage_not_found');
    const keep = new Set(list.filter((s) => s.id).map((s) => s.id!));
    for (const old of before.stages) {
      if (!keep.has(old.id) && old.dealCount > 0) throw Errors.conflict('stage_in_use');
    }
    for (const s of list) {
      const old = s.id ? known.get(s.id) : undefined;
      if (old && old.kind !== s.kind && old.dealCount > 0) throw Errors.conflict('stage_kind_locked');
    }
    const removed = before.stages.filter((s) => !keep.has(s.id)).map((s) => s.id);
    if (removed.length) await tx.update(pipelineStages).set({ deletedAt: new Date() }).where(inArray(pipelineStages.id, removed));
    for (const [i, s] of list.entries()) {
      if (s.id) await tx.update(pipelineStages).set({ name: s.name, kind: s.kind, probability: s.probability ?? null, color: s.color, sortOrder: i }).where(eq(pipelineStages.id, s.id));
      else await tx.insert(pipelineStages).values(this.stageRow(s, before.id, i));
    }
  }

  async remove(id: string) {
    const tx = this.db.tx;
    const p = await this.get(id);
    if (p.isDefault) throw Errors.badRequest('default_pipeline_required');
    const [{ n }] = (await tx.select({ n: count() }).from(deals).where(and(eq(deals.pipelineId, id), isNull(deals.deletedAt)))) as [{ n: number }];
    if (n > 0) throw Errors.conflict('pipeline_in_use');
    await tx.update(pipelines).set({ deletedAt: new Date() }).where(eq(pipelines.id, id));
    await this.audit.record({ action: 'pipeline.deleted', entityType: 'pipeline', entityId: id, changes: { name: p.name } });
  }

  private stageRow(s: StageInput, pipelineId: string, i: number) {
    return { tenantId: currentMember().tenantId, pipelineId, name: s.name, kind: s.kind, probability: s.probability ?? null, color: s.color, sortOrder: i };
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const [dup] = await this.db.tx.select({ id: pipelines.id }).from(pipelines)
      .where(and(sql`lower(${pipelines.name}) = lower(${name})`, isNull(pipelines.deletedAt), exceptId ? ne(pipelines.id, exceptId) : undefined));
    if (dup) throw Errors.conflict('pipeline_name_taken');
  }
}
