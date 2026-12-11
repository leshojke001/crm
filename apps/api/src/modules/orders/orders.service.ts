import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { priceLine, type createOrderSchema, type createReturnSchema, type orderListQuerySchema, type shipOrderSchema, type updateOrderSchema } from '@crm/shared';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import {
  companies, contacts, contracts, deals, invoices, orderItems, orders, orderStatusHistory, productVariants, products, returnItems, returns, stockDocuments, tenants, units, warehouses,
  type OrderStatus,
} from '../../db/schema';
import { PricingService } from '../pricing/pricing.service';
import { ReceivablesService } from '../finance/receivables.service';
import { contractInForce, resolveContract } from '../contracts/terms';
import { AuditService } from '../audit/audit.service';
import { assertActiveMember, likePattern, memberNames, requireClient } from '../crm/access';
import { nextNumber } from '../catalog/catalog.service';
import { InventoryService } from '../catalog/inventory.service';
import { FinanceService } from '../finance/finance.service';

type ItemInput = z.output<typeof createOrderSchema>['items'][number];
type Order = typeof orders.$inferSelect;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;
const itemError = (code: string, line: number, extra: Record<string, unknown> = {}) => new AppError(400, code, { line, ...extra });

@Injectable()
export class OrdersService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService, private readonly inventory: InventoryService, private readonly finance: FinanceService, private readonly pricing: PricingService, private readonly receivables: ReceivablesService) {}

  // ---------------------------------------------------------------- reading
  async list(q: z.output<typeof orderListQuerySchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const where: (SQL | undefined)[] = [];
    if (q.status === 'open') where.push(inArray(orders.status, ['new', 'confirmed', 'shipped']));
    else if (q.status) where.push(eq(orders.status, q.status));
    if (q.companyId) where.push(eq(orders.companyId, q.companyId));
    if (q.contactId) where.push(eq(orders.contactId, q.contactId));
    if (q.dealId) where.push(eq(orders.dealId, q.dealId));
    if (q.ownerId) where.push(eq(orders.ownerId, q.ownerId === 'me' ? me.id : q.ownerId));
    if (q.from) where.push(gte(orders.orderedAt, new Date(`${q.from}T00:00:00Z`)));
    if (q.to) where.push(lt(orders.orderedAt, new Date(new Date(`${q.to}T00:00:00Z`).getTime() + 86_400_000)));
    if (q.q) {
      const like = likePattern(q.q);
      const num = /^\d{1,9}$/.test(q.q) ? Number(q.q) : null;
      where.push(or(
        num !== null ? eq(orders.number, num) : undefined,
        sql`EXISTS (SELECT 1 FROM app.companies c WHERE c.id = ${orders.companyId} AND lower(c.name) LIKE ${like})`,
        sql`EXISTS (SELECT 1 FROM app.contacts c WHERE c.id = ${orders.contactId} AND lower(concat_ws(' ', c.last_name, c.first_name, c.middle_name)) LIKE ${like})`,
        sql`EXISTS (SELECT 1 FROM app.order_items i WHERE i.order_id = ${orders.id} AND (lower(i.name) LIKE ${like} OR lower(i.sku) LIKE ${like}))`,
      ));
    }
    const cond = and(...where);
    const [{ total }] = (await tx.select({ total: count() }).from(orders).where(cond)) as [{ total: number }];
    const rows = await tx.select().from(orders).where(cond).orderBy(desc(orders.orderedAt), desc(orders.number)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { items: await this.decorate(rows), total, page: q.page, limit: q.limit };
  }

  private async decorate(rows: Order[]) {
    if (!rows.length) return [];
    const tx = this.db.tx;
    const ids = (k: 'companyId' | 'contactId' | 'dealId') => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
    const [cs, ps, ds, ws, cnt] = await Promise.all([
      ids('companyId').length ? tx.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, ids('companyId'))) : [],
      ids('contactId').length ? tx.select({ id: contacts.id, first: contacts.firstName, last: contacts.lastName }).from(contacts).where(inArray(contacts.id, ids('contactId'))) : [],
      ids('dealId').length ? tx.select({ id: deals.id, title: deals.title }).from(deals).where(inArray(deals.id, ids('dealId'))) : [],
      tx.select({ id: warehouses.id, name: warehouses.name }).from(warehouses),
      tx.select({ id: orderItems.orderId, n: count() }).from(orderItems).where(inArray(orderItems.orderId, rows.map((r) => r.id))).groupBy(orderItems.orderId),
    ]);
    const names = await memberNames(this.db, rows.flatMap((r) => [r.ownerId, r.createdBy]));
    const money = await this.finance.orderPayments(rows.map((r) => r.id));
    return rows.map((r) => {
      const c = ps.find((x) => x.id === r.contactId);
      const m = money.get(r.id) ?? { invoiced: 0, paid: 0 };
      const due = r2(r.total - r.returnedTotal);
      return {
        id: r.id, number: r.number, status: r.status, currency: r.currency, subtotal: r.subtotal, discountTotal: r.discountTotal, taxTotal: r.taxTotal,
        total: r.total, returnedTotal: r.returnedTotal, orderedAt: r.orderedAt, deliveryAddress: r.deliveryAddress, comment: r.comment,
        source: r.source, externalNumber: r.externalNumber,
        company: r.companyId ? { id: r.companyId, name: cs.find((x) => x.id === r.companyId)?.name ?? null } : null,
        contact: r.contactId ? { id: r.contactId, name: c ? [c.last, c.first].filter(Boolean).join(' ') || null : null } : null,
        deal: r.dealId ? { id: r.dealId, title: ds.find((x) => x.id === r.dealId)?.title ?? null } : null,
        warehouse: { id: r.warehouseId, name: ws.find((w) => w.id === r.warehouseId)?.name ?? null },
        ownerId: r.ownerId, ownerName: r.ownerId ? names.get(r.ownerId) ?? null : null, createdByName: r.createdBy ? names.get(r.createdBy) ?? null : null,
        itemCount: cnt.find((x) => x.id === r.id)?.n ?? 0, invoiced: m.invoiced, paid: m.paid,
        paymentStatus: (m.paid <= 0 ? (due > 0 ? 'unpaid' : 'paid') : m.paid < due ? 'partially_paid' : 'paid') as 'unpaid' | 'partially_paid' | 'paid',
        confirmedAt: r.confirmedAt, shippedAt: r.shippedAt, completedAt: r.completedAt, canceledAt: r.canceledAt, cancelReason: r.cancelReason,
      };
    });
  }

  async get(id: string) {
    const tx = this.db.tx;
    const o = await this.order(id);
    const [d] = await this.decorate([o]);
    const items = await tx.select({ i: orderItems, productId: products.id, kind: products.kind, tracking: products.tracking })
      .from(orderItems).innerJoin(productVariants, eq(productVariants.id, orderItems.variantId)).innerJoin(products, eq(products.id, productVariants.productId))
      .where(eq(orderItems.orderId, id)).orderBy(asc(orderItems.lineNo));
    const hist = await tx.select().from(orderStatusHistory).where(eq(orderStatusHistory.orderId, id)).orderBy(asc(orderStatusHistory.changedAt));
    const rets = await tx.select().from(returns).where(eq(returns.orderId, id)).orderBy(asc(returns.number));
    const retItems = rets.length ? await tx.select().from(returnItems).where(inArray(returnItems.returnId, rets.map((r) => r.id))) : [];
    const [shipment] = await tx.select({ id: stockDocuments.id, number: stockDocuments.number }).from(stockDocuments)
      .where(and(eq(stockDocuments.orderId, id), eq(stockDocuments.kind, 'shipment')));
    const names = await memberNames(this.db, [...hist.map((h) => h.changedBy), ...rets.map((r) => r.createdBy)]);
    const refunded = await this.finance.refunds(rets.map((r) => r.id));
    const invs = await tx.select({ id: invoices.id, number: invoices.number, status: invoices.status, total: invoices.total, amountPaid: invoices.amountPaid })
      .from(invoices).where(eq(invoices.orderId, id)).orderBy(asc(invoices.number));
    // what can be shipped now, for the shipment dialog
    const levels = o.status === 'new' || o.status === 'confirmed'
      ? await Promise.all(items.map((x) => (x.kind === 'goods' ? this.inventory.levelFor(o.warehouseId, x.i.variantId) : null)))
      : [];
    const [contract] = o.contractId ? await tx.select({ id: contracts.id, number: contracts.number, validTo: contracts.validTo }).from(contracts).where(eq(contracts.id, o.contractId)) : [];
    return {
      ...d!,
      contract: contract ?? null,
      items: items.map((x, k) => ({
        id: x.i.id, lineNo: x.i.lineNo, variantId: x.i.variantId, productId: x.productId, kind: x.kind, tracking: x.tracking, name: x.i.name, sku: x.i.sku, unit: x.i.unit,
        qty: x.i.qty, unitPrice: x.i.unitPrice, discountPct: x.i.discountPct, vatRate: x.i.vatRate, discountTotal: x.i.discountTotal, taxTotal: x.i.taxTotal,
        lineTotal: x.i.lineTotal, qtyShipped: x.i.qtyShipped, qtyReturned: x.i.qtyReturned,
        ...(levels[k] && { onHand: levels[k].onHand, reserved: levels[k].reserved }),
      })),
      history: hist.map((h) => ({ from: h.fromStatus, to: h.toStatus, comment: h.comment, at: h.changedAt, by: h.changedBy ? names.get(h.changedBy) ?? null : null })),
      returns: rets.map((r) => ({
        id: r.id, number: r.number, reason: r.reason, refundAmount: r.refundAmount, createdAt: r.createdAt, by: r.createdBy ? names.get(r.createdBy) ?? null : null,
        stockDocumentId: r.stockDocumentId, refunded: refunded.get(r.id) ?? 0,
        items: retItems.filter((x) => x.returnId === r.id).map((x) => ({ itemId: x.orderItemId, qty: x.qty, restock: x.restock, amount: x.amount, serials: x.serials })),
      })),
      shipment: shipment ?? null,
      invoices: invs,
    };
  }

  // ---------------------------------------------------------------- writing
  async create(input: z.output<typeof createOrderSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    await this.assertRelated(input);
    const ownerId = input.ownerId === undefined ? me.id : input.ownerId;
    if (ownerId && ownerId !== me.id) await assertActiveMember(this.db, ownerId);
    const warehouseId = await this.warehouseFor(input.warehouseId);
    const currency = input.currency ?? (await this.baseCurrency());
    const contract = await resolveContract(this.db, input.companyId, input.contractId);
    const number = await nextNumber(this.db, 'order');
    const [o] = await tx.insert(orders).values({
      tenantId: me.tenantId, number, warehouseId, ownerId, currency, companyId: input.companyId ?? null, contractId: contract?.id ?? null, contactId: input.contactId ?? null,
      dealId: input.dealId ?? null, deliveryAddress: input.deliveryAddress ?? null, comment: input.comment ?? null, createdBy: me.id,
    }).returning();
    await this.writeItems(o!, input.items);
    await this.history(o!.id, null, 'new');
    const fresh = await this.order(o!.id);
    await this.audit.record({ action: 'order.created', entityType: 'order', entityId: o!.id, changes: { number, total: fresh.total, currency } });
    return this.get(o!.id);
  }

  async update(id: string, input: z.output<typeof updateOrderSchema>) {
    const tx = this.db.tx;
    const o = await this.order(id, true);
    if (o.status !== 'new' && o.status !== 'confirmed') throw Errors.conflict('order_locked');
    await this.assertRelated(input);
    if (input.ownerId) await assertActiveMember(this.db, input.ownerId);
    const { items, ...data } = input;
    const warehouseId = data.warehouseId ? await this.warehouseFor(data.warehouseId) : o.warehouseId;
    const companyId = data.companyId !== undefined ? data.companyId : o.companyId;
    // another company takes its own contract in force unless one is given
    const contractId = data.contractId !== undefined ? (await resolveContract(this.db, companyId, data.contractId))?.id ?? null
      : companyId !== o.companyId ? (await contractInForce(this.db, companyId))?.id ?? null : o.contractId;
    const reserved = o.status === 'confirmed';
    if (reserved) await this.release(o);
    const [after] = await tx.update(orders).set({ ...data, contractId, warehouseId }).where(eq(orders.id, id)).returning();
    if (items) {
      await tx.delete(orderItems).where(eq(orderItems.orderId, id));
      await this.writeItems(after!, items);
    }
    if (reserved) await this.reserveAll(await this.order(id));
    const fresh = await this.order(id);
    await this.audit.record({
      action: 'order.updated', entityType: 'order', entityId: id,
      changes: { number: o.number, ...(items && { total: { from: o.total, to: fresh.total } }), ...(data.warehouseId && data.warehouseId !== o.warehouseId && { warehouse: true }) },
    });
    return this.get(id);
  }

  /** new → confirmed: reserves the goods (refused when there is not enough free stock). */
  async confirm(id: string, override = false) {
    const o = await this.order(id, true);
    if (o.status !== 'new') throw Errors.conflict('order_status_invalid');
    await this.receivables.creditCheck(o, override);
    await this.reserveAll(o);
    await this.setStatus(o, 'confirmed', { confirmedAt: new Date() });
    return this.get(id);
  }

  /** Ships the whole order: posts a shipment stock document. A new order is confirmed on the way. */
  async ship(id: string, input: z.output<typeof shipOrderSchema>) {
    const tx = this.db.tx;
    const o = await this.order(id, true);
    if (o.status !== 'new' && o.status !== 'confirmed') throw Errors.conflict('order_status_invalid');
    if (o.status === 'new') await this.receivables.creditCheck(o, input.override);
    const items = await this.itemsWithProducts(id);
    const goods = items.filter((x) => x.kind === 'goods');
    if (o.status === 'confirmed') await this.release(o);
    if (goods.length) {
      await this.inventory.post({
        kind: 'shipment', orderId: id, warehouseId: o.warehouseId, comment: null, supplierRef: null,
        lines: goods.map((x) => {
          const extra = input.items.find((e) => e.itemId === x.id);
          return { variantId: x.variantId, qty: x.qty, lotId: extra?.lotId ?? null, serials: extra?.serials };
        }),
      }).catch((e: unknown) => { throw this.toItemError(e, goods.map((g) => g.lineNo)); });
    }
    await tx.update(orderItems).set({ qtyShipped: sql`${orderItems.qty}` }).where(eq(orderItems.orderId, id));
    await this.setStatus(o, 'shipped', { shippedAt: new Date(), ...(o.status === 'new' && { confirmedAt: new Date() }) });
    return this.get(id);
  }

  async complete(id: string) {
    const o = await this.order(id, true);
    if (o.status !== 'shipped') throw Errors.conflict('order_status_invalid');
    await this.setStatus(o, 'completed', { completedAt: new Date() });
    return this.get(id);
  }

  /** Cancels an order that has not been shipped and releases its reserve. */
  async cancel(id: string, reason: string | null | undefined) {
    const o = await this.order(id, true);
    if (o.status !== 'new' && o.status !== 'confirmed') throw Errors.conflict(o.status === 'canceled' ? 'order_status_invalid' : 'order_shipped');
    if (o.status === 'confirmed') await this.release(o);
    await this.setStatus(o, 'canceled', { canceledAt: new Date(), cancelReason: reason ?? null }, reason ?? null);
    return this.get(id);
  }

  /** Customer return of shipped goods; restocked lines go back to the lots / serial numbers that were shipped. */
  async createReturn(id: string, input: z.output<typeof createReturnSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const o = await this.order(id, true);
    if (o.status !== 'shipped' && o.status !== 'completed') throw Errors.conflict('order_not_shipped');
    const warehouseId = input.warehouseId ? await this.warehouseFor(input.warehouseId) : o.warehouseId;
    const items = await this.itemsWithProducts(id);
    const seen = new Set<string>();
    const lines = input.items.map((r, k) => {
      const it = items.find((x) => x.id === r.itemId);
      if (!it) throw itemError('order_item_not_found', k + 1);
      if (seen.has(it.id)) throw itemError('order_item_duplicate', k + 1);
      seen.add(it.id);
      if (r.qty > r4(it.qtyShipped - it.qtyReturned)) throw itemError('return_exceeds_shipped', it.lineNo, { available: r4(it.qtyShipped - it.qtyReturned) });
      if (!it.isFractional && !Number.isInteger(r.qty)) throw itemError('qty_fractional', it.lineNo);
      const amount = it.qty ? r2((it.lineTotal * r.qty) / it.qty) : 0;
      return { r, it, amount, restock: r.restock && it.kind === 'goods' };
    });
    const number = await nextNumber(this.db, 'return');
    let docId: string | null = null;
    const back = lines.filter((l) => l.restock);
    if (back.length) {
      const doc = await this.inventory.post({
        kind: 'return', orderId: id, warehouseId, comment: input.reason ?? null, supplierRef: null,
        lines: back.map((l) => ({ variantId: l.it.variantId, qty: l.r.qty, serials: l.r.serials })),
      }).catch((e: unknown) => { throw this.toItemError(e, back.map((l) => l.it.lineNo)); });
      docId = doc.id;
    }
    const refund = r2(lines.reduce((a, l) => a + l.amount, 0));
    const [ret] = await tx.insert(returns).values({
      tenantId: me.tenantId, number, orderId: id, warehouseId, reason: input.reason ?? null, refundAmount: refund, currency: o.currency, stockDocumentId: docId, createdBy: me.id,
    }).returning();
    for (const l of lines) {
      await tx.insert(returnItems).values({ tenantId: me.tenantId, returnId: ret!.id, orderItemId: l.it.id, qty: l.r.qty, restock: l.restock, amount: l.amount, serials: l.r.serials ?? [] });
      await tx.update(orderItems).set({ qtyReturned: sql`${orderItems.qtyReturned} + ${l.r.qty}` }).where(eq(orderItems.id, l.it.id));
    }
    await tx.update(orders).set({ returnedTotal: sql`${orders.returnedTotal} + ${refund}` }).where(eq(orders.id, id));
    await this.audit.record({ action: 'order.returned', entityType: 'order', entityId: id, changes: { number: o.number, return: number, amount: refund } });
    return this.get(id);
  }

  // ---------------------------------------------------------------- helpers
  private async order(id: string, lock = false) {
    const q = this.db.tx.select().from(orders).where(eq(orders.id, id));
    const [o] = lock ? await q.for('update') : await q;
    if (!o) throw Errors.notFound('order_not_found');
    return o;
  }

  private async itemsWithProducts(orderId: string) {
    const rows = await this.db.tx.select({ i: orderItems, kind: products.kind, isFractional: units.isFractional })
      .from(orderItems).innerJoin(productVariants, eq(productVariants.id, orderItems.variantId)).innerJoin(products, eq(products.id, productVariants.productId))
      .innerJoin(units, eq(units.id, products.unitId)).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.lineNo));
    return rows.map((r) => ({ ...r.i, kind: r.kind, isFractional: r.isFractional }));
  }

  /** Replaces the items with priced snapshots and recalculates the order totals. */
  private async writeItems(o: Order, input: ItemInput[]) {
    const tx = this.db.tx;
    const me = currentMember();
    const vs = await tx.select({
      id: productVariants.id, name: productVariants.name, sku: productVariants.sku, price: productVariants.price, deletedAt: productVariants.deletedAt,
      productName: products.name, productDeleted: products.deletedAt, vatRate: products.vatRate, unit: units.code, isFractional: units.isFractional,
    }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).innerJoin(units, eq(units.id, products.unitId))
      .where(inArray(productVariants.id, [...new Set(input.map((i) => i.variantId))]));
    // lines without an explicit price or discount get the customer's (price list, personal discount)
    const [contract] = o.contractId ? await tx.select().from(contracts).where(eq(contracts.id, o.contractId)) : [];
    const quoted = await this.pricing.quote(o.companyId, o.currency, input.map((i) => ({ variantId: i.variantId, qty: i.qty })), false, contract ?? null);
    let subtotal = 0, discountTotal = 0, taxTotal = 0, total = 0;
    const values = input.map((it, k) => {
      const v = vs.find((x) => x.id === it.variantId);
      if (!v || v.deletedAt || v.productDeleted) throw itemError('variant_not_found', k + 1);
      if (!v.isFractional && !Number.isInteger(it.qty)) throw itemError('qty_fractional', k + 1);
      const unitPrice = it.unitPrice ?? quoted[k]!.unitPrice;
      const discountPct = it.discountPct ?? quoted[k]!.discountPct;
      const p = priceLine(it.qty, unitPrice, discountPct, v.vatRate);
      subtotal += p.gross; discountTotal += p.discount; taxTotal += p.tax; total += p.total;
      return {
        tenantId: me.tenantId, orderId: o.id, lineNo: k + 1, variantId: v.id, name: v.name ? `${v.productName} · ${v.name}` : v.productName, sku: v.sku, unit: v.unit,
        qty: it.qty, unitPrice, discountPct, vatRate: v.vatRate, discountTotal: p.discount, taxTotal: p.tax, lineTotal: p.total,
      };
    });
    await tx.insert(orderItems).values(values);
    await tx.update(orders).set({ subtotal: r2(subtotal), discountTotal: r2(discountTotal), taxTotal: r2(taxTotal), total: r2(total) }).where(eq(orders.id, o.id));
  }

  /** Reserves every goods line; refused when free stock (on hand − reserved) is short, unless the warehouse allows negative stock. */
  private async reserveAll(o: Order) {
    const [wh] = await this.db.tx.select().from(warehouses).where(eq(warehouses.id, o.warehouseId));
    const items = (await this.itemsWithProducts(o.id)).filter((x) => x.kind === 'goods');
    const need = new Map<string, { qty: number; line: number }>();
    for (const x of items) { const e = need.get(x.variantId); need.set(x.variantId, { qty: r4((e?.qty ?? 0) + x.qty), line: e?.line ?? x.lineNo }); }
    for (const [variantId, n] of need) {
      const l = await this.inventory.levelFor(o.warehouseId, variantId);
      const free = r4(l.onHand - l.reserved);
      if (free < n.qty && !wh!.allowNegativeStock) throw itemError('insufficient_stock', n.line, { available: Math.max(0, free) });
      await this.inventory.reserve(o.warehouseId, variantId, n.qty);
    }
  }

  private async release(o: Order) {
    for (const x of (await this.itemsWithProducts(o.id)).filter((i) => i.kind === 'goods')) await this.inventory.reserve(o.warehouseId, x.variantId, -x.qty);
  }

  private async setStatus(o: Order, to: OrderStatus, patch: Partial<typeof orders.$inferInsert>, comment: string | null = null) {
    await this.db.tx.update(orders).set({ status: to, ...patch }).where(eq(orders.id, o.id));
    await this.history(o.id, o.status, to, comment);
    await this.audit.record({ action: `order.${to}`, entityType: 'order', entityId: o.id, changes: { number: o.number, status: { from: o.status, to } } });
  }

  private async history(orderId: string, from: string | null, to: string, comment: string | null = null) {
    const me = currentMember();
    await this.db.tx.insert(orderStatusHistory).values({ tenantId: me.tenantId, orderId, fromStatus: from, toStatus: to, comment, changedBy: me.id });
  }

  /** Stock errors name the stock document line; turn that into the order line number. */
  private toItemError(e: unknown, lineNos: number[]) {
    if (e instanceof AppError && e.details && typeof e.details === 'object' && 'line' in e.details) {
      const d = e.details as { line: number };
      return new AppError(e.getStatus(), e.code, { ...d, line: lineNos[d.line - 1] ?? d.line });
    }
    return e;
  }

  private async warehouseFor(id?: string) {
    const [w] = await this.db.tx.select().from(warehouses).where(id ? eq(warehouses.id, id) : eq(warehouses.isDefault, true));
    if (!w) throw Errors.badRequest('warehouse_not_found');
    if (!w.isActive) throw Errors.badRequest('warehouse_inactive');
    return w.id;
  }

  private async assertRelated(d: { companyId?: string | null; contactId?: string | null; dealId?: string | null }) {
    if (d.companyId) await requireClient(this.db, 'company', d.companyId).catch(() => { throw Errors.badRequest('company_not_found'); });
    if (d.contactId) await requireClient(this.db, 'contact', d.contactId).catch(() => { throw Errors.badRequest('contact_not_found'); });
    if (d.dealId) await requireClient(this.db, 'deal', d.dealId).catch(() => { throw Errors.badRequest('deal_not_found'); });
  }

  private async baseCurrency() {
    const [t] = await this.db.tx.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, currentMember().tenantId));
    return t!.c;
  }
}
