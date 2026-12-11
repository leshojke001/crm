import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { DEFAULT_POSTING_ACCOUNTS, POSTING_ACCOUNT_KEYS, type postingSettingsSchema } from '@crm/shared';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import {
  accounts, invoices, journalEntries, journalLines, legalEntities, orderItems, orders, payments, postingSettings, productVariants, products,
  returnItems, returns, stockDocuments, stockMovements, type PostingAccounts,
} from '../../db/schema';
import { AuditService, type AuditListener } from '../audit/audit.service';
import { AccountingService, today } from './accounting.service';

type Settings = typeof postingSettings.$inferSelect;
type Line = { accountId: string; debit: number; credit: number; companyId?: string | null };
const r2 = (v: number) => Math.round(v * 100) / 100;
const kyivDate = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
const EVENTS = new Set(['order.shipped', 'order.returned', 'payment.received', 'payment.refunded', 'payment.deleted']);

/** A document that can be posted, with the legal entity it belongs to. */
interface Scope { orderId?: string; invoiceId?: string; types?: Doc['type'][] }
interface Doc { type: 'sale' | 'return' | 'payment'; id: string; legalEntityId: string; date: string; label: string }

/**
 * Automatic postings: shipments, customer returns and payments become journal entries of the legal entity (once per
 * document). Runs with the change, in a savepoint: a posting problem is recorded in the settings and never blocks sales.
 */
@Injectable()
export class PostingService implements OnModuleInit {
  private readonly logger = new Logger('Postings');

  constructor(private readonly db: DatabaseService, private readonly audit: AuditService, private readonly accounting: AccountingService) {}

  onModuleInit() {
    this.audit.subscribe(this.onEvent);
  }

  // ---------------------------------------------------------------- settings
  async settings(legalEntityId: string) {
    await this.accounting.accounts(legalEntityId); // must be enabled
    const [s] = await this.db.tx.select().from(postingSettings).where(eq(postingSettings.legalEntityId, legalEntityId));
    const [pending] = s?.isEnabled ? [await this.pendingDocs(legalEntityId, s)] : [[]];
    return {
      isEnabled: s?.isEnabled ?? false, startDate: s?.startDate ?? `${today().slice(0, 7)}-01`, accounts: { ...DEFAULT_POSTING_ACCOUNTS, ...s?.accounts },
      lastError: s?.lastError ?? null, lastErrorAt: s?.lastErrorAt ?? null, pending: pending!.length,
    };
  }

  async saveSettings(legalEntityId: string, input: z.output<typeof postingSettingsSchema>) {
    const chart = await this.accounting.accounts(legalEntityId);
    const issues = POSTING_ACCOUNT_KEYS.flatMap((k) => {
      const a = chart.find((x) => x.code === input.accounts[k]);
      const code = !a ? 'account_not_found' : !a.isPostable ? 'account_not_postable' : !a.isActive ? 'account_inactive' : null;
      return code ? [{ path: `accounts.${k}`, code: 'custom', message: code }] : [];
    });
    if (issues.length) throw Errors.badRequest('validation_failed', issues);
    const me = currentMember();
    const values = { isEnabled: input.isEnabled, startDate: input.startDate, accounts: input.accounts, lastError: null, lastErrorAt: null };
    await this.db.tx.insert(postingSettings).values({ tenantId: me.tenantId, legalEntityId, ...values })
      .onConflictDoUpdate({ target: [postingSettings.tenantId, postingSettings.legalEntityId], set: values });
    await this.audit.record({ action: 'postings.saved', entityType: 'legal_entity', entityId: legalEntityId, changes: { isEnabled: input.isEnabled, startDate: input.startDate } });
    return this.settings(legalEntityId);
  }

  /** Posts every document since the start date that has no entry yet (e.g. after turning postings on). */
  async sync(legalEntityId: string) {
    const s = await this.enabled(legalEntityId);
    if (!s) throw Errors.badRequest('postings_disabled');
    const docs = await this.pendingDocs(legalEntityId, s);
    let posted = 0;
    const failed: { label: string; error: string }[] = [];
    for (const d of docs) {
      const error = await this.tryPost(s, d);
      if (error) failed.push({ label: d.label, error }); else posted++;
    }
    return { posted, failed };
  }

  // ---------------------------------------------------------------- events
  private readonly onEvent: AuditListener = async (entry) => {
    if (!EVENTS.has(entry.action) || !entry.entityId) return;
    const all = await this.db.tx.select().from(postingSettings).where(eq(postingSettings.isEnabled, true));
    for (const s of all) {
      if (entry.action === 'payment.deleted') {
        await this.guard(s, 'payment', () => this.reverseOrphanPayments(s));
        continue;
      }
      const scope: Scope = entry.action === 'order.shipped' ? { orderId: entry.entityId, types: ['sale'] }
        : entry.action === 'order.returned' ? { orderId: entry.entityId, types: ['return'] }
        : entry.action === 'payment.received' ? { invoiceId: entry.entityId, types: ['payment'] }
        : { orderId: entry.entityId, types: ['payment'] };
      for (const d of await this.pendingDocs(s.legalEntityId, s, scope)) await this.tryPost(s, d);
    }
  };

  private async guard(s: Settings, what: string, fn: () => Promise<void>) {
    const tx = this.db.tx;
    await tx.execute(sql`SAVEPOINT auto_posting`);
    try {
      await fn();
      await tx.execute(sql`RELEASE SAVEPOINT auto_posting`);
      return null;
    } catch (e) {
      await tx.execute(sql`ROLLBACK TO SAVEPOINT auto_posting`);
      await tx.execute(sql`RELEASE SAVEPOINT auto_posting`);
      const code = (e as { response?: { code?: string } }).response?.code ?? (e as Error).message;
      const message = `${what}: ${code}`.slice(0, 500);
      this.logger.warn(message);
      await tx.update(postingSettings).set({ lastError: message, lastErrorAt: new Date() }).where(eq(postingSettings.legalEntityId, s.legalEntityId));
      return code;
    }
  }

  private tryPost(s: Settings, d: Doc) {
    return this.guard(s, d.label, () => this.post(s, d));
  }

  private async enabled(legalEntityId: string) {
    const [s] = await this.db.tx.select().from(postingSettings).where(and(eq(postingSettings.legalEntityId, legalEntityId), eq(postingSettings.isEnabled, true)));
    return s ?? null;
  }

  // ---------------------------------------------------------------- documents
  /** The legal entity of an order: the one on its invoice, otherwise the organization's default. */
  private async entityOfOrders(orderIds: string[]) {
    const tx = this.db.tx;
    const [def] = await tx.select({ id: legalEntities.id }).from(legalEntities).where(and(eq(legalEntities.isDefault, true), isNull(legalEntities.deletedAt)));
    const inv = orderIds.length ? await tx.select({ orderId: invoices.orderId, le: invoices.legalEntityId }).from(invoices)
      .where(and(inArray(invoices.orderId, orderIds), ne(invoices.status, 'void'))) : [];
    return { def: def?.id ?? null, of: (orderId: string) => inv.find((i) => i.orderId === orderId && i.le)?.le ?? def?.id ?? null };
  }

  /** Documents since the start date that belong to this legal entity and have no automatic entry yet. */
  async pendingDocs(legalEntityId: string, s: Settings, scope: Scope = {}): Promise<Doc[]> {
    const tx = this.db.tx;
    const want = (t: Doc['type']) => !scope.types || scope.types.includes(t);
    const done = async (type: string, ids: string[]) => ids.length
      ? new Set((await tx.select({ id: journalEntries.sourceId }).from(journalEntries).where(and(eq(journalEntries.sourceType, type), inArray(journalEntries.sourceId, ids), isNull(journalEntries.reversalOfId)))).map((r) => r.id))
      : new Set<string | null>();
    const from = new Date(`${s.startDate}T00:00:00+02:00`);
    const sold = !want('sale') ? [] : await tx.select({ id: orders.id, number: orders.number, at: orders.shippedAt }).from(orders)
      .where(and(inArray(orders.status, ['shipped', 'completed']), gte(orders.shippedAt, from), scope.orderId ? eq(orders.id, scope.orderId) : undefined));
    const rets = !want('return') ? [] : await tx.select({ id: returns.id, number: returns.number, orderId: returns.orderId, at: returns.createdAt }).from(returns)
      .where(and(gte(returns.createdAt, from), scope.orderId ? eq(returns.orderId, scope.orderId) : undefined));
    const pays = !want('payment') ? [] : await tx.select({ p: payments, invLe: invoices.legalEntityId, retOrder: returns.orderId }).from(payments)
      .leftJoin(invoices, eq(invoices.id, payments.invoiceId)).leftJoin(returns, eq(returns.id, payments.returnId))
      .where(and(gte(payments.paidOn, s.startDate), scope.invoiceId ? eq(payments.invoiceId, scope.invoiceId) : undefined,
        scope.orderId ? eq(returns.orderId, scope.orderId) : undefined));
    const { def, of: le } = await this.entityOfOrders([...sold.map((o) => o.id), ...rets.map((r) => r.orderId), ...pays.map((p) => p.retOrder).filter((x): x is string => !!x)]);
    const [doneSale, doneRet, donePay] = await Promise.all([done('sale', sold.map((o) => o.id)), done('return', rets.map((r) => r.id)), done('payment', pays.map((p) => p.p.id))]);
    const out: Doc[] = [
      ...sold.filter((o) => !doneSale.has(o.id) && le(o.id) === legalEntityId).map((o) => ({ type: 'sale' as const, id: o.id, legalEntityId, date: kyivDate(o.at!), label: `order ${o.number}` })),
      ...rets.filter((r) => !doneRet.has(r.id) && le(r.orderId) === legalEntityId).map((r) => ({ type: 'return' as const, id: r.id, legalEntityId, date: kyivDate(r.at), label: `return ${r.number}` })),
      ...pays.filter((p) => !donePay.has(p.p.id) && (p.p.invoiceId ? (p.invLe ?? def) : p.retOrder ? le(p.retOrder) : null) === legalEntityId)
        .map((p) => ({ type: 'payment' as const, id: p.p.id, legalEntityId, date: p.p.paidOn, label: `payment ${p.p.id.slice(0, 8)}` })),
    ];
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  private async resolve(s: Settings) {
    const chart = await this.db.tx.select().from(accounts).where(eq(accounts.legalEntityId, s.legalEntityId));
    const acc = {} as Record<keyof PostingAccounts, string>;
    for (const k of POSTING_ACCOUNT_KEYS) {
      const a = chart.find((x) => x.code === s.accounts[k]);
      if (!a || !a.isPostable || !a.isActive) throw Errors.badRequest('posting_account_invalid', { account: s.accounts[k] });
      acc[k] = a.id;
    }
    return acc;
  }

  private async post(s: Settings, d: Doc) {
    const tx = this.db.tx;
    await this.accounting.assertOpen(s.legalEntityId, d.date);
    const acc = await this.resolve(s);
    const [le] = await tx.select({ currency: legalEntities.currency, vatPayer: legalEntities.vatPayer }).from(legalEntities).where(eq(legalEntities.id, s.legalEntityId));
    let lines: Line[] = [];
    let description = '';
    if (d.type === 'sale' || d.type === 'return') {
      const orderId = d.type === 'sale' ? d.id : (await tx.select({ o: returns.orderId }).from(returns).where(eq(returns.id, d.id)))[0]!.o;
      const [o] = await tx.select().from(orders).where(eq(orders.id, orderId));
      if (o!.currency !== le!.currency) throw Errors.badRequest('posting_currency_unsupported');
      const items = await tx.select({ i: orderItems, kind: products.kind }).from(orderItems)
        .innerJoin(productVariants, eq(productVariants.id, orderItems.variantId)).innerJoin(products, eq(products.id, productVariants.productId))
        .where(eq(orderItems.orderId, orderId));
      const share = new Map<string, number>(); // order item → share of it in this document
      let costDoc: string | null = null;
      if (d.type === 'sale') {
        for (const x of items) share.set(x.i.id, 1);
        const [doc] = await tx.select({ id: stockDocuments.id }).from(stockDocuments).where(and(eq(stockDocuments.orderId, orderId), eq(stockDocuments.kind, 'shipment')));
        costDoc = doc?.id ?? null;
        description = `Реалізація за замовленням № ${o!.number}`;
      } else {
        const [ret] = await tx.select().from(returns).where(eq(returns.id, d.id));
        for (const ri of await tx.select().from(returnItems).where(eq(returnItems.returnId, d.id))) {
          const it = items.find((x) => x.i.id === ri.orderItemId);
          if (it && it.i.qty) share.set(ri.orderItemId, Number(ri.qty) / Number(it.i.qty));
        }
        costDoc = ret!.stockDocumentId;
        description = `Повернення № ${ret!.number} за замовленням № ${o!.number}`;
      }
      let goods = 0, services = 0, vatGoods = 0, vatServices = 0;
      for (const x of items) {
        const k = share.get(x.i.id) ?? 0;
        const total = Number(x.i.lineTotal) * k;
        const vat = le!.vatPayer ? Number(x.i.taxTotal) * k : 0;
        if (x.kind === 'service') { services += total; vatServices += vat; } else { goods += total; vatGoods += vat; }
      }
      // cost of the goods that moved: the lot / serial cost, else the variant's last purchase price
      const cost = costDoc ? Math.abs(Number((await tx.select({ v: sql<string>`coalesce(sum(${stockMovements.qty} * coalesce(${stockMovements.unitCost}, ${productVariants.costPrice}, 0)), 0)` })
        .from(stockMovements).innerJoin(productVariants, eq(productVariants.id, stockMovements.variantId)).where(eq(stockMovements.documentId, costDoc)))[0]!.v)) : 0;
      const c = o!.companyId;
      lines = [
        { accountId: acc.receivable, debit: r2(goods) + r2(services), credit: 0, companyId: c },
        { accountId: acc.revenueGoods, debit: 0, credit: r2(goods) }, { accountId: acc.revenueServices, debit: 0, credit: r2(services) },
        { accountId: acc.revenueGoods, debit: r2(vatGoods), credit: 0 }, { accountId: acc.revenueServices, debit: r2(vatServices), credit: 0 },
        { accountId: acc.vat, debit: 0, credit: r2(r2(vatGoods) + r2(vatServices)) },
        { accountId: acc.cogs, debit: r2(cost), credit: 0 }, { accountId: acc.inventory, debit: 0, credit: r2(cost) },
      ];
      if (d.type === 'return') lines = lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
    } else {
      const [p] = await tx.select().from(payments).where(eq(payments.id, d.id));
      if (p!.currency !== le!.currency) throw Errors.badRequest('posting_currency_unsupported');
      const money = p!.method === 'cash' ? acc.cash : acc.bank;
      const amount = Number(p!.amount);
      const [inv] = p!.invoiceId ? await tx.select({ number: invoices.number }).from(invoices).where(eq(invoices.id, p!.invoiceId)) : [];
      description = p!.direction === 'in' ? `Оплата від покупця${inv ? ` за рахунком № ${inv.number}` : ''}` : 'Повернення коштів покупцю';
      lines = p!.direction === 'in'
        ? [{ accountId: money, debit: amount, credit: 0 }, { accountId: acc.receivable, debit: 0, credit: amount, companyId: p!.companyId }]
        : [{ accountId: acc.receivable, debit: amount, credit: 0, companyId: p!.companyId }, { accountId: money, debit: 0, credit: amount }];
    }
    await this.accounting.insertEntry({ tenantId: s.tenantId, legalEntityId: s.legalEntityId, date: d.date, description, createdBy: null, source: { type: d.type, id: d.id }, lines });
  }

  /** A deleted payment: its automatic entry gets a reversal today. */
  private async reverseOrphanPayments(s: Settings) {
    const tx = this.db.tx;
    const live = tx.select({ id: payments.id }).from(payments);
    const orphans = await tx.select().from(journalEntries).where(and(
      eq(journalEntries.legalEntityId, s.legalEntityId), eq(journalEntries.sourceType, 'payment'), eq(journalEntries.status, 'posted'),
      isNull(journalEntries.reversalOfId), notInArray(journalEntries.sourceId, live),
    )).orderBy(asc(journalEntries.number));
    for (const e of orphans) {
      const on = today();
      await this.accounting.assertOpen(s.legalEntityId, on);
      const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, e.id));
      await this.accounting.insertReversal(e, lines, on, null);
    }
  }
}
