import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { NON_PAYER_VAT_NUMBER, registrationDeadline, type cancelTaxInvoiceSchema, type registerTaxInvoiceSchema, type taxInvoiceQuerySchema, type vatSettingsSchema } from '@crm/shared';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import {
  companies, invoiceItems, invoices, legalEntities, orderItems, orders, payments, productVariants, products, returnItems, returns, taxInvoices, vatSettings,
  type TaxInvoiceLine,
} from '../../db/schema';
import { AuditService, type AuditListener } from '../audit/audit.service';
import { memberNames } from '../crm/access';
import { AccountingService, today } from './accounting.service';

const r2 = (v: number) => Math.round(v * 100) / 100;
const kyivDate = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
type Settings = typeof vatSettings.$inferSelect;
type TaxInvoice = typeof taxInvoices.$inferSelect;
interface Item { name: string; uktzed: string | null; unit: string; qty: number; lineTotal: number; taxTotal: number; vatRate: number | null; orderItemId?: string }

/** What a tax invoice is issued against: an order, or an invoice that has no order. */
interface Basis {
  orderId: string | null; invoiceId: string | null; number: number; label: string; legalEntityId: string | null; currency: string; companyId: string | null;
  total: number; shipped: number; shippedOn: string | null; paid: number; lastPaidOn: string | null; lastPaymentId: string | null; items: Item[];
}

/**
 * ПДВ: tax invoices by the first-event rule (shipment or payment, whichever comes first, for the amount not yet covered),
 * adjustments for customer returns, registration deadlines and the month summary. Runs with the sale in a savepoint:
 * a problem is recorded in the settings and never blocks the sale.
 */
@Injectable()
export class VatService implements OnModuleInit {
  private readonly logger = new Logger('VAT');

  constructor(private readonly db: DatabaseService, private readonly audit: AuditService, private readonly accounting: AccountingService) {}

  onModuleInit() {
    this.audit.subscribe(this.onEvent);
  }

  // ---------------------------------------------------------------- settings
  private async entity(legalEntityId: string) {
    const [le] = await this.db.tx.select().from(legalEntities).where(and(eq(legalEntities.id, legalEntityId), isNull(legalEntities.deletedAt)));
    if (!le) throw Errors.notFound('legal_entity_not_found');
    return le;
  }

  async settings(legalEntityId: string) {
    const le = await this.entity(legalEntityId);
    const [s] = await this.db.tx.select().from(vatSettings).where(eq(vatSettings.legalEntityId, legalEntityId));
    return {
      vatPayer: le.vatPayer, isEnabled: s?.isEnabled ?? false, startDate: s?.startDate ?? `${today().slice(0, 7)}-01`,
      lastError: s?.lastError ?? null, lastErrorAt: s?.lastErrorAt ?? null,
    };
  }

  async saveSettings(legalEntityId: string, input: z.output<typeof vatSettingsSchema>) {
    const le = await this.entity(legalEntityId);
    if (input.isEnabled && !le.vatPayer) throw Errors.badRequest('not_vat_payer');
    const me = currentMember();
    const values = { isEnabled: input.isEnabled, startDate: input.startDate, lastError: null, lastErrorAt: null };
    await this.db.tx.insert(vatSettings).values({ tenantId: me.tenantId, legalEntityId, ...values })
      .onConflictDoUpdate({ target: [vatSettings.tenantId, vatSettings.legalEntityId], set: values });
    await this.audit.record({ action: 'vat.saved', entityType: 'legal_entity', entityId: legalEntityId, changes: values });
    return this.settings(legalEntityId);
  }

  // ---------------------------------------------------------------- register
  async list(q: z.output<typeof taxInvoiceQuerySchema>) {
    await this.entity(q.legalEntityId);
    const from = `${q.month}-01`;
    const to = new Date(Date.UTC(Number(q.month.slice(0, 4)), Number(q.month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const rows = await this.db.tx.select().from(taxInvoices).where(and(
      eq(taxInvoices.legalEntityId, q.legalEntityId), gte(taxInvoices.issueDate, from), lte(taxInvoices.issueDate, to),
      q.status ? eq(taxInvoices.status, q.status) : undefined,
    )).orderBy(asc(taxInvoices.issueDate), asc(taxInvoices.createdAt), desc(taxInvoices.kind), asc(taxInvoices.number));
    const live = rows.filter((r) => r.status !== 'canceled');
    const sum = (k: TaxInvoice['kind'], f: 'baseAmount' | 'vatAmount') => r2(live.filter((r) => r.kind === k).reduce((s, r) => s + r[f], 0));
    const summary = {
      invoices: { count: live.filter((r) => r.kind === 'tax_invoice').length, base: sum('tax_invoice', 'baseAmount'), vat: sum('tax_invoice', 'vatAmount') },
      adjustments: { count: live.filter((r) => r.kind === 'adjustment').length, base: sum('adjustment', 'baseAmount'), vat: sum('adjustment', 'vatAmount') },
      liabilities: r2(sum('tax_invoice', 'vatAmount') + sum('adjustment', 'vatAmount')),
      unregistered: live.filter((r) => r.status === 'draft').length,
    };
    return { items: await this.decorate(rows), summary };
  }

  /** Drafts whose registration deadline is today or has passed / comes within 3 days, for all legal entities. */
  async due() {
    const soon = new Date(Date.now() + 3 * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    const rows = await this.db.tx.select().from(taxInvoices).where(and(eq(taxInvoices.status, 'draft'), lte(taxInvoices.deadline, soon))).orderBy(asc(taxInvoices.deadline));
    return this.decorate(rows);
  }

  async get(id: string) {
    const [row] = await this.db.tx.select().from(taxInvoices).where(eq(taxInvoices.id, id));
    if (!row) throw Errors.notFound('tax_invoice_not_found');
    const [out] = await this.decorate([row]);
    const [le] = await this.db.tx.select().from(legalEntities).where(eq(legalEntities.id, row.legalEntityId));
    const [corrects] = row.correctsId ? await this.db.tx.select({ id: taxInvoices.id, number: taxInvoices.number, issueDate: taxInvoices.issueDate }).from(taxInvoices).where(eq(taxInvoices.id, row.correctsId)) : [];
    return { ...out!, seller: { name: le!.name, taxId: le!.taxId, vatNumber: le!.vatNumber, address: le!.legalAddress }, corrects: corrects ?? null };
  }

  private async decorate(rows: TaxInvoice[]) {
    const tx = this.db.tx;
    const orderIds = [...new Set(rows.map((r) => r.orderId).filter((x): x is string => !!x))];
    const invIds = [...new Set(rows.map((r) => r.invoiceId).filter((x): x is string => !!x))];
    const ord = orderIds.length ? await tx.select({ id: orders.id, number: orders.number }).from(orders).where(inArray(orders.id, orderIds)) : [];
    const inv = invIds.length ? await tx.select({ id: invoices.id, number: invoices.number }).from(invoices).where(inArray(invoices.id, invIds)) : [];
    const names = await memberNames(this.db, rows.map((r) => r.createdBy));
    const t = today();
    return rows.map((r) => ({
      id: r.id, kind: r.kind, number: r.number, issueDate: r.issueDate, firstEvent: r.firstEvent, status: r.status,
      buyer: { companyId: r.companyId, name: r.buyerName, vatNumber: r.buyerVatNumber, nonPayer: r.nonPayer },
      order: ord.find((o) => o.id === r.orderId) ?? null, invoice: inv.find((i) => i.id === r.invoiceId) ?? null, returnId: r.returnId, correctsId: r.correctsId,
      total: r.total, baseAmount: r.baseAmount, vatAmount: r.vatAmount, currency: r.currency, lines: r.lines,
      deadline: r.deadline, overdue: r.status === 'draft' && r.deadline < t,
      registrationNo: r.registrationNo, registeredOn: r.registeredOn, cancelReason: r.cancelReason,
      createdBy: r.createdBy ? names.get(r.createdBy) ?? null : null, createdAt: r.createdAt,
    }));
  }

  private async findDraft(id: string) {
    const [row] = await this.db.tx.select().from(taxInvoices).where(eq(taxInvoices.id, id));
    if (!row) throw Errors.notFound('tax_invoice_not_found');
    if (row.status !== 'draft') throw Errors.conflict(row.status === 'registered' ? 'tax_invoice_registered' : 'tax_invoice_canceled');
    return row;
  }

  /** The registration number from ЄРПН (the document itself is signed and sent in M.E.Doc / Вчасно). */
  async register(id: string, input: z.output<typeof registerTaxInvoiceSchema>) {
    const row = await this.findDraft(id);
    if (input.registeredOn < row.issueDate) throw Errors.badRequest('registration_date_invalid');
    await this.db.tx.update(taxInvoices).set({ status: 'registered', registrationNo: input.registrationNo, registeredOn: input.registeredOn }).where(eq(taxInvoices.id, id));
    await this.audit.record({ action: 'tax_invoice.registered', entityType: 'tax_invoice', entityId: id, changes: { number: row.number, kind: row.kind, registrationNo: input.registrationNo } });
    return this.get(id);
  }

  async cancel(id: string, input: z.output<typeof cancelTaxInvoiceSchema>) {
    const row = await this.findDraft(id);
    const [adj] = await this.db.tx.select({ id: taxInvoices.id }).from(taxInvoices).where(and(eq(taxInvoices.correctsId, id), ne(taxInvoices.status, 'canceled')));
    if (adj) throw Errors.conflict('tax_invoice_has_adjustments');
    await this.db.tx.update(taxInvoices).set({ status: 'canceled', cancelReason: input.reason }).where(eq(taxInvoices.id, id));
    await this.audit.record({ action: 'tax_invoice.canceled', entityType: 'tax_invoice', entityId: id, changes: { number: row.number, kind: row.kind, reason: input.reason } });
    return this.get(id);
  }

  /** Issues what is missing since the start date (e.g. after turning tax invoices on). */
  async sync(legalEntityId: string) {
    const [s] = await this.db.tx.select().from(vatSettings).where(and(eq(vatSettings.legalEntityId, legalEntityId), eq(vatSettings.isEnabled, true)));
    if (!s) throw Errors.badRequest('vat_disabled');
    const tx = this.db.tx;
    const from = new Date(`${s.startDate}T00:00:00+02:00`);
    const shipped = await tx.select({ id: orders.id }).from(orders).where(and(inArray(orders.status, ['shipped', 'completed']), gte(orders.shippedAt, from)));
    const paid = await tx.selectDistinct({ orderId: invoices.orderId, invoiceId: invoices.id }).from(payments).innerJoin(invoices, eq(invoices.id, payments.invoiceId))
      .where(and(eq(payments.direction, 'in'), gte(payments.paidOn, s.startDate), ne(invoices.status, 'void')));
    const orderIds = [...new Set([...shipped.map((o) => o.id), ...paid.map((p) => p.orderId).filter((x): x is string => !!x)])];
    const before = await tx.select({ id: taxInvoices.id }).from(taxInvoices).where(eq(taxInvoices.legalEntityId, legalEntityId));
    const bases = [
      ...(await Promise.all(orderIds.map((id) => this.orderBasis(id)))),
      ...(await Promise.all(paid.filter((p) => !p.orderId).map((p) => this.invoiceBasis(p.invoiceId)))),
    ].filter((b): b is Basis => !!b && b.legalEntityId === legalEntityId);
    for (const b of bases) {
      await this.guard(s, b.label, () => this.issue(s, b));
      if (b.orderId) await this.guard(s, b.label, () => this.adjustReturns(s, b));
    }
    const after = await tx.select({ id: taxInvoices.id }).from(taxInvoices).where(eq(taxInvoices.legalEntityId, legalEntityId));
    return { created: after.length - before.length };
  }

  // ---------------------------------------------------------------- events
  private readonly onEvent: AuditListener = async (entry) => {
    if (!entry.entityId || !['order.shipped', 'order.returned', 'payment.received'].includes(entry.action)) return;
    const enabled = await this.db.tx.select().from(vatSettings).where(eq(vatSettings.isEnabled, true));
    if (!enabled.length) return;
    let basis: Basis | null;
    if (entry.action === 'payment.received') {
      const [inv] = await this.db.tx.select({ orderId: invoices.orderId }).from(invoices).where(eq(invoices.id, entry.entityId));
      basis = inv?.orderId ? await this.orderBasis(inv.orderId) : await this.invoiceBasis(entry.entityId);
    } else basis = await this.orderBasis(entry.entityId);
    const s = basis && enabled.find((x) => x.legalEntityId === basis!.legalEntityId);
    if (!basis || !s) return;
    await this.guard(s, basis.label, () => (entry.action === 'order.returned' ? this.adjustReturns(s, basis!) : this.issue(s, basis!)));
  };

  private async guard(s: Settings, what: string, fn: () => Promise<void>) {
    const tx = this.db.tx;
    await tx.execute(sql`SAVEPOINT vat_doc`);
    try {
      await fn();
      await tx.execute(sql`RELEASE SAVEPOINT vat_doc`);
    } catch (e) {
      await tx.execute(sql`ROLLBACK TO SAVEPOINT vat_doc`);
      await tx.execute(sql`RELEASE SAVEPOINT vat_doc`);
      const code = (e as { response?: { code?: string } }).response?.code ?? (e as Error).message;
      this.logger.warn(`${what}: ${code}`);
      await tx.update(vatSettings).set({ lastError: `${what}: ${code}`.slice(0, 500), lastErrorAt: new Date() }).where(eq(vatSettings.legalEntityId, s.legalEntityId));
    }
  }

  private async orderBasis(orderId: string): Promise<Basis | null> {
    const tx = this.db.tx;
    const [o] = await tx.select().from(orders).where(eq(orders.id, orderId));
    if (!o) return null;
    const { of } = await this.accounting.entityOfOrders([orderId]);
    const pays = await tx.select({ id: payments.id, amount: payments.amount, paidOn: payments.paidOn }).from(payments)
      .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
      .where(and(eq(invoices.orderId, orderId), ne(invoices.status, 'void'), eq(payments.direction, 'in'))).orderBy(asc(payments.paidOn), asc(payments.createdAt));
    const items = await tx.select({ i: orderItems, uktzed: products.uktzed }).from(orderItems)
      .innerJoin(productVariants, eq(productVariants.id, orderItems.variantId)).innerJoin(products, eq(products.id, productVariants.productId))
      .where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.lineNo));
    const shipped = o.status === 'shipped' || o.status === 'completed';
    return {
      orderId, invoiceId: null, number: o.number, label: `order ${o.number}`, legalEntityId: of(orderId), currency: o.currency, companyId: o.companyId,
      total: o.total, shipped: shipped ? o.total : 0, shippedOn: shipped && o.shippedAt ? kyivDate(o.shippedAt) : null,
      paid: r2(pays.reduce((s, p) => s + p.amount, 0)), lastPaidOn: pays.at(-1)?.paidOn ?? null, lastPaymentId: pays.at(-1)?.id ?? null,
      items: items.map((x) => ({ name: x.i.name, uktzed: x.uktzed, unit: x.i.unit, qty: x.i.qty, lineTotal: x.i.lineTotal, taxTotal: x.i.taxTotal, vatRate: x.i.vatRate, orderItemId: x.i.id })),
    };
  }

  private async invoiceBasis(invoiceId: string): Promise<Basis | null> {
    const tx = this.db.tx;
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!inv || inv.status === 'void') return null;
    const { def } = await this.accounting.entityOfOrders([]);
    const pays = await tx.select({ id: payments.id, amount: payments.amount, paidOn: payments.paidOn }).from(payments)
      .where(and(eq(payments.invoiceId, invoiceId), eq(payments.direction, 'in'))).orderBy(asc(payments.paidOn), asc(payments.createdAt));
    const items = await tx.select({ i: invoiceItems, uktzed: products.uktzed }).from(invoiceItems)
      .leftJoin(productVariants, eq(productVariants.id, invoiceItems.variantId)).leftJoin(products, eq(products.id, productVariants.productId))
      .where(eq(invoiceItems.invoiceId, invoiceId)).orderBy(asc(invoiceItems.lineNo));
    return {
      orderId: null, invoiceId, number: inv.number, label: `invoice ${inv.number}`, legalEntityId: inv.legalEntityId ?? def, currency: inv.currency, companyId: inv.companyId,
      total: inv.total, shipped: 0, shippedOn: null,
      paid: r2(pays.reduce((s, p) => s + p.amount, 0)), lastPaidOn: pays.at(-1)?.paidOn ?? null, lastPaymentId: pays.at(-1)?.id ?? null,
      items: items.map((x) => ({ name: x.i.description, uktzed: x.uktzed ?? null, unit: x.i.unit, qty: x.i.qty, lineTotal: x.i.lineTotal, taxTotal: x.i.taxTotal, vatRate: x.i.vatRate })),
    };
  }

  private async buyer(companyId: string | null) {
    const [c] = companyId ? await this.db.tx.select({ name: companies.name, legalName: companies.legalName, vatNumber: companies.vatNumber }).from(companies).where(eq(companies.id, companyId)) : [];
    return c?.vatNumber
      ? { buyerName: c.legalName ?? c.name, buyerVatNumber: c.vatNumber, nonPayer: false }
      : { buyerName: 'Неплатник', buyerVatNumber: NON_PAYER_VAT_NUMBER, nonPayer: true };
  }

  private async nextNumber(s: Settings, kind: TaxInvoice['kind'], date: string) {
    const r = await this.db.tx.execute<{ last: number }>(sql`
      INSERT INTO app.document_counters (tenant_id, kind, last) VALUES (${s.tenantId}, ${`${kind}:${s.legalEntityId}:${date.slice(0, 7)}`}, 1)
      ON CONFLICT (tenant_id, kind) DO UPDATE SET last = app.document_counters.last + 1 RETURNING last`);
    return Number(r.rows[0]!.last);
  }

  private static lines(items: Item[], share: (i: Item) => number): TaxInvoiceLine[] {
    return items.map((i) => {
      const k = share(i);
      const total = i.lineTotal * k;
      const vat = r2(i.taxTotal * k);
      const base = r2(total - vat);
      const qty = Math.round(i.qty * k * 10000) / 10000;
      return { name: i.name, uktzed: i.uktzed, unit: i.unit, qty, price: qty ? Math.round((base / qty) * 100) / 100 : 0, base, vatRate: i.vatRate, vat };
    }).filter((l) => l.qty !== 0 && (l.base !== 0 || l.vat !== 0));
  }

  /** First event: liabilities arise on max(shipped, paid); a tax invoice covers what earlier ones did not. */
  private async issue(s: Settings, b: Basis) {
    const tx = this.db.tx;
    const le = await this.entity(s.legalEntityId);
    if (!le.vatPayer) return;
    if (b.currency !== le.currency) throw Errors.badRequest('vat_currency_unsupported');
    const covered = await tx.select({ total: taxInvoices.total }).from(taxInvoices).where(and(
      b.orderId ? eq(taxInvoices.orderId, b.orderId) : eq(taxInvoices.invoiceId, b.invoiceId!), eq(taxInvoices.kind, 'tax_invoice'), ne(taxInvoices.status, 'canceled')));
    const already = r2(covered.reduce((x, c) => x + c.total, 0));
    const due = r2(Math.min(Math.max(b.shipped, b.paid), b.total) - already);
    if (due <= 0 || !b.total) return;
    const byShipment = b.shipped >= b.paid;
    const date = (byShipment ? b.shippedOn : b.lastPaidOn) ?? today();
    if (date < s.startDate) return;
    const k = due / b.total;
    let lines = VatService.lines(b.items, () => k);
    if (Math.abs(k - 1) > 1e-9) {
      // part of the order (a prepayment, or the rest after one): one line per VAT rate
      const what = b.orderId ? `за замовленням № ${b.number}` : `за рахунком № ${b.number}`;
      const rates = [...new Set(lines.map((l) => l.vatRate))];
      lines = rates.map((rate) => {
        const ls = lines.filter((l) => l.vatRate === rate);
        const base = r2(ls.reduce((x, l) => x + l.base, 0));
        return { name: `${byShipment ? 'Товари (послуги)' : 'Попередня оплата'} ${what}`, uktzed: null, unit: 'послуга', qty: 1, price: base, base, vatRate: rate, vat: r2(ls.reduce((x, l) => x + l.vat, 0)) };
      });
    }
    const vat = r2(lines.reduce((x, l) => x + l.vat, 0));
    const base = r2(due - vat);
    await tx.insert(taxInvoices).values({
      tenantId: s.tenantId, legalEntityId: s.legalEntityId, kind: 'tax_invoice', number: await this.nextNumber(s, 'tax_invoice', date), issueDate: date,
      firstEvent: byShipment ? 'shipment' : 'payment', companyId: b.companyId, ...(await this.buyer(b.companyId)),
      orderId: b.orderId, invoiceId: b.invoiceId, paymentId: byShipment ? null : b.lastPaymentId,
      total: due, baseAmount: base, vatAmount: vat, currency: b.currency, lines, deadline: registrationDeadline(date),
    });
  }

  /** Customer returns of the order: a negative adjustment to the order's tax invoice. */
  private async adjustReturns(s: Settings, b: Basis) {
    const tx = this.db.tx;
    const le = await this.entity(s.legalEntityId);
    if (!le.vatPayer || !b.orderId) return;
    const [target] = await tx.select().from(taxInvoices).where(and(eq(taxInvoices.orderId, b.orderId), eq(taxInvoices.kind, 'tax_invoice'), ne(taxInvoices.status, 'canceled')))
      .orderBy(desc(taxInvoices.issueDate), desc(taxInvoices.number)).limit(1);
    if (!target) return; // nothing was declared for this order
    const rets = await tx.select().from(returns).where(and(eq(returns.orderId, b.orderId),
      sql`not exists (select 1 from app.tax_invoices t where t.tenant_id = ${returns.tenantId} and t.return_id = ${returns.id} and t.status <> 'canceled')`));
    for (const r of rets) {
      const date = kyivDate(r.createdAt);
      if (date < s.startDate) continue;
      const qtys = new Map((await tx.select().from(returnItems).where(eq(returnItems.returnId, r.id))).map((x) => [x.orderItemId, x.qty]));
      const lines = VatService.lines(b.items, (i) => (i.orderItemId && qtys.has(i.orderItemId) && i.qty ? -qtys.get(i.orderItemId)! / i.qty : 0));
      if (!lines.length) continue;
      const base = r2(lines.reduce((x, l) => x + l.base, 0));
      const vat = r2(lines.reduce((x, l) => x + l.vat, 0));
      await tx.insert(taxInvoices).values({
        tenantId: s.tenantId, legalEntityId: s.legalEntityId, kind: 'adjustment', number: await this.nextNumber(s, 'adjustment', date), issueDate: date,
        firstEvent: 'return', companyId: target.companyId, buyerName: target.buyerName, buyerVatNumber: target.buyerVatNumber, nonPayer: target.nonPayer,
        orderId: b.orderId, returnId: r.id, correctsId: target.id,
        total: r2(base + vat), baseAmount: base, vatAmount: vat, currency: target.currency, lines, deadline: registrationDeadline(date),
      });
    }
  }
}
