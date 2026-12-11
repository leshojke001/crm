import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { createIntegrationSchema, shopFeedQuerySchema, shopOrderSchema, updateIntegrationSchema } from '@crm/shared';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { hashToken, newToken } from '../../common/tokens';
import { DatabaseService } from '../../db/database.service';
import { contacts, integrationKeys, integrations, members, orders, priceLists, productVariants, users, warehouses } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { assertActiveMember } from '../crm/access';
import { diff } from '../crm/companies.service';
import { OrdersService } from '../orders/orders.service';

type Integration = typeof integrations.$inferSelect;
const KEY_PREFIX = 'andq_';
const newKey = () => KEY_PREFIX + newToken();
const TODAY = sql`(now() AT TIME ZONE (SELECT timezone FROM platform.tenants WHERE id = app.current_tenant_id()))::date`;

/**
 * Online shops connected to andQ. Administration (create, keys, settings) runs as a signed-in member;
 * the shop side (feed, orders) runs as the integration's responsible member, see ShopController.
 */
@Injectable()
export class IntegrationsService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService, private readonly orders: OrdersService) {}

  // ---------------------------------------------------------------- administration
  async list() {
    const tx = this.db.tx;
    const rows = await tx.select({
      i: integrations, warehouseName: warehouses.name, priceListName: priceLists.name, memberName: users.fullName,
      orders: sql<number>`(SELECT count(*)::int FROM app.orders o WHERE o.integration_id = ${integrations.id})`,
    }).from(integrations)
      .innerJoin(warehouses, eq(warehouses.id, integrations.warehouseId))
      .leftJoin(priceLists, eq(priceLists.id, integrations.priceListId))
      .innerJoin(members, eq(members.id, integrations.memberId))
      .innerJoin(users, eq(users.id, members.userId))
      .orderBy(asc(integrations.name));
    return rows.map((r) => this.view(r.i, r));
  }

  async get(id: string) {
    const all = await this.list();
    const found = all.find((x) => x.id === id);
    if (!found) throw Errors.notFound('integration_not_found');
    return found;
  }

  /** Creates the integration and returns its API key; the key is shown only here and on rotation. */
  async create(input: z.output<typeof createIntegrationSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    await this.assertRefs(input);
    await this.assertNameFree(input.name);
    const memberId = input.memberId ?? me.id;
    if (memberId !== me.id) await assertActiveMember(this.db, memberId);
    const key = newKey();
    const [row] = await tx.insert(integrations).values({
      tenantId: me.tenantId, kind: input.kind, name: input.name, shopUrl: input.shopUrl ?? null, warehouseId: input.warehouseId,
      priceListId: input.priceListId ?? null, memberId, keyPrefix: key.slice(0, 12), createdBy: me.id,
    }).returning();
    await tx.insert(integrationKeys).values({ keyHash: hashToken(key), tenantId: me.tenantId, integrationId: row!.id });
    await this.audit.record({ action: 'integration.created', entityType: 'integration', entityId: row!.id, changes: { name: input.name, kind: input.kind } });
    return { ...(await this.get(row!.id)), apiKey: key };
  }

  async update(id: string, input: z.output<typeof updateIntegrationSchema>) {
    const tx = this.db.tx;
    const before = await this.find(id);
    await this.assertRefs(input);
    if (input.name) await this.assertNameFree(input.name, id);
    if (input.memberId) await assertActiveMember(this.db, input.memberId);
    const [after] = await tx.update(integrations).set(input).where(eq(integrations.id, id)).returning();
    await this.audit.record({
      action: 'integration.updated', entityType: 'integration', entityId: id,
      changes: { name: after!.name, ...diff(before as never, after as never, ['name', 'shopUrl', 'warehouseId', 'priceListId', 'memberId', 'isActive']) },
    });
    return this.get(id);
  }

  /** A new key; the old one stops working at once. */
  async rotateKey(id: string) {
    const tx = this.db.tx;
    const me = currentMember();
    const i = await this.find(id);
    const key = newKey();
    await tx.delete(integrationKeys).where(and(eq(integrationKeys.tenantId, me.tenantId), eq(integrationKeys.integrationId, id)));
    await tx.insert(integrationKeys).values({ keyHash: hashToken(key), tenantId: me.tenantId, integrationId: id });
    await tx.update(integrations).set({ keyPrefix: key.slice(0, 12) }).where(eq(integrations.id, id));
    await this.audit.record({ action: 'integration.key_rotated', entityType: 'integration', entityId: id, changes: { name: i.name } });
    return { ...(await this.get(id)), apiKey: key };
  }

  /** Orders that came from the shop stay; they only lose the link to it. */
  async remove(id: string) {
    const tx = this.db.tx;
    const i = await this.find(id);
    await tx.delete(integrations).where(eq(integrations.id, id));
    await this.audit.record({ action: 'integration.deleted', entityType: 'integration', entityId: id, changes: { name: i.name } });
  }

  // ---------------------------------------------------------------- shop side
  /** Finds the organization and integration of an API key (runs before the tenant context is set). */
  async byKey(key: string | undefined): Promise<{ tenantId: string; integrationId: string } | null> {
    if (!key || !key.startsWith(KEY_PREFIX) || key.length > 100) return null;
    const [row] = await this.db.tx.select().from(integrationKeys).where(eq(integrationKeys.keyHash, hashToken(key)));
    return row ? { tenantId: row.tenantId, integrationId: row.integrationId } : null;
  }

  /** Loads the integration for a shop request (tenant context already set). */
  async forShop(integrationId: string) {
    const [row] = await this.db.tx.select({ i: integrations, userId: members.userId }).from(integrations)
      .innerJoin(members, eq(members.id, integrations.memberId)).where(eq(integrations.id, integrationId));
    return row ?? null;
  }

  ping(i: Integration) {
    return { ok: true, integration: { id: i.id, name: i.name, kind: i.kind } };
  }

  /**
   * Prices and free stock for the shop, ordered by SKU. Price = the integration's price list (quantity 1
   * tier, or the list's general percent), otherwise the base price; VAT included. stock is null for services.
   */
  async feed(i: Integration, q: z.output<typeof shopFeedQuerySchema>) {
    const tx = this.db.tx;
    const [list] = i.priceListId ? await tx.select().from(priceLists).where(and(
      eq(priceLists.id, i.priceListId), eq(priceLists.isActive, true),
      sql`(${priceLists.validFrom} IS NULL OR ${priceLists.validFrom} <= ${TODAY})`, sql`(${priceLists.validTo} IS NULL OR ${priceLists.validTo} >= ${TODAY})`,
    )) : [];
    const listId = list?.id ?? null;
    const pct = list?.baseDiscountPct ?? 0;
    const { rows } = await tx.execute<{ sku: string; name: string; kind: 'goods' | 'service'; currency: string; price: string; stock: string | null; active: boolean; total: number }>(sql`
      SELECT v.sku, p.name || coalesce(' ' || v.name, '') AS name, p.kind, v.currency, v.price,
             (SELECT t.price FROM app.price_list_items t WHERE t.price_list_id = ${listId} AND t.variant_id = v.id AND t.min_qty <= 1
               ORDER BY t.min_qty DESC LIMIT 1) AS list_price,
             CASE WHEN p.kind = 'service' THEN NULL ELSE greatest(coalesce(s.on_hand, 0) - coalesce(s.reserved, 0), 0) END AS stock,
             (p.is_active AND v.is_active) AS active, count(*) OVER ()::int AS total
        FROM app.product_variants v
        JOIN app.products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
        LEFT JOIN app.stock_levels s ON s.tenant_id = v.tenant_id AND s.variant_id = v.id AND s.warehouse_id = ${i.warehouseId}
       WHERE v.deleted_at IS NULL AND p.deleted_at IS NULL
       ORDER BY lower(v.sku), v.id
       LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`);
    if (q.page === 1) await tx.update(integrations).set({ lastFeedAt: new Date() }).where(eq(integrations.id, i.id));
    const [wh] = await tx.select({ id: warehouses.id, name: warehouses.name }).from(warehouses).where(eq(warehouses.id, i.warehouseId));
    return {
      warehouse: wh ?? null,
      priceList: list ? { id: list.id, name: list.name, currency: list.currency } : null,
      page: q.page, limit: q.limit, total: rows[0]?.total ?? 0,
      items: rows.map((r) => {
        const row = r as typeof r & { list_price: string | null };
        const base = Number(r.price);
        const price = row.list_price != null ? Number(row.list_price) : list && pct !== 0 ? Math.round(base * (1 - pct / 100) * 100) / 100 : base;
        return { sku: r.sku, name: r.name, kind: r.kind, price, currency: list ? list.currency : r.currency, stock: r.stock == null ? null : Number(r.stock), active: r.active };
      }),
    };
  }

  /**
   * An order from the shop: finds or creates the customer (by e-mail, then phone), maps lines by SKU and creates
   * a new andQ order with the prices the customer paid. Pushing the same shop order again returns the existing one.
   */
  async pushOrder(i: Integration, input: z.output<typeof shopOrderSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const existing = await this.existingOrder(i.id, input.externalId);
    if (existing) return { orderId: existing.id, number: existing.number, created: false };

    const skus = [...new Set(input.items.map((x) => x.sku.toLowerCase()))];
    const vs = await tx.select({ id: productVariants.id, sku: productVariants.sku }).from(productVariants)
      .where(and(inArray(sql`lower(${productVariants.sku})`, skus), isNull(productVariants.deletedAt)));
    const bySku = new Map(vs.map((v) => [v.sku.toLowerCase(), v.id]));
    const unknown = input.items.filter((x) => !bySku.has(x.sku.toLowerCase())).map((x) => x.sku);
    if (unknown.length) throw Errors.badRequest('shop_sku_unknown', { skus: [...new Set(unknown)] });

    const contactId = await this.customer(input.customer);
    const note = [`${i.name}: #${input.number ?? input.externalId}`, input.comment].filter(Boolean).join('\n');
    const order = await this.orders.create({
      contactId, warehouseId: i.warehouseId, ownerId: me.id, currency: input.currency,
      deliveryAddress: input.deliveryAddress ?? null, comment: note.slice(0, 2000),
      items: input.items.map((x) => ({ variantId: bySku.get(x.sku.toLowerCase())!, qty: x.qty, unitPrice: x.unitPrice, discountPct: 0 })),
    });
    await tx.update(orders).set({ source: i.kind, integrationId: i.id, externalId: input.externalId, externalNumber: input.number ?? null })
      .where(eq(orders.id, order.id));
    await tx.update(integrations).set({ lastOrderAt: new Date(), lastError: null, lastErrorAt: null }).where(eq(integrations.id, i.id));
    return { orderId: order.id, number: order.number, created: true };
  }

  /** Remembers why the last shop request failed (in its own transaction, after the failed one rolled back). */
  async recordError(integrationId: string, err: unknown) {
    const text = err instanceof AppError ? `${err.code}${err.details ? ' ' + JSON.stringify(err.details) : ''}` : 'internal_error';
    await this.db.tx.update(integrations).set({ lastError: text.slice(0, 500), lastErrorAt: new Date() }).where(eq(integrations.id, integrationId));
  }

  // ---------------------------------------------------------------- helpers
  private async existingOrder(integrationId: string, externalId: string) {
    const [o] = await this.db.tx.select({ id: orders.id, number: orders.number }).from(orders)
      .where(and(eq(orders.integrationId, integrationId), eq(orders.externalId, externalId)));
    return o;
  }

  private async customer(c: z.output<typeof shopOrderSchema>['customer']): Promise<string | null> {
    const tx = this.db.tx;
    const me = currentMember();
    const phone = c.phone ? c.phone.replace(/[^\d+]/g, '').slice(0, 32) || null : null;
    if (!c.email && !phone && !c.firstName && !c.lastName) return null;
    const live = isNull(contacts.deletedAt);
    if (c.email) {
      const [found] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.email, c.email), live)).limit(1);
      if (found) return found.id;
    }
    if (phone) {
      const [found] = await tx.select({ id: contacts.id }).from(contacts)
        .where(and(sql`regexp_replace(${contacts.phone}, '[^0-9+]', '', 'g') = ${phone}`, live)).limit(1);
      if (found) return found.id;
    }
    const [row] = await tx.insert(contacts).values({
      tenantId: me.tenantId, firstName: c.firstName ?? null, lastName: c.lastName ?? null, email: c.email ?? null, phone,
      ownerId: me.id, createdBy: me.id,
    }).returning();
    await this.audit.record({ action: 'contact.created', entityType: 'contact', entityId: row!.id, changes: { name: [row!.lastName, row!.firstName].filter(Boolean).join(' ') || row!.email || row!.phone } });
    return row!.id;
  }

  private async find(id: string) {
    const [row] = await this.db.tx.select().from(integrations).where(eq(integrations.id, id));
    if (!row) throw Errors.notFound('integration_not_found');
    return row;
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const [row] = await this.db.tx.select({ id: integrations.id }).from(integrations)
      .where(and(sql`lower(${integrations.name}) = lower(${name})`, exceptId ? ne(integrations.id, exceptId) : undefined));
    if (row) throw Errors.conflict('integration_name_taken');
  }

  private async assertRefs(input: { warehouseId?: string; priceListId?: string | null }) {
    const tx = this.db.tx;
    if (input.warehouseId) {
      const [w] = await tx.select({ isActive: warehouses.isActive }).from(warehouses).where(eq(warehouses.id, input.warehouseId));
      if (!w) throw Errors.badRequest('warehouse_not_found');
      if (!w.isActive) throw Errors.badRequest('warehouse_inactive');
    }
    if (input.priceListId) {
      const [p] = await tx.select({ id: priceLists.id }).from(priceLists).where(eq(priceLists.id, input.priceListId));
      if (!p) throw Errors.badRequest('price_list_not_found');
    }
  }

  private view(i: Integration, r: { warehouseName: string; priceListName: string | null; memberName: string | null; orders: number }) {
    return {
      id: i.id, kind: i.kind, name: i.name, shopUrl: i.shopUrl, isActive: i.isActive, keyPrefix: i.keyPrefix,
      warehouse: { id: i.warehouseId, name: r.warehouseName },
      priceList: i.priceListId ? { id: i.priceListId, name: r.priceListName } : null,
      member: { id: i.memberId, name: r.memberName },
      lastFeedAt: i.lastFeedAt, lastOrderAt: i.lastOrderAt, lastError: i.lastError, lastErrorAt: i.lastErrorAt,
      ordersCount: r.orders, createdAt: i.createdAt,
    };
  }
}
