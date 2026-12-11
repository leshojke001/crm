import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { automationConditions, isAutomationEvent, type createAutomationRuleSchema, type updateAutomationRuleSchema } from '@crm/shared';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import {
  automationRules, calls, companies, contacts, deals, invoices, members, orders, pipelineStages, shipments, tasks,
  type AutomationConditions, type AutomationParams,
} from '../../db/schema';
import { AuditService, type AuditListener } from '../audit/audit.service';
import { assertActiveMember, memberNames } from '../crm/access';

type Rule = typeof automationRules.$inferSelect;
type Input = z.output<typeof createAutomationRuleSchema>;

/** What a rule knows about the record that triggered it. */
export interface Subject {
  name: string;
  client: string | null;
  ownerId: string | null;
  amount: number | null;
  currency: string | null;
  phone: string | null;
  status: string | null;
  pipelineId?: string | null;
  stageId?: string | null;
  companyId: string | null;
  contactId: string | null;
  dealId: string | null;
}

const money = (v: number, cur: string | null) => `${v.toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u00a0\u202f]/g, ' ')}${cur ? ` ${cur}` : ''}`;
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
const personName = (c: { lastName: string | null; firstName: string | null; email?: string | null; phone?: string | null }) =>
  [c.lastName, c.firstName].filter(Boolean).join(' ') || c.email || c.phone || '—';

/** Fills {{name}}, {{client}}, {{amount}}, {{phone}}, {{status}}; unknown values become empty. */
export function fillTemplate(text: string, s: Subject) {
  const values: Record<string, string> = {
    name: s.name, client: s.client ?? '', amount: s.amount === null ? '' : money(s.amount, s.currency), phone: s.phone ?? '', status: s.status ?? '',
  };
  return text.replace(/\{\{\s*(name|client|amount|phone|status)\s*\}\}/g, (_, k: string) => values[k] ?? '').replace(/[ \t]{2,}/g, ' ').trim();
}

/** Whether the rule's conditions hold (conditions that do not apply to the event are ignored). */
export function conditionsHold(event: string, c: AutomationConditions, s: Subject) {
  const used = automationConditions(event);
  if (used.includes('pipelineId') && c.pipelineId && s.pipelineId !== c.pipelineId) return false;
  if (used.includes('stageId') && c.stageId && s.stageId !== c.stageId) return false;
  if (used.includes('minAmount') && c.minAmount != null && (s.amount === null || s.amount < c.minAmount)) return false;
  if (used.includes('shipmentStatus') && c.shipmentStatus && s.status !== c.shipmentStatus) return false;
  return true;
}

/**
 * Automation rules: "when <event> happens [and conditions hold] → create a task". Rules run on audited events in the
 * same transaction as the change, each in its own savepoint, so a broken rule is recorded and never fails the change.
 */
@Injectable()
export class AutomationService implements OnModuleInit {
  private readonly logger = new Logger('Automation');

  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  onModuleInit() {
    this.audit.subscribe(this.onEvent);
  }

  // ---------------------------------------------------------------- administration
  async list() {
    const rows = await this.db.tx.select().from(automationRules).orderBy(asc(automationRules.createdAt));
    const names = await memberNames(this.db, rows.flatMap((r) => [r.params.memberId, r.createdBy]));
    return rows.map((r) => this.view(r, names));
  }

  async get(id: string) {
    const r = await this.find(id);
    return this.view(r, await memberNames(this.db, [r.params.memberId, r.createdBy]));
  }

  async create(input: Input) {
    const me = currentMember();
    if (input.assignee === 'member') await assertActiveMember(this.db, input.memberId!);
    const [row] = await this.db.tx.insert(automationRules).values({
      tenantId: me.tenantId, name: input.name, event: input.event, conditions: this.conditions(input.event, input.conditions), params: this.params(input),
      isActive: input.isActive, createdBy: me.id,
    }).returning();
    await this.audit.record({ action: 'automation.created', entityType: 'automation_rule', entityId: row!.id, changes: { name: input.name, event: input.event } });
    return this.get(row!.id);
  }

  async update(id: string, input: z.output<typeof updateAutomationRuleSchema>) {
    const before = await this.find(id);
    const merged = { ...before.params, ...this.pick(input) } as AutomationParams;
    if (merged.assignee !== 'member') merged.memberId = null;
    if (merged.assignee === 'member') {
      if (!merged.memberId) throw Errors.badRequest('validation_failed', [{ path: 'memberId', code: 'custom', message: 'field_required' }]);
      if (input.memberId || input.assignee) await assertActiveMember(this.db, merged.memberId);
    }
    const event = input.event ?? before.event;
    await this.db.tx.update(automationRules).set({
      ...(input.name !== undefined && { name: input.name }), event,
      conditions: this.conditions(event, input.conditions ?? before.conditions), params: merged,
      ...(input.isActive !== undefined && { isActive: input.isActive, ...(input.isActive && { lastError: null, lastErrorAt: null }) }),
    }).where(eq(automationRules.id, id));
    await this.audit.record({ action: 'automation.updated', entityType: 'automation_rule', entityId: id, changes: { name: input.name ?? before.name, ...(input.isActive !== undefined && { isActive: input.isActive }) } });
    return this.get(id);
  }

  async remove(id: string) {
    const r = await this.find(id);
    await this.db.tx.delete(automationRules).where(eq(automationRules.id, id));
    await this.audit.record({ action: 'automation.deleted', entityType: 'automation_rule', entityId: id, changes: { name: r.name } });
  }

  private async find(id: string) {
    const [r] = await this.db.tx.select().from(automationRules).where(eq(automationRules.id, id));
    if (!r) throw Errors.notFound('automation_rule_not_found');
    return r;
  }

  private view(r: Rule, names: Map<string, string>) {
    return {
      id: r.id, name: r.name, event: r.event, conditions: r.conditions, ...r.params,
      member: r.params.memberId ? { id: r.params.memberId, name: names.get(r.params.memberId) ?? null } : null,
      isActive: r.isActive, runs: r.runs, lastRunAt: r.lastRunAt, lastError: r.lastError, lastErrorAt: r.lastErrorAt,
      createdBy: r.createdBy ? { id: r.createdBy, name: names.get(r.createdBy) ?? null } : null, createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
  }

  /** Keeps only the conditions that apply to the event. */
  private conditions(event: string, c: AutomationConditions): AutomationConditions {
    const out: AutomationConditions = {};
    for (const k of automationConditions(event)) if (c[k] !== undefined && c[k] !== null && c[k] !== '') (out as Record<string, unknown>)[k] = c[k];
    if (out.stageId && !out.pipelineId) delete out.stageId;
    return out;
  }

  private params(i: Input): AutomationParams {
    return {
      title: i.title, description: i.description ?? null, assignee: i.assignee, memberId: i.assignee === 'member' ? i.memberId ?? null : null,
      dueInHours: i.dueInHours ?? null, priority: i.priority,
    };
  }

  private pick(i: z.output<typeof updateAutomationRuleSchema>): Partial<AutomationParams> {
    const out: Partial<AutomationParams> = {};
    for (const k of ['title', 'description', 'assignee', 'memberId', 'dueInHours', 'priority'] as const) if (i[k] !== undefined) (out as Record<string, unknown>)[k] = i[k];
    return out;
  }

  // ---------------------------------------------------------------- execution
  private readonly onEvent: AuditListener = async (entry) => {
    if (!isAutomationEvent(entry.action) || !entry.entityId) return;
    const tx = this.db.tx;
    const rules = await tx.select().from(automationRules).where(and(eq(automationRules.event, entry.action), eq(automationRules.isActive, true)));
    if (!rules.length) return;
    const subject = await this.subject(entry.action, entry.entityType ?? '', entry.entityId, entry.changes ?? {});
    if (!subject) return;
    for (const rule of rules) {
      if (!conditionsHold(entry.action, rule.conditions, subject)) continue;
      await tx.execute(sql`SAVEPOINT automation_rule`);
      try {
        await this.createTask(rule, subject, entry.actorId);
        await tx.execute(sql`RELEASE SAVEPOINT automation_rule`);
        await tx.update(automationRules).set({ runs: sql`${automationRules.runs} + 1`, lastRunAt: new Date() }).where(eq(automationRules.id, rule.id));
      } catch (e) {
        await tx.execute(sql`ROLLBACK TO SAVEPOINT automation_rule`);
        await tx.execute(sql`RELEASE SAVEPOINT automation_rule`);
        const message = (e as Error).message.slice(0, 500);
        this.logger.warn(`Rule ${rule.id}: ${message}`);
        await tx.update(automationRules).set({ lastError: message, lastErrorAt: new Date() }).where(eq(automationRules.id, rule.id));
      }
    }
  };

  private async createTask(rule: Rule, s: Subject, actorId: string | null) {
    const tx = this.db.tx;
    const p = rule.params;
    const wanted = p.assignee === 'member' ? p.memberId : p.assignee === 'actor' ? actorId ?? s.ownerId : s.ownerId;
    const assigneeId = (await this.activeMember(wanted)) ?? (await this.activeMember(rule.createdBy));
    const title = fillTemplate(p.title, s).slice(0, 300) || rule.name;
    await tx.insert(tasks).values({
      tenantId: rule.tenantId, title, description: p.description ? fillTemplate(p.description, s).slice(0, 10000) : null, priority: p.priority,
      dueAt: p.dueInHours != null ? new Date(Date.now() + p.dueInHours * 3_600_000) : null, assigneeId, createdBy: rule.createdBy,
      dealId: s.dealId, contactId: s.contactId, companyId: s.contactId ? null : s.companyId, automationRuleId: rule.id,
    });
  }

  private async activeMember(id: string | null | undefined) {
    if (!id) return null;
    const [m] = await this.db.tx.select({ id: members.id }).from(members).where(and(eq(members.id, id), eq(members.status, 'active')));
    return m?.id ?? null;
  }

  /** The record behind an event, read directly (rules also run in webhooks and workers without a signed-in member). */
  async subject(event: string, entityType: string, id: string, changes: Record<string, unknown>): Promise<Subject | null> {
    const tx = this.db.tx;
    const clientOf = async (companyId: string | null, contactId: string | null) => {
      if (companyId) return (await tx.select({ n: companies.name }).from(companies).where(eq(companies.id, companyId)))[0]?.n ?? null;
      if (contactId) {
        const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId));
        return c ? personName(c) : null;
      }
      return null;
    };
    const base = { client: null, ownerId: null, amount: null, currency: null, phone: null, status: null, companyId: null, contactId: null, dealId: null };
    switch (entityType) {
      case 'deal': {
        const [d] = await tx.select({ d: deals, stage: pipelineStages.name }).from(deals).innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId)).where(eq(deals.id, id));
        if (!d) return null;
        return {
          ...base, name: d.d.title, client: await clientOf(d.d.companyId, d.d.contactId), ownerId: d.d.ownerId, amount: num(d.d.amount), currency: d.d.currency,
          status: d.stage, pipelineId: d.d.pipelineId, stageId: d.d.stageId, companyId: d.d.companyId, contactId: d.d.contactId, dealId: d.d.id,
        };
      }
      case 'company': {
        const [c] = await tx.select().from(companies).where(eq(companies.id, id));
        return c ? { ...base, name: c.name, client: c.name, ownerId: c.ownerId, phone: c.phone, companyId: c.id } : null;
      }
      case 'contact': {
        const [c] = await tx.select().from(contacts).where(eq(contacts.id, id));
        return c ? { ...base, name: personName(c), client: personName(c), ownerId: c.ownerId, phone: c.phone, contactId: c.id } : null;
      }
      case 'order': {
        const [o] = await tx.select().from(orders).where(eq(orders.id, id));
        if (!o) return null;
        const amount = event === 'order.returned' ? num(changes.amount) : num(o.total);
        return {
          ...base, name: `№ ${o.number}`, client: await clientOf(o.companyId, o.contactId), ownerId: o.ownerId, amount, currency: o.currency, status: o.status,
          companyId: o.companyId, contactId: o.contactId, dealId: o.dealId,
        };
      }
      case 'invoice': {
        const [i] = await tx.select().from(invoices).where(eq(invoices.id, id));
        if (!i) return null;
        const [o] = i.orderId ? await tx.select({ ownerId: orders.ownerId, dealId: orders.dealId }).from(orders).where(eq(orders.id, i.orderId)) : [];
        return {
          ...base, name: `№ ${i.number}`, client: await clientOf(i.companyId, i.contactId), ownerId: o?.ownerId ?? i.createdBy,
          amount: event === 'payment.received' ? num(changes.amount) : num(i.total), currency: i.currency, status: i.status,
          companyId: i.companyId, contactId: i.contactId, dealId: o?.dealId ?? null,
        };
      }
      case 'shipment': {
        const [r] = await tx.select({ s: shipments, o: orders }).from(shipments).innerJoin(orders, eq(orders.id, shipments.orderId)).where(eq(shipments.id, id));
        if (!r) return null;
        return {
          ...base, name: r.s.trackingNumber, client: await clientOf(r.o.companyId, r.o.contactId), ownerId: r.o.ownerId, amount: num(r.o.total), currency: r.o.currency,
          status: typeof changes.to === 'string' ? changes.to : r.s.status, companyId: r.o.companyId, contactId: r.o.contactId, dealId: r.o.dealId,
        };
      }
      case 'call': {
        const [c] = await tx.select().from(calls).where(eq(calls.id, id));
        if (!c) return null;
        const client = await clientOf(c.companyId, c.contactId);
        return { ...base, name: client ?? c.phone, client, ownerId: c.memberId, phone: c.phone, status: c.status, companyId: c.companyId, contactId: c.contactId };
      }
      default:
        return null;
    }
  }
}
