import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { isWebhookEvent, webhookMatches, type createWebhookSchema, type updateWebhookSchema, type webhookDeliveriesQuerySchema } from '@crm/shared';
import { SecretBox } from '../../common/crypto';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { DatabaseService } from '../../db/database.service';
import { webhookDeliveries, webhookEndpoints, webhookQueue } from '../../db/schema';
import { AuditService, type AuditListener } from '../audit/audit.service';
import { CatalogService } from '../catalog/catalog.service';
import { CompaniesService } from '../crm/companies.service';
import { ContactsService } from '../crm/contacts.service';
import { DealsService } from '../crm/deals.service';
import { FinanceService } from '../finance/finance.service';
import { OrdersService } from '../orders/orders.service';
import { ShippingService } from '../shipping/shipping.service';
import { TelephonyService } from '../telephony/telephony.service';
import { send, signature } from './sender';

type Endpoint = typeof webhookEndpoints.$inferSelect;
/** Retry delays after each failed attempt; after the last one the delivery is failed. */
export const RETRY_DELAYS_MIN = [1, 5, 15, 60, 180, 360, 720];
/** An endpoint is switched off after this many failed attempts in a row. */
export const DISABLE_AFTER_FAILURES = 50;
const LEASE_MIN = 5;
const BATCH = 20;

/** Record types whose current state goes into the payload as `object`. */
const SNAPSHOTS: Record<string, { service: abstract new (...a: never[]) => { get(id: string): Promise<unknown> } }> = {
  company: { service: CompaniesService }, contact: { service: ContactsService }, deal: { service: DealsService },
  order: { service: OrdersService }, invoice: { service: FinanceService }, product: { service: CatalogService }, shipment: { service: ShippingService }, call: { service: TelephonyService },
};

/**
 * Webhooks: endpoints subscribe to events; every audited change that is a public event becomes a delivery in the
 * same transaction; the worker posts deliveries with an HMAC signature and retries with backoff.
 */
@Injectable()
export class WebhooksService implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Webhooks');
  private readonly box: SecretBox;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly moduleRef: ModuleRef,
  ) {
    this.box = new SecretBox(env);
  }

  onModuleInit() {
    this.audit.subscribe(this.onEvent);
  }

  onApplicationBootstrap() {
    if (!this.env.WORKER_ENABLED) return;
    this.timer = setInterval(() => void this.processDue().catch((e: Error) => this.logger.error(e.message)), 5000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  // ---------------------------------------------------------------- administration
  async list() {
    const tx = this.db.tx;
    const rows = await tx.select().from(webhookEndpoints).orderBy(asc(webhookEndpoints.createdAt));
    const stats = rows.length ? await tx.select({ id: webhookDeliveries.endpointId, status: webhookDeliveries.status, n: sql<number>`count(*)::int` })
      .from(webhookDeliveries).where(sql`${webhookDeliveries.createdAt} > now() - interval '7 days'`)
      .groupBy(webhookDeliveries.endpointId, webhookDeliveries.status) : [];
    return rows.map((e) => this.view(e, stats.filter((s) => s.id === e.id)));
  }

  async get(id: string) {
    const found = (await this.list()).find((e) => e.id === id);
    if (!found) throw Errors.notFound('webhook_not_found');
    return found;
  }

  /** Returns the signing secret once; it can be replaced later, not shown again. */
  async create(input: z.output<typeof createWebhookSchema>) {
    const me = currentMember();
    const secret = newSecret();
    const [row] = await this.db.tx.insert(webhookEndpoints).values({
      tenantId: me.tenantId, url: input.url, description: input.description ?? null, events: input.events, secretEnc: this.box.seal(secret), createdBy: me.id,
    }).returning();
    await this.audit.record({ action: 'webhook.created', entityType: 'webhook', entityId: row!.id, changes: { url: input.url, events: input.events } });
    return { ...(await this.get(row!.id)), secret };
  }

  async update(id: string, input: z.output<typeof updateWebhookSchema>) {
    const before = await this.find(id);
    const reactivate = input.isActive === true && !before.isActive;
    await this.db.tx.update(webhookEndpoints).set({ ...input, ...(reactivate && { failureCount: 0, disabledReason: null }) }).where(eq(webhookEndpoints.id, id));
    await this.audit.record({ action: 'webhook.updated', entityType: 'webhook', entityId: id, changes: { url: input.url ?? before.url, ...(input.events && { events: input.events }), ...(input.isActive !== undefined && { isActive: input.isActive }) } });
    return this.get(id);
  }

  async rotateSecret(id: string) {
    const e = await this.find(id);
    const secret = newSecret();
    await this.db.tx.update(webhookEndpoints).set({ secretEnc: this.box.seal(secret) }).where(eq(webhookEndpoints.id, id));
    await this.audit.record({ action: 'webhook.secret_rotated', entityType: 'webhook', entityId: id, changes: { url: e.url } });
    return { ...(await this.get(id)), secret };
  }

  async remove(id: string) {
    const e = await this.find(id);
    await this.db.tx.delete(webhookEndpoints).where(eq(webhookEndpoints.id, id));
    await this.audit.record({ action: 'webhook.deleted', entityType: 'webhook', entityId: id, changes: { url: e.url } });
  }

  /** Queues a test event to one endpoint. */
  async test(id: string) {
    const e = await this.find(id);
    const me = currentMember();
    const eventId = randomUUID();
    const payload = { id: eventId, type: 'webhook.test', occurredAt: new Date().toISOString(), organizationId: me.tenantId, entity: { type: 'webhook', id }, data: {}, object: null };
    return this.enqueue(me.tenantId, [e.id], eventId, 'webhook.test', payload);
  }

  async deliveries(id: string, q: z.output<typeof webhookDeliveriesQuerySchema>) {
    await this.find(id);
    return this.db.tx.select({
      id: webhookDeliveries.id, eventId: webhookDeliveries.eventId, eventType: webhookDeliveries.eventType, status: webhookDeliveries.status,
      attempts: webhookDeliveries.attempts, nextAttemptAt: webhookDeliveries.nextAttemptAt, responseStatus: webhookDeliveries.responseStatus,
      responseBody: webhookDeliveries.responseBody, error: webhookDeliveries.error, createdAt: webhookDeliveries.createdAt, deliveredAt: webhookDeliveries.deliveredAt,
      payload: webhookDeliveries.payload,
    }).from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.endpointId, id), q.status ? eq(webhookDeliveries.status, q.status) : undefined))
      .orderBy(desc(webhookDeliveries.createdAt)).limit(q.limit);
  }

  /** Sends a failed delivery again (once more, from the first attempt's schedule). */
  async retry(deliveryId: string) {
    const tx = this.db.tx;
    const [d] = await tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId));
    if (!d) throw Errors.notFound('webhook_delivery_not_found');
    if (d.status !== 'failed') throw Errors.conflict('webhook_delivery_not_failed');
    await tx.update(webhookDeliveries).set({ status: 'pending', attempts: 0, nextAttemptAt: new Date(), error: null }).where(eq(webhookDeliveries.id, deliveryId));
    await tx.insert(webhookQueue).values({ deliveryId, tenantId: d.tenantId }).onConflictDoNothing();
    return { id: deliveryId, status: 'pending' as const };
  }

  // ---------------------------------------------------------------- events → deliveries
  private readonly onEvent: AuditListener = async (entry) => {
    if (!isWebhookEvent(entry.action)) return;
    const endpoints = await this.db.tx.select({ id: webhookEndpoints.id, events: webhookEndpoints.events }).from(webhookEndpoints).where(eq(webhookEndpoints.isActive, true));
    const targets = endpoints.filter((e) => webhookMatches(e.events, entry.action)).map((e) => e.id);
    if (!targets.length) return;
    const eventId = randomUUID();
    const payload = {
      id: eventId, type: entry.action, occurredAt: entry.occurredAt.toISOString(), organizationId: entry.tenantId,
      entity: { type: entry.entityType ?? null, id: entry.entityId ?? null }, actor: entry.actorId ? { memberId: entry.actorId } : null,
      data: entry.changes ?? {}, object: await this.snapshot(entry.entityType, entry.entityId, entry.action),
    };
    await this.enqueue(entry.tenantId, targets, eventId, entry.action, payload);
  };

  private async snapshot(type: string | undefined, id: string | undefined, action: string) {
    const s = type && SNAPSHOTS[type];
    if (!s || !id || action.endsWith('.deleted')) return null;
    try {
      const svc = this.moduleRef.get(s.service as never, { strict: false }) as { get(id: string): Promise<unknown> };
      return JSON.parse(JSON.stringify(await svc.get(id))) as unknown;
    } catch {
      return null;
    }
  }

  private async enqueue(tenantId: string, endpointIds: string[], eventId: string, eventType: string, payload: Record<string, unknown>) {
    const tx = this.db.tx;
    const rows = await tx.insert(webhookDeliveries).values(endpointIds.map((endpointId) => ({ tenantId, endpointId, eventId, eventType, payload, nextAttemptAt: new Date() })))
      .returning({ id: webhookDeliveries.id });
    await tx.insert(webhookQueue).values(rows.map((r) => ({ deliveryId: r.id, tenantId })));
    return { eventId, deliveries: rows.map((r) => r.id) };
  }

  // ---------------------------------------------------------------- worker
  /** Sends due deliveries of every organization. Safe to run in several processes (rows are leased). */
  async processDue(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      let total = 0;
      for (;;) {
        const due = await this.db.transaction({ tenantId: null }, async (tx) => {
          const { rows } = await tx.execute<{ delivery_id: string; tenant_id: string }>(sql`
            UPDATE platform.webhook_queue q SET due_at = now() + make_interval(mins => ${LEASE_MIN})
             WHERE q.delivery_id IN (SELECT delivery_id FROM platform.webhook_queue WHERE due_at <= now() ORDER BY due_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
            RETURNING q.delivery_id, q.tenant_id`);
          return rows;
        });
        if (!due.length) return total;
        await Promise.all(due.map((d) => this.deliver(d.tenant_id, d.delivery_id).catch((e: Error) => this.logger.error(`delivery ${d.delivery_id}: ${e.message}`))));
        total += due.length;
      }
    } finally {
      this.running = false;
    }
  }

  private async deliver(tenantId: string, deliveryId: string) {
    const job = await this.db.transaction({ tenantId }, async (tx) => {
      const [row] = await tx.select({ d: webhookDeliveries, e: webhookEndpoints }).from(webhookDeliveries)
        .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId)).where(eq(webhookDeliveries.id, deliveryId));
      if (!row || row.d.status !== 'pending') {
        await tx.delete(webhookQueue).where(eq(webhookQueue.deliveryId, deliveryId));
        return null;
      }
      if (!row.e.isActive) {
        await tx.update(webhookDeliveries).set({ status: 'failed', error: 'endpoint_disabled', nextAttemptAt: null }).where(eq(webhookDeliveries.id, deliveryId));
        await tx.delete(webhookQueue).where(eq(webhookQueue.deliveryId, deliveryId));
        return null;
      }
      return { d: row.d, e: row.e, secret: this.box.open(row.e.secretEnc) };
    });
    if (!job) return;

    const body = JSON.stringify(job.d.payload);
    const ts = Math.floor(Date.now() / 1000);
    const result = await send(job.e.url, body, {
      'x-andq-event': job.d.eventType, 'x-andq-event-id': job.d.eventId, 'x-andq-delivery': job.d.id,
      'x-andq-timestamp': String(ts), 'x-andq-signature': signature(job.secret, ts, body),
    }, { allowPrivate: this.env.WEBHOOKS_ALLOW_PRIVATE });

    await this.db.transaction({ tenantId }, async (tx) => {
      const attempts = job.d.attempts + 1;
      const now = new Date();
      if (result.ok) {
        await tx.update(webhookDeliveries).set({ status: 'delivered', attempts, deliveredAt: now, nextAttemptAt: null, responseStatus: result.status, responseBody: result.body, error: null })
          .where(eq(webhookDeliveries.id, deliveryId));
        await tx.update(webhookEndpoints).set({ failureCount: 0, lastSuccessAt: now }).where(eq(webhookEndpoints.id, job.e.id));
        await tx.delete(webhookQueue).where(eq(webhookQueue.deliveryId, deliveryId));
        return;
      }
      const delay = RETRY_DELAYS_MIN[attempts - 1];
      const next = delay === undefined ? null : new Date(now.getTime() + delay * 60_000);
      await tx.update(webhookDeliveries).set({
        status: next ? 'pending' : 'failed', attempts, nextAttemptAt: next, responseStatus: result.status, responseBody: result.body, error: result.error,
      }).where(eq(webhookDeliveries.id, deliveryId));
      if (next) await tx.update(webhookQueue).set({ dueAt: next }).where(eq(webhookQueue.deliveryId, deliveryId));
      else await tx.delete(webhookQueue).where(eq(webhookQueue.deliveryId, deliveryId));
      const failures = job.e.failureCount + 1;
      await tx.update(webhookEndpoints).set({
        failureCount: sql`${webhookEndpoints.failureCount} + 1`, lastFailureAt: now,
        ...(failures >= DISABLE_AFTER_FAILURES && { isActive: false, disabledReason: 'too_many_failures' }),
      }).where(eq(webhookEndpoints.id, job.e.id));
    });
  }

  // ---------------------------------------------------------------- helpers
  private async find(id: string): Promise<Endpoint> {
    const [row] = await this.db.tx.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id));
    if (!row) throw Errors.notFound('webhook_not_found');
    return row;
  }

  private view(e: Endpoint, stats: { status: string; n: number }[]) {
    const n = (s: string) => stats.find((x) => x.status === s)?.n ?? 0;
    return {
      id: e.id, url: e.url, description: e.description, events: e.events, isActive: e.isActive, disabledReason: e.disabledReason,
      failureCount: e.failureCount, lastSuccessAt: e.lastSuccessAt, lastFailureAt: e.lastFailureAt, createdAt: e.createdAt,
      week: { delivered: n('delivered'), failed: n('failed'), pending: n('pending') },
    };
  }
}

const newSecret = () => 'whsec_' + randomBytes(24).toString('base64url');
