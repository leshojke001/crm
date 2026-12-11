import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { FINAL_SHIPMENT_STATUSES, normalizeUaPhone, trackingUrl, type carrierSchema, type createShipmentSchema, type ShipmentStatus } from '@crm/shared';
import { SecretBox } from '../../common/crypto';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { DatabaseService } from '../../db/database.service';
import { orders, shipments, shipmentTracking, shippingCarriers, type NovaPoshtaSettings } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { NovaPoshtaClient, NovaPoshtaError } from './novaposhta';

type Carrier = typeof shippingCarriers.$inferSelect;
type Shipment = typeof shipments.$inferSelect;
const HOUR = 3_600_000;
/** First status check after the delivery note is made, then every few hours. */
const FIRST_CHECK_MS = HOUR;
const CHECK_EVERY_MS = 3 * HOUR;
const RETRY_MS = HOUR;
/** Parcels are not followed longer than this. */
const TRACK_DAYS = 60;
const LEASE_MIN = 10;
const BATCH = 100;

/**
 * Delivery notes (ТТН) for orders through the organization's own Nova Poshta account, and their tracking.
 * The API key is kept encrypted; the worker asks the carrier for statuses of parcels on the way.
 */
@Injectable()
export class ShippingService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Shipping');
  private readonly box: SecretBox;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {
    this.box = new SecretBox(env);
  }

  onApplicationBootstrap() {
    if (!this.env.WORKER_ENABLED) return;
    this.timer = setInterval(() => void this.trackDue().catch((e: Error) => this.logger.error(e.message)), 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  // ---------------------------------------------------------------- carrier account
  async carriers() {
    const rows = await this.db.tx.select().from(shippingCarriers);
    return rows.map((c) => this.carrierView(c));
  }

  async saveCarrier(input: z.output<typeof carrierSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const [existing] = await tx.select().from(shippingCarriers).where(eq(shippingCarriers.kind, input.kind));
    if (!existing && !input.apiKey) throw Errors.badRequest('carrier_key_required');
    const key = input.apiKey || this.box.open(existing!.secretEnc);
    const prev = existing?.settings ?? {};
    const settings: NovaPoshtaSettings = {
      ...prev,
      ...(input.city && { city: input.city }), ...(input.warehouse && { warehouse: input.warehouse }),
      defaultPayer: input.defaultPayer, defaultDescription: input.defaultDescription ?? null, ...(input.defaultWeight && { defaultWeight: input.defaultWeight }),
    };
    if (input.city && !input.warehouse && prev.city?.ref !== input.city.ref) delete settings.warehouse;
    // a new key, or another sender: check it with the carrier and take the sender's contact person
    if (input.apiKey || !prev.senderRef || (input.senderRef && input.senderRef !== prev.senderRef) || (input.contactRef && input.contactRef !== prev.contactRef)) {
      const senders = await this.np(key).senders().catch((e: unknown) => { throw this.carrierError(e); });
      const sender = senders.find((s) => s.ref === (input.senderRef ?? prev.senderRef)) ?? senders[0];
      if (!sender) throw Errors.badRequest('carrier_no_sender');
      const contact = sender.contacts.find((c) => c.ref === (input.contactRef ?? prev.contactRef)) ?? sender.contacts[0];
      if (!contact) throw Errors.badRequest('carrier_no_sender');
      Object.assign(settings, { senderRef: sender.ref, senderName: sender.name, contactRef: contact.ref, contactName: contact.name });
      settings.senderPhone = input.senderPhone ?? normalizeUaPhone(contact.phone) ?? prev.senderPhone;
    } else if (input.senderPhone) settings.senderPhone = input.senderPhone;

    const values = { isActive: input.isActive, settings, ...(input.apiKey && { secretEnc: this.box.seal(input.apiKey) }) };
    let row: Carrier;
    if (existing) [row] = (await tx.update(shippingCarriers).set(values).where(eq(shippingCarriers.id, existing.id)).returning()) as [Carrier];
    else [row] = (await tx.insert(shippingCarriers).values({ ...values, secretEnc: this.box.seal(key), tenantId: me.tenantId, kind: input.kind, createdBy: me.id }).returning()) as [Carrier];
    await this.audit.record({ action: 'shipping_carrier.saved', entityType: 'shipping_carrier', changes: { kind: input.kind, isActive: input.isActive, ...(input.apiKey && { apiKey: 'changed' }) } });
    return this.carrierView(row);
  }

  async removeCarrier(kind: 'novaposhta') {
    const [c] = await this.db.tx.delete(shippingCarriers).where(eq(shippingCarriers.kind, kind)).returning();
    if (!c) throw Errors.notFound('carrier_not_found');
    await this.audit.record({ action: 'shipping_carrier.deleted', entityType: 'shipping_carrier', changes: { kind } });
  }

  /** Senders and contact persons of the connected account (to choose from in the settings). */
  async senders() {
    const c = await this.carrier(false);
    return this.np(this.box.open(c.secretEnc)).senders().catch((e: unknown) => { throw this.carrierError(e); });
  }

  async cities(q: string) {
    const c = await this.carrier(false);
    return this.np(this.box.open(c.secretEnc)).cities(q).catch((e: unknown) => { throw this.carrierError(e); });
  }

  async warehouses(cityRef: string, q: string) {
    const c = await this.carrier(false);
    return this.np(this.box.open(c.secretEnc)).warehouses(cityRef, q).catch((e: unknown) => { throw this.carrierError(e); });
  }

  /** Whether delivery notes can be made (for the order page; no secrets). */
  async available() {
    const rows = await this.db.tx.select().from(shippingCarriers).where(eq(shippingCarriers.isActive, true));
    return rows.filter((c) => this.ready(c.settings)).map((c) => ({
      kind: c.kind, defaultPayer: c.settings.defaultPayer ?? 'recipient', defaultDescription: c.settings.defaultDescription ?? null, defaultWeight: c.settings.defaultWeight ?? null,
    }));
  }

  // ---------------------------------------------------------------- shipments
  async listForOrder(orderId: string) {
    await this.order(orderId);
    const rows = await this.db.tx.select().from(shipments).where(eq(shipments.orderId, orderId)).orderBy(desc(shipments.createdAt));
    return rows.map((s) => this.view(s));
  }

  async get(id: string) {
    return this.view(await this.find(id));
  }

  /** Makes a delivery note with the carrier and keeps it with the order. */
  async create(orderId: string, input: z.output<typeof createShipmentSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const o = await this.order(orderId);
    if (o.status === 'canceled') throw Errors.conflict('order_status_invalid');
    const c = await this.carrier(true);
    const st = c.settings;
    const np = this.np(this.box.open(c.secretEnc));
    const declaredValue = input.declaredValue ?? Math.max(0, Math.round((o.total - o.returnedTotal) * 100) / 100);
    const recipient = { lastName: input.lastName, firstName: input.firstName, middleName: input.middleName ?? null, phone: input.phone, city: input.city, warehouse: input.warehouse };
    const doc = await (async () => {
      const r = await np.recipient(recipient);
      return np.createDocument({
        payer: input.payer, date: new Date(), weight: input.weight, seats: input.seats, declaredValue, description: input.description, orderNumber: String(o.number),
        sender: { ref: st.senderRef!, contactRef: st.contactRef!, phone: st.senderPhone!, cityRef: st.city!.ref, warehouseRef: st.warehouse!.ref },
        recipient: { ...r, phone: input.phone, cityRef: input.city.ref, warehouseRef: input.warehouse.ref, postomat: input.warehouse.postomat },
        codAmount: input.codAmount,
        size: input.length && input.width && input.height ? { length: input.length, width: input.width, height: input.height } : undefined,
      });
    })().catch((e: unknown) => { throw this.carrierError(e); });

    try {
      const [s] = await tx.insert(shipments).values({
        tenantId: me.tenantId, orderId, carrier: c.kind, trackingNumber: doc.number, externalRef: doc.ref, recipient, payer: input.payer, weight: input.weight,
        seats: input.seats, declaredValue, codAmount: input.codAmount ?? null, deliveryCost: doc.cost, estimatedDelivery: doc.estimated, createdBy: me.id,
      }).returning();
      await tx.insert(shipmentTracking).values({ shipmentId: s!.id, tenantId: me.tenantId, dueAt: new Date(Date.now() + FIRST_CHECK_MS) });
      await this.audit.record({ action: 'shipment.created', entityType: 'shipment', entityId: s!.id, changes: { order: o.number, carrier: c.kind, number: doc.number } });
      return this.view(s!);
    } catch (e) {
      // do not leave a delivery note with the carrier that andQ does not know about
      await np.deleteDocument(doc.ref).catch(() => undefined);
      throw e;
    }
  }

  /** Deletes a delivery note that has not been handed in yet. */
  async cancel(id: string) {
    const tx = this.db.tx;
    const s = await this.find(id, true);
    if (s.status !== 'created') throw Errors.conflict('shipment_not_cancelable');
    const c = await this.carrier(false, s.carrier);
    if (s.externalRef) await this.np(this.box.open(c.secretEnc)).deleteDocument(s.externalRef).catch((e: unknown) => { throw this.carrierError(e); });
    const [after] = await tx.update(shipments).set({ status: 'canceled', statusText: null }).where(eq(shipments.id, id)).returning();
    await tx.delete(shipmentTracking).where(eq(shipmentTracking.shipmentId, id));
    await this.audit.record({ action: 'shipment.canceled', entityType: 'shipment', entityId: id, changes: { number: s.trackingNumber } });
    return this.view(after!);
  }

  /** Asks the carrier for the status now. */
  async refresh(id: string) {
    const s = await this.find(id, true);
    const c = await this.carrier(false, s.carrier);
    const [t] = await this.np(this.box.open(c.secretEnc)).track([{ number: s.trackingNumber, phone: c.settings.senderPhone }]).catch((e: unknown) => { throw this.carrierError(e); });
    const after = t ? await this.applyStatus(s, t) : s;
    return this.view(after);
  }

  // ---------------------------------------------------------------- tracking worker
  /** Checks statuses of due parcels of every organization. Safe to run in several processes (rows are leased). */
  async trackDue(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const due = await this.db.transaction({ tenantId: null }, async (tx) => {
        const { rows } = await tx.execute<{ shipment_id: string; tenant_id: string }>(sql`
          UPDATE platform.shipment_tracking q SET due_at = now() + make_interval(mins => ${LEASE_MIN})
           WHERE q.shipment_id IN (SELECT shipment_id FROM platform.shipment_tracking WHERE due_at <= now() ORDER BY due_at LIMIT ${BATCH * 5} FOR UPDATE SKIP LOCKED)
          RETURNING q.shipment_id, q.tenant_id`);
        return rows;
      });
      const byTenant = new Map<string, string[]>();
      for (const d of due) byTenant.set(d.tenant_id, [...(byTenant.get(d.tenant_id) ?? []), d.shipment_id]);
      for (const [tenantId, ids] of byTenant) {
        for (let i = 0; i < ids.length; i += BATCH) {
          await this.trackTenant(tenantId, ids.slice(i, i + BATCH)).catch((e: Error) => this.logger.warn(`tracking ${tenantId}: ${e.message}`));
        }
      }
      return due.length;
    } finally {
      this.running = false;
    }
  }

  private async trackTenant(tenantId: string, ids: string[]) {
    const job = await this.db.transaction({ tenantId }, async (tx) => {
      const rows = await tx.select().from(shipments).where(inArray(shipments.id, ids));
      const [c] = await tx.select().from(shippingCarriers).where(eq(shippingCarriers.kind, 'novaposhta'));
      const stale = rows.filter((s) => FINAL_SHIPMENT_STATUSES.includes(s.status) || s.createdAt.getTime() < Date.now() - TRACK_DAYS * 24 * HOUR);
      const gone = ids.filter((id) => !rows.some((s) => s.id === id));
      if (!c || !c.isActive) gone.push(...rows.map((s) => s.id)); // no account: nothing to ask; tracking resumes on "refresh"
      else gone.push(...stale.map((s) => s.id));
      if (gone.length) await tx.delete(shipmentTracking).where(inArray(shipmentTracking.shipmentId, gone));
      const live = rows.filter((s) => !gone.includes(s.id));
      return live.length && c ? { live, key: this.box.open(c.secretEnc), phone: c.settings.senderPhone } : null;
    });
    if (!job) return;
    let found: Awaited<ReturnType<NovaPoshtaClient['track']>>;
    try {
      found = await this.np(job.key).track(job.live.map((s) => ({ number: s.trackingNumber, phone: job.phone })));
    } catch (e) {
      await this.db.transaction({ tenantId }, (tx) => tx.update(shipmentTracking).set({ dueAt: new Date(Date.now() + RETRY_MS) }).where(inArray(shipmentTracking.shipmentId, job.live.map((s) => s.id))));
      throw e;
    }
    await this.db.transaction({ tenantId }, async () => {
      for (const s of job.live) {
        const t = found.find((x) => x.number === s.trackingNumber);
        if (t) await this.applyStatus(s, t, tenantId);
        else await this.db.tx.update(shipmentTracking).set({ dueAt: new Date(Date.now() + CHECK_EVERY_MS) }).where(eq(shipmentTracking.shipmentId, s.id));
      }
    });
  }

  /** Records a status from the carrier; a change goes to the audit log (and webhooks). */
  private async applyStatus(s: Shipment, t: Awaited<ReturnType<NovaPoshtaClient['track']>>[number], tenantId?: string) {
    const tx = this.db.tx;
    const status: ShipmentStatus = t.status ?? s.status;
    const set: Partial<Shipment> = {
      status, statusCode: t.code.slice(0, 20), statusText: t.text?.slice(0, 300) ?? null, trackedAt: new Date(), lastEvent: t.raw,
      ...(t.estimated && { estimatedDelivery: t.estimated }), ...(t.cost != null && Number.isFinite(t.cost) && { deliveryCost: t.cost }),
      ...(status === 'delivered' && !s.deliveredAt && { deliveredAt: t.receivedAt ?? new Date() }),
    };
    const [after] = await tx.update(shipments).set(set).where(eq(shipments.id, s.id)).returning();
    if (FINAL_SHIPMENT_STATUSES.includes(status)) await tx.delete(shipmentTracking).where(eq(shipmentTracking.shipmentId, s.id));
    else {
      await tx.insert(shipmentTracking).values({ shipmentId: s.id, tenantId: s.tenantId, dueAt: new Date(Date.now() + CHECK_EVERY_MS) })
        .onConflictDoUpdate({ target: shipmentTracking.shipmentId, set: { dueAt: new Date(Date.now() + CHECK_EVERY_MS) } });
    }
    if (status !== s.status) {
      await this.audit.record({
        action: 'shipment.status_changed', entityType: 'shipment', entityId: s.id, changes: { number: s.trackingNumber, from: s.status, to: status, text: set.statusText },
        ...(tenantId && { tenantId, actorId: null }),
      });
    }
    return after!;
  }

  // ---------------------------------------------------------------- helpers
  private async order(id: string) {
    const [o] = await this.db.tx.select({ id: orders.id, number: orders.number, status: orders.status, total: orders.total, returnedTotal: orders.returnedTotal })
      .from(orders).where(eq(orders.id, id));
    if (!o) throw Errors.notFound('order_not_found');
    return o;
  }

  private async find(id: string, lock = false) {
    const q = this.db.tx.select().from(shipments).where(eq(shipments.id, id));
    const [s] = lock ? await q.for('update') : await q;
    if (!s) throw Errors.notFound('shipment_not_found');
    return s;
  }

  private async carrier(ready: boolean, kind: 'novaposhta' = 'novaposhta') {
    const [c] = await this.db.tx.select().from(shippingCarriers).where(eq(shippingCarriers.kind, kind));
    if (!c || !c.isActive) throw Errors.badRequest('carrier_not_connected');
    if (ready && !this.ready(c.settings)) throw Errors.badRequest('carrier_not_configured');
    return c;
  }

  private ready(s: NovaPoshtaSettings) {
    return Boolean(s.senderRef && s.contactRef && s.senderPhone && s.city && s.warehouse);
  }

  private np(key: string) {
    return new NovaPoshtaClient(this.env.NOVAPOSHTA_API_URL, key);
  }

  private carrierError(e: unknown) {
    if (!(e instanceof NovaPoshtaError)) return e;
    return new AppError(e.code === 'carrier_unreachable' ? 502 : 400, e.code, { detail: e.detail });
  }

  private carrierView(c: Carrier) {
    const s = c.settings;
    return {
      kind: c.kind, isActive: c.isActive, ready: this.ready(s), updatedAt: c.updatedAt,
      sender: s.senderRef ? { ref: s.senderRef, name: s.senderName ?? '', contactRef: s.contactRef ?? null, contactName: s.contactName ?? null, phone: s.senderPhone ?? null } : null,
      city: s.city ?? null, warehouse: s.warehouse ?? null,
      defaultPayer: s.defaultPayer ?? 'recipient', defaultDescription: s.defaultDescription ?? null, defaultWeight: s.defaultWeight ?? null,
    };
  }

  private view(s: Shipment) {
    return {
      id: s.id, orderId: s.orderId, carrier: s.carrier, number: s.trackingNumber, status: s.status, statusText: s.statusText, recipient: s.recipient,
      payer: s.payer, weight: s.weight, seats: s.seats, declaredValue: s.declaredValue, codAmount: s.codAmount, deliveryCost: s.deliveryCost,
      estimatedDelivery: s.estimatedDelivery, deliveredAt: s.deliveredAt, trackedAt: s.trackedAt, createdAt: s.createdAt,
      trackingUrl: trackingUrl(s.carrier, s.trackingNumber),
    };
  }
}
