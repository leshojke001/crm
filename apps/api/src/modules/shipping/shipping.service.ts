import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { FINAL_SHIPMENT_STATUSES, normalizeUaPhone, trackingUrl, type CarrierKind, type carrierSchema, type createShipmentSchema, type ShipmentStatus } from '@crm/shared';
import { SecretBox } from '../../common/crypto';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { DatabaseService } from '../../db/database.service';
import { orders, shipments, shipmentTracking, shippingCarriers, type CarrierSettings } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { NovaPoshtaClient, NovaPoshtaError } from './novaposhta';
import { UkrposhtaClient, UkrposhtaError, type UkrposhtaKeys } from './ukrposhta';

type Carrier = typeof shippingCarriers.$inferSelect;
type Shipment = typeof shipments.$inferSelect;
type CarrierInput = z.output<typeof carrierSchema>;
/** A status as the carrier reported it. */
interface Track { number: string; code: string; text: string | null; status: ShipmentStatus | null; estimated: string | null; receivedAt: Date | null; cost: number | null; raw: Record<string, unknown> }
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

  async saveCarrier(input: CarrierInput) {
    const tx = this.db.tx;
    const me = currentMember();
    const [existing] = await tx.select().from(shippingCarriers).where(eq(shippingCarriers.kind, input.kind));
    const prev = existing?.settings ?? {};
    const base: CarrierSettings = {
      ...prev, defaultPayer: input.defaultPayer, defaultDescription: input.defaultDescription ?? null, ...(input.defaultWeight && { defaultWeight: input.defaultWeight }),
    };
    const { settings, secret } = input.kind === 'novaposhta'
      ? await this.novaPoshtaSettings(input, existing, base)
      : await this.ukrposhtaSettings(input, existing, base);
    const values = { isActive: input.isActive, settings, ...(secret && { secretEnc: this.box.seal(secret) }) };
    let row: Carrier;
    if (existing) [row] = (await tx.update(shippingCarriers).set(values).where(eq(shippingCarriers.id, existing.id)).returning()) as [Carrier];
    else [row] = (await tx.insert(shippingCarriers).values({ ...values, secretEnc: this.box.seal(secret!), tenantId: me.tenantId, kind: input.kind, createdBy: me.id }).returning()) as [Carrier];
    await this.audit.record({ action: 'shipping_carrier.saved', entityType: 'shipping_carrier', changes: { kind: input.kind, isActive: input.isActive, ...(secret && { keys: 'changed' }) } });
    return this.carrierView(row);
  }

  /** A new key, or another sender: checked with Nova Poshta, which also gives the sender's contact person. */
  private async novaPoshtaSettings(input: Extract<CarrierInput, { kind: 'novaposhta' }>, existing: Carrier | undefined, settings: CarrierSettings) {
    if (!existing && !input.apiKey) throw Errors.badRequest('carrier_key_required');
    const key = input.apiKey || this.box.open(existing!.secretEnc);
    const prev = existing?.settings ?? {};
    if (input.city) settings.city = input.city;
    if (input.warehouse) settings.warehouse = input.warehouse;
    if (input.city && !input.warehouse && prev.city?.ref !== input.city.ref) delete settings.warehouse;
    if (input.apiKey || !prev.senderRef || (input.senderRef && input.senderRef !== prev.senderRef) || (input.contactRef && input.contactRef !== prev.contactRef)) {
      const senders = await this.np(key).senders().catch((e: unknown) => { throw this.carrierError(e); });
      const sender = senders.find((s) => s.ref === (input.senderRef ?? prev.senderRef)) ?? senders[0];
      if (!sender) throw Errors.badRequest('carrier_no_sender');
      const contact = sender.contacts.find((c) => c.ref === (input.contactRef ?? prev.contactRef)) ?? sender.contacts[0];
      if (!contact) throw Errors.badRequest('carrier_no_sender');
      Object.assign(settings, { senderRef: sender.ref, senderName: sender.name, contactRef: contact.ref, contactName: contact.name });
      settings.senderPhone = input.senderPhone ?? normalizeUaPhone(contact.phone) ?? prev.senderPhone;
    } else if (input.senderPhone) settings.senderPhone = input.senderPhone;
    return { settings, secret: input.apiKey || null };
  }

  /** Three tokens from Ukrposhta and the sender's UUID; the sender is looked up to check the eCom tokens. */
  private async ukrposhtaSettings(input: Extract<CarrierInput, { kind: 'ukrposhta' }>, existing: Carrier | undefined, settings: CarrierSettings) {
    const prev = existing ? this.upKeys(existing) : null;
    const keys: UkrposhtaKeys = {
      bearerEcom: input.bearerEcom || prev?.bearerEcom || '', counterpartyToken: input.counterpartyToken || prev?.counterpartyToken || '',
      bearerTracking: input.bearerTracking || prev?.bearerTracking || '',
    };
    if (!keys.bearerEcom || !keys.counterpartyToken || !keys.bearerTracking) throw Errors.badRequest('carrier_key_required');
    const senderUuid = input.senderUuid ?? settings.senderUuid;
    if (!senderUuid) throw Errors.badRequest('carrier_no_sender');
    const changed = Boolean(input.bearerEcom || input.counterpartyToken || input.bearerTracking);
    if (changed || senderUuid !== settings.senderUuid) {
      const sender = await this.up(keys).client(senderUuid).catch((e: unknown) => { throw this.carrierError(e, 'carrier_no_sender'); });
      Object.assign(settings, { senderUuid, senderName: sender.name });
    }
    return { settings, secret: changed ? JSON.stringify(keys) : null };
  }

  async removeCarrier(kind: CarrierKind) {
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
    return rows.filter((c) => this.ready(c)).map((c) => ({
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
    const c = await this.carrier(true, input.carrier);
    const declaredValue = input.declaredValue ?? Math.max(0, Math.round((o.total - o.returnedTotal) * 100) / 100);
    const name = { lastName: input.lastName, firstName: input.firstName, middleName: input.middleName ?? null, phone: input.phone };
    const recipient = c.kind === 'novaposhta'
      ? { ...name, city: input.city!, warehouse: input.warehouse! }
      : { ...name, city: { ref: input.postcode!, name: input.cityName ?? input.postcode! }, warehouse: { ref: input.postcode!, name: input.postcode! } };
    const doc = await this.makeDocument(c, input, recipient, declaredValue, String(o.number)).catch((e: unknown) => { throw this.carrierError(e); });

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
      await this.adapter(c).remove(doc.ref).catch(() => undefined);
      throw e;
    }
  }

  /** Deletes a delivery note that has not been handed in yet. */
  async cancel(id: string) {
    const tx = this.db.tx;
    const s = await this.find(id, true);
    if (s.status !== 'created') throw Errors.conflict('shipment_not_cancelable');
    const c = await this.carrier(false, s.carrier);
    if (s.externalRef) await this.adapter(c).remove(s.externalRef).catch((e: unknown) => { throw this.carrierError(e); });
    const [after] = await tx.update(shipments).set({ status: 'canceled', statusText: null }).where(eq(shipments.id, id)).returning();
    await tx.delete(shipmentTracking).where(eq(shipmentTracking.shipmentId, id));
    await this.audit.record({ action: 'shipment.canceled', entityType: 'shipment', entityId: id, changes: { number: s.trackingNumber } });
    return this.view(after!);
  }

  /** Asks the carrier for the status now. */
  async refresh(id: string) {
    const s = await this.find(id, true);
    const c = await this.carrier(false, s.carrier);
    const [t] = await this.adapter(c).track([s]).catch((e: unknown) => { throw this.carrierError(e); });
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
    const jobs = await this.db.transaction({ tenantId }, async (tx) => {
      const rows = await tx.select().from(shipments).where(inArray(shipments.id, ids));
      const carriers = await tx.select().from(shippingCarriers).where(eq(shippingCarriers.isActive, true));
      const old = Date.now() - TRACK_DAYS * 24 * HOUR;
      // no account (tracking resumes on "refresh"), finished or too old: stop following
      const stop = [...ids.filter((id) => !rows.some((s) => s.id === id)),
        ...rows.filter((s) => !carriers.some((c) => c.kind === s.carrier) || FINAL_SHIPMENT_STATUSES.includes(s.status) || s.createdAt.getTime() < old).map((s) => s.id)];
      if (stop.length) await tx.delete(shipmentTracking).where(inArray(shipmentTracking.shipmentId, stop));
      return carriers.map((c) => ({ c, live: rows.filter((s) => s.carrier === c.kind && !stop.includes(s.id)) })).filter((j) => j.live.length);
    });
    for (const { c, live } of jobs) {
      let found: Track[];
      try {
        found = await this.adapter(c).track(live);
      } catch (e) {
        await this.db.transaction({ tenantId }, (tx) => tx.update(shipmentTracking).set({ dueAt: new Date(Date.now() + RETRY_MS) }).where(inArray(shipmentTracking.shipmentId, live.map((s) => s.id))));
        throw e;
      }
      await this.db.transaction({ tenantId }, async () => {
        for (const s of live) {
          const t = found.find((x) => x.number === s.trackingNumber);
          if (t) await this.applyStatus(s, t, tenantId);
          else await this.db.tx.update(shipmentTracking).set({ dueAt: new Date(Date.now() + CHECK_EVERY_MS) }).where(eq(shipmentTracking.shipmentId, s.id));
        }
      });
    }
  }

  /** Records a status from the carrier; a change goes to the audit log (and webhooks). */
  private async applyStatus(s: Shipment, t: Track, tenantId?: string) {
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

  private async carrier(ready: boolean, kind: CarrierKind = 'novaposhta') {
    const [c] = await this.db.tx.select().from(shippingCarriers).where(eq(shippingCarriers.kind, kind));
    if (!c || !c.isActive) throw Errors.badRequest('carrier_not_connected');
    if (ready && !this.ready(c)) throw Errors.badRequest('carrier_not_configured');
    return c;
  }

  private ready(c: Carrier) {
    const s = c.settings;
    return c.kind === 'novaposhta' ? Boolean(s.senderRef && s.contactRef && s.senderPhone && s.city && s.warehouse) : Boolean(s.senderUuid);
  }

  private async makeDocument(c: Carrier, input: z.output<typeof createShipmentSchema>, r: { lastName: string; firstName: string; middleName: string | null; phone: string },
    declaredValue: number, orderNumber: string) {
    if (c.kind === 'ukrposhta') {
      return this.up(this.upKeys(c)).createShipment({
        senderUuid: c.settings.senderUuid!, recipient: { ...r, postcode: input.postcode!, city: input.cityName }, payer: input.payer, weightKg: input.weight,
        lengthCm: input.length!, declaredValue, codAmount: input.codAmount, description: input.description, orderNumber,
      });
    }
    const st = c.settings;
    const np = this.np(this.box.open(c.secretEnc));
    const rc = await np.recipient(r);
    return np.createDocument({
      payer: input.payer, date: new Date(), weight: input.weight, seats: input.seats, declaredValue, description: input.description, orderNumber,
      sender: { ref: st.senderRef!, contactRef: st.contactRef!, phone: st.senderPhone!, cityRef: st.city!.ref, warehouseRef: st.warehouse!.ref },
      recipient: { ...rc, phone: r.phone, cityRef: input.city!.ref, warehouseRef: input.warehouse!.ref, postomat: input.warehouse!.postomat },
      codAmount: input.codAmount,
      size: input.length && input.width && input.height ? { length: input.length, width: input.width, height: input.height } : undefined,
    });
  }

  /** Deleting a document and asking for statuses, the same for every carrier. */
  private adapter(c: Carrier): { remove: (ref: string) => Promise<void>; track: (s: Shipment[]) => Promise<Track[]> } {
    if (c.kind === 'ukrposhta') {
      const up = this.up(this.upKeys(c));
      return { remove: (ref) => up.deleteShipment(ref), track: (s) => up.track(s.map((x) => x.trackingNumber)) };
    }
    const np = this.np(this.box.open(c.secretEnc));
    return { remove: (ref) => np.deleteDocument(ref), track: (s) => np.track(s.map((x) => ({ number: x.trackingNumber, phone: c.settings.senderPhone }))) };
  }

  private upKeys(c: Carrier): UkrposhtaKeys {
    return JSON.parse(this.box.open(c.secretEnc)) as UkrposhtaKeys;
  }

  private up(keys: UkrposhtaKeys) {
    return new UkrposhtaClient(this.env.UKRPOSHTA_API_URL, keys);
  }

  private np(key: string) {
    return new NovaPoshtaClient(this.env.NOVAPOSHTA_API_URL, key);
  }

  private carrierError(e: unknown, rejected?: string) {
    if (!(e instanceof NovaPoshtaError) && !(e instanceof UkrposhtaError)) return e;
    const code = rejected && e.code === 'carrier_rejected' ? rejected : e.code;
    return new AppError(e.code === 'carrier_unreachable' ? 502 : 400, code, { detail: e.detail, carrier: e instanceof NovaPoshtaError ? 'novaposhta' : 'ukrposhta' });
  }

  private carrierView(c: Carrier) {
    const s = c.settings;
    return {
      kind: c.kind, isActive: c.isActive, ready: this.ready(c), updatedAt: c.updatedAt, senderUuid: s.senderUuid ?? null,
      sender: c.kind === 'ukrposhta' ? (s.senderUuid ? { ref: s.senderUuid, name: s.senderName ?? '', contactRef: null, contactName: null, phone: null } : null) : s.senderRef ? { ref: s.senderRef, name: s.senderName ?? '', contactRef: s.contactRef ?? null, contactName: s.contactName ?? null, phone: s.senderPhone ?? null } : null,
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
