import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import {
  priceLine, type createInvoiceSchema, type createPaymentSchema, type invoiceListQuerySchema, type paymentListQuerySchema, type updateInvoiceSchema,
} from '@crm/shared';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import {
  companies, contracts, contacts, invoiceItems, invoices, legalEntities, orderItems, orders, payments, returns, tenants, type InvoiceStatus,
} from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { likePattern, memberNames, requireClient } from '../crm/access';
import { nextNumber } from '../catalog/catalog.service';
import { contractInForce, resolveContract, termsOf } from '../contracts/terms';

type Invoice = typeof invoices.$inferSelect;
type ItemInput = NonNullable<z.output<typeof createInvoiceSchema>['items']>[number];
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const statusFor = (paid: number, total: number): InvoiceStatus => (paid <= 0 && total > 0 ? 'issued' : paid < total ? 'partially_paid' : 'paid');
function addDays(isoDate: string, days: number) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class FinanceService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  // ---------------------------------------------------------------- invoices
  async list(q: z.output<typeof invoiceListQuerySchema>) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [];
    if (q.status === 'unpaid') where.push(inArray(invoices.status, ['issued', 'partially_paid']));
    else if (q.status === 'overdue') where.push(inArray(invoices.status, ['issued', 'partially_paid']), lt(invoices.dueDate, today()));
    else if (q.status) where.push(eq(invoices.status, q.status));
    if (q.companyId) where.push(eq(invoices.companyId, q.companyId));
    if (q.contactId) where.push(eq(invoices.contactId, q.contactId));
    if (q.orderId) where.push(eq(invoices.orderId, q.orderId));
    if (q.q) {
      const like = likePattern(q.q);
      const num = /^\d{1,9}$/.test(q.q) ? Number(q.q) : null;
      where.push(or(
        num !== null ? eq(invoices.number, num) : undefined,
        sql`EXISTS (SELECT 1 FROM app.companies c WHERE c.id = ${invoices.companyId} AND lower(c.name || ' ' || coalesce(c.tax_id, '')) LIKE ${like})`,
      ));
    }
    const cond = and(...where);
    const [{ total }] = (await tx.select({ total: count() }).from(invoices).where(cond)) as [{ total: number }];
    const rows = await tx.select().from(invoices).where(cond).orderBy(desc(invoices.issueDate), desc(invoices.number)).limit(q.limit).offset((q.page - 1) * q.limit);
    // totals of the whole selection, for the receivables line
    const [sum] = await tx.select({ total: sql<string>`coalesce(sum(${invoices.total}), 0)`, paid: sql<string>`coalesce(sum(${invoices.amountPaid}), 0)` })
      .from(invoices).where(and(cond, ne(invoices.status, 'void')));
    return { items: await this.decorate(rows), total, page: q.page, limit: q.limit, sums: { total: Number(sum!.total), paid: Number(sum!.paid) } };
  }

  private async decorate(rows: Invoice[]) {
    if (!rows.length) return [];
    const tx = this.db.tx;
    const ids = (k: 'companyId' | 'contactId' | 'orderId') => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
    const [cs, ps, os] = await Promise.all([
      ids('companyId').length ? tx.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, ids('companyId'))) : [],
      ids('contactId').length ? tx.select({ id: contacts.id, first: contacts.firstName, last: contacts.lastName }).from(contacts).where(inArray(contacts.id, ids('contactId'))) : [],
      ids('orderId').length ? tx.select({ id: orders.id, number: orders.number }).from(orders).where(inArray(orders.id, ids('orderId'))) : [],
    ]);
    const names = await memberNames(this.db, rows.map((r) => r.createdBy));
    const now = today();
    return rows.map((r) => {
      const c = ps.find((x) => x.id === r.contactId);
      return {
        id: r.id, number: r.number, status: r.status, currency: r.currency, subtotal: r.subtotal, discountTotal: r.discountTotal, taxTotal: r.taxTotal,
        total: r.total, amountPaid: r.amountPaid, balance: r2(r.total - r.amountPaid), issueDate: r.issueDate, dueDate: r.dueDate,
        overdue: (r.status === 'issued' || r.status === 'partially_paid') && !!r.dueDate && r.dueDate < now,
        company: r.companyId ? { id: r.companyId, name: cs.find((x) => x.id === r.companyId)?.name ?? null } : null,
        contact: r.contactId ? { id: r.contactId, name: c ? [c.last, c.first].filter(Boolean).join(' ') || null : null } : null,
        order: r.orderId ? { id: r.orderId, number: os.find((x) => x.id === r.orderId)?.number ?? null } : null,
        comment: r.comment, voidReason: r.voidReason, voidedAt: r.voidedAt, createdAt: r.createdAt, createdByName: r.createdBy ? names.get(r.createdBy) ?? null : null,
      };
    });
  }

  async get(id: string) {
    const tx = this.db.tx;
    const inv = await this.invoice(id);
    const [d] = await this.decorate([inv]);
    const items = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.lineNo));
    const pays = await tx.select().from(payments).where(eq(payments.invoiceId, id)).orderBy(asc(payments.paidOn), asc(payments.createdAt));
    const names = await memberNames(this.db, pays.map((p) => p.createdBy));
    const [seller] = inv.legalEntityId ? await tx.select().from(legalEntities).where(eq(legalEntities.id, inv.legalEntityId)) : [];
    const [buyer] = inv.companyId ? await tx.select().from(companies).where(eq(companies.id, inv.companyId)) : [];
    const [contract] = inv.contractId ? await tx.select({ id: contracts.id, number: contracts.number, signedOn: contracts.signedOn, validFrom: contracts.validFrom }).from(contracts).where(eq(contracts.id, inv.contractId)) : [];
    return {
      ...d!,
      contract: contract ?? null,
      items: items.map((i) => ({
        id: i.id, lineNo: i.lineNo, variantId: i.variantId, description: i.description, unit: i.unit, qty: i.qty, unitPrice: i.unitPrice,
        discountPct: i.discountPct, vatRate: i.vatRate, discountTotal: i.discountTotal, taxTotal: i.taxTotal, lineTotal: i.lineTotal,
      })),
      payments: pays.map((p) => ({ id: p.id, method: p.method, amount: p.amount, paidOn: p.paidOn, reference: p.reference, comment: p.comment, by: p.createdBy ? names.get(p.createdBy) ?? null : null })),
      seller: seller ? {
        id: seller.id, kind: seller.kind, name: seller.name, shortName: seller.shortName, taxId: seller.taxId, vatPayer: seller.vatPayer, vatNumber: seller.vatNumber,
        address: seller.legalAddress, iban: seller.iban, bankName: seller.bankName, directorName: seller.directorName,
      } : null,
      buyer: buyer ? { id: buyer.id, name: buyer.legalName || buyer.name, taxId: buyer.taxId, address: buyer.address, phone: buyer.phone, email: buyer.email } : null,
    };
  }

  async create(input: z.output<typeof createInvoiceSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    let companyId = input.companyId ?? null, contactId = input.contactId ?? null, currency = input.currency, orderId: string | null = null;
    let orderContractId: string | null | undefined;
    let items: (ItemInput & { orderItemId?: string })[];
    if (input.orderId) {
      const [o] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for('update');
      if (!o) throw Errors.badRequest('order_not_found');
      if (o.status === 'canceled') throw Errors.conflict('order_status_invalid');
      const [dup] = await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.orderId, o.id), ne(invoices.status, 'void')));
      if (dup) throw new AppError(409, 'order_already_invoiced', { invoiceId: dup.id });
      orderId = o.id;
      orderContractId = o.contractId;
      companyId = input.companyId === undefined ? o.companyId : companyId;
      contactId = input.contactId === undefined ? o.contactId : contactId;
      currency = o.currency as typeof currency;
      const oi = await tx.select().from(orderItems).where(eq(orderItems.orderId, o.id)).orderBy(asc(orderItems.lineNo));
      // returned goods are not billed
      items = oi.filter((i) => i.qty - i.qtyReturned > 0).map((i) => ({
        variantId: i.variantId, orderItemId: i.id, description: i.name, unit: i.unit, qty: Math.round((i.qty - i.qtyReturned) * 10_000) / 10_000, unitPrice: i.unitPrice,
        discountPct: i.discountPct, vatRate: i.vatRate as ItemInput['vatRate'],
      }));
      if (!items.length) throw Errors.badRequest('invoice_source_required');
    } else {
      items = input.items!;
    }
    await this.assertRelated(companyId, contactId);
    const legalEntityId = input.legalEntityId === undefined ? await this.defaultLegalEntity() : await this.legalEntity(input.legalEntityId);
    const issueDate = input.issueDate ?? today();
    // the order's contract, else the one in force; its payment terms set the due date
    const contract = input.contractId !== undefined ? await resolveContract(this.db, companyId, input.contractId)
      : orderContractId ? (await tx.select().from(contracts).where(eq(contracts.id, orderContractId)))[0] ?? null
      : await contractInForce(this.db, companyId);
    const days = companyId ? (await termsOf(this.db, companyId, contract)).paymentTermsDays : 0;
    const dueDate = input.dueDate !== undefined ? input.dueDate : days > 0 ? addDays(issueDate, days) : null;
    if (dueDate && dueDate < issueDate) throw Errors.badRequest('due_date_invalid');
    const number = await nextNumber(this.db, 'invoice');
    const [inv] = await tx.insert(invoices).values({
      tenantId: me.tenantId, number, companyId, contactId, orderId, contractId: contract?.id ?? null, legalEntityId, currency: currency ?? (await this.baseCurrency()),
      issueDate, dueDate, comment: input.comment ?? null, createdBy: me.id,
    }).returning();
    await this.writeItems(inv!, items);
    const fresh = await this.invoice(inv!.id);
    await this.audit.record({ action: 'invoice.created', entityType: 'invoice', entityId: inv!.id, changes: { number, total: fresh.total, currency: fresh.currency, ...(orderId && { order: orderId }) } });
    return this.get(inv!.id);
  }

  async update(id: string, input: z.output<typeof updateInvoiceSchema>) {
    const tx = this.db.tx;
    const inv = await this.invoice(id, true);
    if (inv.status === 'void') throw Errors.conflict('invoice_void');
    const { items, ...data } = input;
    if (items && inv.amountPaid > 0) throw Errors.conflict('invoice_has_payments');
    if (data.companyId !== undefined || data.contactId !== undefined) await this.assertRelated(data.companyId, data.contactId);
    if (data.legalEntityId) await this.legalEntity(data.legalEntityId);
    const issueDate = data.issueDate ?? inv.issueDate;
    const dueDate = data.dueDate !== undefined ? data.dueDate : inv.dueDate;
    if (dueDate && dueDate < issueDate) throw Errors.badRequest('due_date_invalid');
    await tx.update(invoices).set(data).where(eq(invoices.id, id));
    if (items) {
      await tx.delete(invoiceItems).where(eq(invoiceItems.invoiceId, id));
      await this.writeItems(inv, items);
    }
    const after = await this.invoice(id);
    await this.audit.record({ action: 'invoice.updated', entityType: 'invoice', entityId: id, changes: { number: inv.number, ...(items && { total: { from: inv.total, to: after.total } }) } });
    return this.get(id);
  }

  async void(id: string, reason: string | null | undefined) {
    const inv = await this.invoice(id, true);
    if (inv.status === 'void') throw Errors.conflict('invoice_void');
    if (inv.amountPaid > 0) throw Errors.conflict('invoice_has_payments');
    await this.db.tx.update(invoices).set({ status: 'void', voidReason: reason ?? null, voidedAt: new Date() }).where(eq(invoices.id, id));
    await this.audit.record({ action: 'invoice.voided', entityType: 'invoice', entityId: id, changes: { number: inv.number, reason: reason ?? null } });
    return this.get(id);
  }

  /** Invoiced and paid amounts per order (non-void invoices), for order lists and cards. */
  async orderPayments(orderIds: string[]) {
    if (!orderIds.length) return new Map<string, { invoiced: number; paid: number }>();
    const rows = await this.db.tx.select({ id: invoices.orderId, total: sql<string>`sum(${invoices.total})`, paid: sql<string>`sum(${invoices.amountPaid})` })
      .from(invoices).where(and(inArray(invoices.orderId, orderIds), ne(invoices.status, 'void'))).groupBy(invoices.orderId);
    return new Map(rows.map((r) => [r.id!, { invoiced: Number(r.total), paid: Number(r.paid) }]));
  }

  // ---------------------------------------------------------------- payments
  async listPayments(q: z.output<typeof paymentListQuerySchema>) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [];
    if (q.direction) where.push(eq(payments.direction, q.direction));
    if (q.companyId) where.push(eq(payments.companyId, q.companyId));
    if (q.from) where.push(gte(payments.paidOn, q.from));
    if (q.to) where.push(lte(payments.paidOn, q.to));
    const cond = and(...where);
    const [{ total }] = (await tx.select({ total: count() }).from(payments).where(cond)) as [{ total: number }];
    const rows = await tx.select({ p: payments, invoiceNumber: invoices.number, returnNumber: returns.number, returnOrderId: returns.orderId, companyName: companies.name })
      .from(payments).leftJoin(invoices, eq(invoices.id, payments.invoiceId)).leftJoin(returns, eq(returns.id, payments.returnId))
      .leftJoin(companies, eq(companies.id, payments.companyId))
      .where(cond).orderBy(desc(payments.paidOn), desc(payments.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
    const names = await memberNames(this.db, rows.map((r) => r.p.createdBy));
    return {
      items: rows.map((r) => ({
        id: r.p.id, direction: r.p.direction, method: r.p.method, amount: r.p.amount, currency: r.p.currency, paidOn: r.p.paidOn, reference: r.p.reference, comment: r.p.comment,
        invoice: r.p.invoiceId ? { id: r.p.invoiceId, number: r.invoiceNumber } : null,
        return: r.p.returnId ? { id: r.p.returnId, number: r.returnNumber, orderId: r.returnOrderId } : null,
        company: r.p.companyId ? { id: r.p.companyId, name: r.companyName } : null, by: r.p.createdBy ? names.get(r.p.createdBy) ?? null : null,
      })),
      total, page: q.page, limit: q.limit,
    };
  }

  async createPayment(input: z.output<typeof createPaymentSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const common = { tenantId: me.tenantId, method: input.method, amount: r2(input.amount), paidOn: input.paidOn ?? today(), reference: input.reference ?? null, comment: input.comment ?? null, createdBy: me.id };
    if (input.invoiceId) {
      const inv = await this.invoice(input.invoiceId, true);
      if (inv.status === 'void') throw Errors.conflict('invoice_void');
      const due = r2(inv.total - inv.amountPaid);
      if (common.amount > due) throw new AppError(400, 'payment_exceeds_due', { due });
      const [p] = await tx.insert(payments).values({ ...common, direction: 'in', currency: inv.currency, invoiceId: inv.id, companyId: inv.companyId }).returning();
      await this.recalc(inv.id);
      await this.audit.record({ action: 'payment.received', entityType: 'invoice', entityId: inv.id, changes: { number: inv.number, amount: common.amount, method: input.method } });
      return p!;
    }
    const [ret] = await tx.select({ r: returns, companyId: orders.companyId }).from(returns).innerJoin(orders, eq(orders.id, returns.orderId)).where(eq(returns.id, input.returnId!)).for('update');
    if (!ret) throw Errors.badRequest('return_not_found');
    const [{ refunded }] = (await tx.select({ refunded: sql<string>`coalesce(sum(${payments.amount}), 0)` }).from(payments).where(eq(payments.returnId, ret.r.id))) as [{ refunded: string }];
    const due = r2(ret.r.refundAmount - Number(refunded));
    if (common.amount > due) throw new AppError(400, 'payment_exceeds_due', { due });
    const [p] = await tx.insert(payments).values({ ...common, direction: 'out', currency: ret.r.currency, returnId: ret.r.id, companyId: ret.companyId }).returning();
    await this.audit.record({ action: 'payment.refunded', entityType: 'order', entityId: ret.r.orderId, changes: { return: ret.r.number, amount: common.amount, method: input.method } });
    return p!;
  }

  async deletePayment(id: string) {
    const tx = this.db.tx;
    const [p] = await tx.select().from(payments).where(eq(payments.id, id)).for('update');
    if (!p) throw Errors.notFound('payment_not_found');
    await tx.delete(payments).where(eq(payments.id, id));
    if (p.invoiceId) await this.recalc(p.invoiceId);
    await this.audit.record({
      action: 'payment.deleted', entityType: p.invoiceId ? 'invoice' : 'return', entityId: (p.invoiceId ?? p.returnId)!,
      changes: { amount: p.amount, method: p.method, paidOn: p.paidOn, direction: p.direction },
    });
  }

  /** Refunds recorded for the returns of an order. */
  async refunds(returnIds: string[]) {
    if (!returnIds.length) return new Map<string, number>();
    const rows = await this.db.tx.select({ id: payments.returnId, sum: sql<string>`sum(${payments.amount})` }).from(payments).where(inArray(payments.returnId, returnIds)).groupBy(payments.returnId);
    return new Map(rows.map((r) => [r.id!, Number(r.sum)]));
  }

  // ---------------------------------------------------------------- helpers
  private async recalc(invoiceId: string) {
    const tx = this.db.tx;
    const [{ paid }] = (await tx.select({ paid: sql<string>`coalesce(sum(${payments.amount}), 0)` }).from(payments).where(eq(payments.invoiceId, invoiceId))) as [{ paid: string }];
    const inv = await this.invoice(invoiceId);
    const amountPaid = r2(Number(paid));
    await tx.update(invoices).set({ amountPaid, status: statusFor(amountPaid, inv.total) }).where(eq(invoices.id, invoiceId));
  }

  private async writeItems(inv: Invoice, items: (ItemInput & { orderItemId?: string })[]) {
    const tx = this.db.tx;
    const me = currentMember();
    let subtotal = 0, discountTotal = 0, taxTotal = 0, total = 0;
    const values = items.map((it, k) => {
      const p = priceLine(it.qty, it.unitPrice, it.discountPct, it.vatRate);
      subtotal += p.gross; discountTotal += p.discount; taxTotal += p.tax; total += p.total;
      return {
        tenantId: me.tenantId, invoiceId: inv.id, lineNo: k + 1, variantId: it.variantId ?? null, orderItemId: it.orderItemId ?? null, description: it.description,
        unit: it.unit, qty: it.qty, unitPrice: it.unitPrice, discountPct: it.discountPct, vatRate: it.vatRate, discountTotal: p.discount, taxTotal: p.tax, lineTotal: p.total,
      };
    });
    await tx.insert(invoiceItems).values(values);
    total = r2(total);
    await tx.update(invoices).set({ subtotal: r2(subtotal), discountTotal: r2(discountTotal), taxTotal: r2(taxTotal), total, status: statusFor(inv.amountPaid, total) }).where(eq(invoices.id, inv.id));
  }

  private async invoice(id: string, lock = false) {
    const q = this.db.tx.select().from(invoices).where(eq(invoices.id, id));
    const [inv] = lock ? await q.for('update') : await q;
    if (!inv) throw Errors.notFound('invoice_not_found');
    return inv;
  }

  private async assertRelated(companyId?: string | null, contactId?: string | null) {
    if (companyId) await requireClient(this.db, 'company', companyId).catch(() => { throw Errors.badRequest('company_not_found'); });
    if (contactId) await requireClient(this.db, 'contact', contactId).catch(() => { throw Errors.badRequest('contact_not_found'); });
  }

  private async defaultLegalEntity() {
    const [le] = await this.db.tx.select({ id: legalEntities.id }).from(legalEntities).where(and(eq(legalEntities.isDefault, true), isNull(legalEntities.deletedAt)));
    return le?.id ?? null;
  }

  private async legalEntity(id: string | null) {
    if (!id) return null;
    const [le] = await this.db.tx.select({ id: legalEntities.id }).from(legalEntities).where(and(eq(legalEntities.id, id), isNull(legalEntities.deletedAt)));
    if (!le) throw Errors.badRequest('legal_entity_not_found');
    return le.id;
  }

  private async baseCurrency() {
    const [t] = await this.db.tx.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, currentMember().tenantId));
    return t!.c;
  }
}
