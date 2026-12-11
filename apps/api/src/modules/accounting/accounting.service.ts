import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { accountCardQuerySchema, createAccountSchema, createJournalEntrySchema, journalQuerySchema, periodSchema, trialBalanceQuerySchema, updateAccountSchema } from '@crm/shared';
import { Errors, pgCode } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import { accounts, coaTemplates, companies, fiscalPeriods, invoices, journalEntries, journalLines, legalEntities } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { memberNames } from '../crm/access';

type O<T extends z.ZodType> = z.output<T>;
type Account = typeof accounts.$inferSelect;
const round = (v: number) => Math.round(v * 100) / 100;
const monthOf = (d: string) => `${d.slice(0, 7)}-01`;
export const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });

/**
 * Accounting of a legal entity: chart of accounts (Ukrainian plan), double-entry journal, closed months, trial
 * balance and account card. The database guarantees debit = credit, immutability of posted entries and closed months.
 */
@Injectable()
export class AccountingService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  // ---------------------------------------------------------------- legal entities and the chart
  async entities() {
    const tx = this.db.tx;
    const les = await tx.select().from(legalEntities).where(isNull(legalEntities.deletedAt)).orderBy(desc(legalEntities.isDefault), asc(legalEntities.name));
    const enabled = les.length ? await tx.select({ id: accounts.legalEntityId, n: count() }).from(accounts).where(inArray(accounts.legalEntityId, les.map((l) => l.id))).groupBy(accounts.legalEntityId) : [];
    return les.map((l) => ({
      id: l.id, name: l.shortName || l.name, taxId: l.taxId, currency: l.currency, vatPayer: l.vatPayer, isDefault: l.isDefault,
      enabled: enabled.some((e) => e.id === l.id && e.n > 0),
    }));
  }

  /** Turns accounting on: copies the country's chart of accounts to the legal entity. */
  async enable(legalEntityId: string) {
    const tx = this.db.tx;
    const me = currentMember();
    const le = await this.entity(legalEntityId, false);
    const [has] = await tx.select({ n: count() }).from(accounts).where(eq(accounts.legalEntityId, le.id));
    if (has!.n > 0) throw Errors.conflict('accounting_enabled');
    const tpl = await tx.select().from(coaTemplates).where(eq(coaTemplates.countryCode, le.countryCode)).orderBy(asc(coaTemplates.code));
    if (!tpl.length) throw Errors.badRequest('coa_template_missing');
    const ids = new Map<string, string>();
    for (const t of [...tpl].sort((a, b) => Number(!!a.parentCode) - Number(!!b.parentCode) || a.code.localeCompare(b.code))) {
      const [row] = await tx.insert(accounts).values({
        tenantId: me.tenantId, legalEntityId: le.id, code: t.code, name: t.name.uk, nameEn: t.name.en, kind: t.kind,
        parentId: t.parentCode ? ids.get(t.parentCode) ?? null : null, isPostable: !tpl.some((c) => c.parentCode === t.code), isSystem: true,
      }).returning({ id: accounts.id });
      ids.set(t.code, row!.id);
    }
    await this.audit.record({ action: 'accounting.enabled', entityType: 'legal_entity', entityId: le.id, changes: { name: le.name, accounts: tpl.length } });
    return this.accounts(le.id);
  }

  async accounts(legalEntityId: string) {
    await this.entity(legalEntityId);
    const rows = await this.db.tx.select().from(accounts).where(eq(accounts.legalEntityId, legalEntityId)).orderBy(asc(accounts.code));
    const used = rows.length ? await this.db.tx.selectDistinct({ id: journalLines.accountId }).from(journalLines).where(eq(journalLines.legalEntityId, legalEntityId)) : [];
    return rows.map((a) => ({ ...this.view(a), hasEntries: used.some((u) => u.id === a.id) }));
  }

  async createAccount(legalEntityId: string, input: O<typeof createAccountSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    await this.entity(legalEntityId);
    const [parent] = await tx.select().from(accounts).where(and(eq(accounts.id, input.parentId), eq(accounts.legalEntityId, legalEntityId)));
    if (!parent) throw Errors.notFound('account_not_found');
    if (!input.code.startsWith(`${parent.code}.`) || parent.code.includes('.')) throw Errors.badRequest('account_code_invalid');
    if (parent.isPostable) {
      const [l] = await tx.select({ id: journalLines.id }).from(journalLines).where(eq(journalLines.accountId, parent.id)).limit(1);
      if (l) throw Errors.conflict('account_has_entries');
      await tx.update(accounts).set({ isPostable: false }).where(eq(accounts.id, parent.id));
    }
    const [row] = await tx.insert(accounts).values({
      tenantId: me.tenantId, legalEntityId, code: input.code, name: input.name, kind: parent.kind, parentId: parent.id, isPostable: true, isSystem: false,
    }).returning().catch((e: unknown) => { throw pgCode(e) === '23505' ? Errors.conflict('account_code_taken') : e; });
    await this.audit.record({ action: 'account.created', entityType: 'account', entityId: row!.id, changes: { code: input.code, name: input.name } });
    return this.view(row!);
  }

  async updateAccount(id: string, input: O<typeof updateAccountSchema>) {
    const tx = this.db.tx;
    const [a] = await tx.select().from(accounts).where(eq(accounts.id, id));
    if (!a) throw Errors.notFound('account_not_found');
    if (input.name !== undefined && a.isSystem) throw Errors.badRequest('account_system');
    const [row] = await tx.update(accounts).set(input).where(eq(accounts.id, id)).returning();
    await this.audit.record({ action: 'account.updated', entityType: 'account', entityId: id, changes: { code: a.code, ...input } });
    return this.view(row!);
  }

  private view(a: Account) {
    return { id: a.id, code: a.code, name: a.name, nameEn: a.nameEn, parentId: a.parentId, kind: a.kind, isPostable: a.isPostable, isSystem: a.isSystem, isActive: a.isActive };
  }

  private async entity(id: string, mustBeEnabled = true) {
    const [le] = await this.db.tx.select().from(legalEntities).where(and(eq(legalEntities.id, id), isNull(legalEntities.deletedAt)));
    if (!le) throw Errors.notFound('legal_entity_not_found');
    if (mustBeEnabled) {
      const [a] = await this.db.tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.legalEntityId, id)).limit(1);
      if (!a) throw Errors.badRequest('accounting_not_enabled');
    }
    return le;
  }

  // ---------------------------------------------------------------- journal
  async createEntry(input: O<typeof createJournalEntrySchema>, source?: { type: string; id: string }) {
    const tx = this.db.tx;
    const me = currentMember();
    await this.entity(input.legalEntityId);
    await this.assertOpen(input.legalEntityId, input.date);
    const ids = [...new Set(input.lines.map((l) => l.accountId))];
    const accs = await tx.select().from(accounts).where(and(inArray(accounts.id, ids), eq(accounts.legalEntityId, input.legalEntityId)));
    for (const id of ids) {
      const a = accs.find((x) => x.id === id);
      if (!a) throw Errors.badRequest('account_not_found');
      if (!a.isPostable) throw Errors.badRequest('account_not_postable');
      if (!a.isActive) throw Errors.badRequest('account_inactive');
    }
    const cIds = [...new Set(input.lines.map((l) => l.companyId).filter((x): x is string => !!x))];
    if (cIds.length) {
      const found = await tx.select({ id: companies.id }).from(companies).where(and(inArray(companies.id, cIds), isNull(companies.deletedAt)));
      if (found.length !== cIds.length) throw Errors.badRequest('company_not_found');
    }
    const entry = await this.insertEntry({
      tenantId: me.tenantId, legalEntityId: input.legalEntityId, date: input.date, description: input.description, createdBy: me.id, source,
      lines: input.lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, companyId: l.companyId ?? null, memo: l.memo ?? null })),
    });
    const { number, total } = entry;
    await this.audit.record({ action: 'journal.posted', entityType: 'journal_entry', entityId: entry!.id, changes: { number, date: input.date, total, description: input.description } });
    return this.getEntry(entry!.id);
  }

  /**
   * Writes a balanced entry (callers validate accounts). Used by manual entries and automatic postings, which may run
   * without a signed-in member (payment callbacks).
   */
  async insertEntry(e: {
    tenantId: string; legalEntityId: string; date: string; description: string; createdBy: string | null; source?: { type: string; id: string };
    reversalOfId?: string; lines: { accountId: string; debit: number; credit: number; companyId?: string | null; memo?: string | null }[];
  }) {
    const tx = this.db.tx;
    const lines = e.lines.map((l) => ({ ...l, debit: round(l.debit), credit: round(l.credit) })).filter((l) => l.debit > 0 || l.credit > 0);
    const total = round(lines.reduce((s, l) => s + l.debit, 0));
    if (!lines.length || total !== round(lines.reduce((s, l) => s + l.credit, 0))) throw Errors.badRequest('entry_unbalanced');
    const r = await tx.execute<{ last: number }>(sql`
      INSERT INTO app.document_counters (tenant_id, kind, last) VALUES (${e.tenantId}, ${`journal:${e.legalEntityId}`}, 1)
      ON CONFLICT (tenant_id, kind) DO UPDATE SET last = app.document_counters.last + 1 RETURNING last`);
    const number = Number(r.rows[0]!.last);
    const [entry] = await tx.insert(journalEntries).values({
      tenantId: e.tenantId, legalEntityId: e.legalEntityId, number, entryDate: e.date, description: e.description.slice(0, 500), total,
      sourceType: e.source?.type ?? 'manual', sourceId: e.source?.id ?? null, reversalOfId: e.reversalOfId ?? null, createdBy: e.createdBy,
    }).returning();
    await tx.insert(journalLines).values(lines.map((l) => ({
      tenantId: e.tenantId, entryId: entry!.id, legalEntityId: e.legalEntityId, accountId: l.accountId, debit: l.debit, credit: l.credit,
      companyId: l.companyId ?? null, memo: l.memo ?? null,
    })));
    return entry!;
  }

  /** The legal entity of each order: the one on its (non-void) invoice, otherwise the organization's default. */
  async entityOfOrders(orderIds: string[]) {
    const tx = this.db.tx;
    const [def] = await tx.select({ id: legalEntities.id }).from(legalEntities).where(and(eq(legalEntities.isDefault, true), isNull(legalEntities.deletedAt)));
    const inv = orderIds.length ? await tx.select({ orderId: invoices.orderId, le: invoices.legalEntityId }).from(invoices)
      .where(and(inArray(invoices.orderId, orderIds), ne(invoices.status, 'void'))) : [];
    return { def: def?.id ?? null, of: (orderId: string) => inv.find((i) => i.orderId === orderId && i.le)?.le ?? def?.id ?? null };
  }

  /** Reversal ("сторно"): a new entry with the sides swapped, dated today (or the given date) in an open month. */
  async reverse(id: string, date?: string) {
    const tx = this.db.tx;
    const e = await this.findEntry(id);
    if (e.status === 'reversed') throw Errors.conflict('entry_reversed');
    if (e.reversalOfId) throw Errors.conflict('entry_is_reversal');
    const on = date ?? today();
    if (on < e.entryDate) throw Errors.badRequest('reversal_date_invalid');
    const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, id));
    await this.assertOpen(e.legalEntityId, on);
    const r = await this.insertReversal(e, lines, on, this.memberId());
    await this.audit.record({ action: 'journal.reversed', entityType: 'journal_entry', entityId: id, changes: { number: e.number, reversal: r.number } });
    return this.getEntry(r.id);
  }

  /** The reversal entry of e (sides swapped) and e marked as reversed. */
  async insertReversal(e: typeof journalEntries.$inferSelect, lines: (typeof journalLines.$inferSelect)[], date: string, createdBy: string | null) {
    const r = await this.insertEntry({
      tenantId: e.tenantId, legalEntityId: e.legalEntityId, date, description: `Сторно № ${e.number}: ${e.description}`, createdBy, reversalOfId: e.id,
      source: e.sourceId ? { type: e.sourceType, id: e.sourceId } : undefined,
      lines: lines.map((l) => ({ accountId: l.accountId, debit: l.credit, credit: l.debit, companyId: l.companyId, memo: l.memo })),
    });
    await this.db.tx.update(journalEntries).set({ status: 'reversed' }).where(eq(journalEntries.id, e.id));
    return r;
  }

  private memberId() {
    try { return currentMember().id; } catch { return null; }
  }

  async journal(q: O<typeof journalQuerySchema>) {
    const tx = this.db.tx;
    await this.entity(q.legalEntityId);
    const where = and(
      eq(journalEntries.legalEntityId, q.legalEntityId), q.from ? gte(journalEntries.entryDate, q.from) : undefined, q.to ? lte(journalEntries.entryDate, q.to) : undefined,
      q.accountId ? sql`exists (select 1 from app.journal_lines jl where jl.tenant_id = ${journalEntries.tenantId} and jl.entry_id = ${journalEntries.id} and jl.account_id = ${q.accountId})` : undefined,
    );
    const [rows, [total]] = await Promise.all([
      tx.select().from(journalEntries).where(where).orderBy(desc(journalEntries.entryDate), desc(journalEntries.number)).limit(q.limit).offset((q.page - 1) * q.limit),
      tx.select({ n: count() }).from(journalEntries).where(where),
    ]);
    return { items: await this.decorate(rows), total: total?.n ?? 0, page: q.page, limit: q.limit };
  }

  async getEntry(id: string) {
    return (await this.decorate([await this.findEntry(id)]))[0]!;
  }

  private async findEntry(id: string) {
    const [e] = await this.db.tx.select().from(journalEntries).where(eq(journalEntries.id, id));
    if (!e) throw Errors.notFound('journal_entry_not_found');
    return e;
  }

  private async decorate(rows: (typeof journalEntries.$inferSelect)[]) {
    if (!rows.length) return [];
    const tx = this.db.tx;
    const lines = await tx.select({ l: journalLines, code: accounts.code, name: accounts.name, company: companies.name }).from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId)).leftJoin(companies, eq(companies.id, journalLines.companyId))
      .where(inArray(journalLines.entryId, rows.map((r) => r.id)));
    const names = await memberNames(this.db, rows.map((r) => r.createdBy));
    const reversals = await tx.select({ id: journalEntries.id, of: journalEntries.reversalOfId, number: journalEntries.number }).from(journalEntries)
      .where(inArray(journalEntries.reversalOfId, rows.map((r) => r.id)));
    return rows.map((e) => ({
      id: e.id, legalEntityId: e.legalEntityId, number: e.number, date: e.entryDate, description: e.description, sourceType: e.sourceType, sourceId: e.sourceId,
      status: e.status, total: e.total, reversalOfId: e.reversalOfId, reversedBy: reversals.find((r) => r.of === e.id) ?? null,
      createdBy: e.createdBy ? names.get(e.createdBy) ?? null : null, createdAt: e.createdAt,
      lines: lines.filter((x) => x.l.entryId === e.id).sort((a, b) => b.l.debit - a.l.debit || a.code.localeCompare(b.code)).map((x) => ({
        id: x.l.id, account: { id: x.l.accountId, code: x.code, name: x.name }, debit: x.l.debit, credit: x.l.credit,
        company: x.l.companyId ? { id: x.l.companyId, name: x.company } : null, memo: x.l.memo,
      })),
    }));
  }

  // ---------------------------------------------------------------- reports
  /** Оборотно-сальдова відомість: opening balance, turnovers and closing balance per account, rolled up to groups. */
  async trialBalance(q: O<typeof trialBalanceQuerySchema>) {
    if (q.from > q.to) throw Errors.badRequest('period_invalid');
    const chart = await this.accounts(q.legalEntityId);
    const r = await this.db.tx.execute<{ account_id: string; ob: string; dt: string; ct: string }>(sql`
      select jl.account_id,
             sum(case when je.entry_date < ${q.from} then jl.debit - jl.credit else 0 end) as ob,
             sum(case when je.entry_date >= ${q.from} then jl.debit else 0 end) as dt,
             sum(case when je.entry_date >= ${q.from} then jl.credit else 0 end) as ct
        from app.journal_lines jl
        join app.journal_entries je on je.tenant_id = jl.tenant_id and je.id = jl.entry_id
       where jl.legal_entity_id = ${q.legalEntityId} and je.entry_date <= ${q.to}
       group by jl.account_id`);
    const own = new Map(r.rows.map((x) => [x.account_id, { ob: Number(x.ob), dt: Number(x.dt), ct: Number(x.ct) }]));
    const sum = new Map<string, { ob: number; dt: number; ct: number }>();
    const add = (id: string | null, v: { ob: number; dt: number; ct: number }) => {
      for (let cur = id; cur; cur = chart.find((a) => a.id === cur)?.parentId ?? null) {
        const s = sum.get(cur) ?? { ob: 0, dt: 0, ct: 0 };
        sum.set(cur, { ob: s.ob + v.ob, dt: s.dt + v.dt, ct: s.ct + v.ct });
      }
    };
    for (const [id, v] of own) add(id, v);
    const side = (v: number) => ({ debit: v > 0 ? round(v) : 0, credit: v < 0 ? round(-v) : 0 });
    const rows = chart.filter((a) => sum.has(a.id)).map((a) => {
      const v = sum.get(a.id)!;
      return {
        accountId: a.id, code: a.code, name: a.name, kind: a.kind, isGroup: !a.isPostable, level: a.code.includes('.') ? 2 : a.code.length === 3 ? 1 : 0,
        opening: side(v.ob), turnover: { debit: round(v.dt), credit: round(v.ct) }, closing: side(v.ob + v.dt - v.ct),
      };
    });
    const top = rows.filter((x) => !chart.find((a) => a.id === x.accountId)?.parentId);
    const tot = (f: (x: (typeof rows)[number]) => number) => round(top.reduce((s, x) => s + f(x), 0));
    return {
      from: q.from, to: q.to, rows,
      totals: {
        opening: { debit: tot((x) => x.opening.debit), credit: tot((x) => x.opening.credit) },
        turnover: { debit: tot((x) => x.turnover.debit), credit: tot((x) => x.turnover.credit) },
        closing: { debit: tot((x) => x.closing.debit), credit: tot((x) => x.closing.credit) },
      },
    };
  }

  /** Картка рахунку: every line of the account in the period with the running balance. */
  async accountCard(q: O<typeof accountCardQuerySchema>) {
    if (q.from > q.to) throw Errors.badRequest('period_invalid');
    const tx = this.db.tx;
    const chart = await this.accounts(q.legalEntityId);
    const acc = chart.find((a) => a.id === q.accountId);
    if (!acc) throw Errors.notFound('account_not_found');
    const ids = chart.filter((a) => a.id === acc.id || this.isUnder(chart, a.id, acc.id)).map((a) => a.id);
    const [ob] = await tx.select({ v: sql<string>`coalesce(sum(${journalLines.debit} - ${journalLines.credit}), 0)` }).from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(inArray(journalLines.accountId, ids), lt(journalEntries.entryDate, q.from)));
    const lines = await tx.select({ l: journalLines, e: journalEntries, code: accounts.code, company: companies.name }).from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .leftJoin(companies, eq(companies.id, journalLines.companyId))
      .where(and(inArray(journalLines.accountId, ids), gte(journalEntries.entryDate, q.from), lte(journalEntries.entryDate, q.to)))
      .orderBy(asc(journalEntries.entryDate), asc(journalEntries.number)).limit(5000);
    const others = lines.length ? await tx.select({ entryId: journalLines.entryId, accountId: journalLines.accountId, code: accounts.code, debit: journalLines.debit }).from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId)).where(inArray(journalLines.entryId, [...new Set(lines.map((x) => x.e.id))])) : [];
    let bal = Number(ob!.v);
    const opening = round(bal);
    const items = lines.map((x) => {
      bal += x.l.debit - x.l.credit;
      const debitSide = x.l.debit > 0;
      const contra = [...new Set(others.filter((o) => o.entryId === x.e.id && !ids.includes(o.accountId) && (debitSide ? o.debit === 0 : o.debit > 0)).map((o) => o.code))];
      return {
        entryId: x.e.id, number: x.e.number, date: x.e.entryDate, description: x.e.description, account: x.code, contra, debit: x.l.debit, credit: x.l.credit,
        company: x.l.companyId ? { id: x.l.companyId, name: x.company } : null, balance: round(bal),
      };
    });
    return {
      account: { id: acc.id, code: acc.code, name: acc.name, kind: acc.kind }, from: q.from, to: q.to, opening, items,
      turnover: { debit: round(items.reduce((s, i) => s + i.debit, 0)), credit: round(items.reduce((s, i) => s + i.credit, 0)) }, closing: round(bal),
    };
  }

  private isUnder(chart: { id: string; parentId: string | null }[], id: string, ancestor: string): boolean {
    for (let cur = chart.find((a) => a.id === id)?.parentId ?? null; cur; cur = chart.find((a) => a.id === cur)?.parentId ?? null) if (cur === ancestor) return true;
    return false;
  }

  // ---------------------------------------------------------------- periods
  /** Months from the first entry (or this month) to this month, with their status. */
  async periods(legalEntityId: string) {
    const tx = this.db.tx;
    await this.entity(legalEntityId);
    const [first] = await tx.select({ d: sql<string | null>`min(${journalEntries.entryDate})::text` }).from(journalEntries).where(eq(journalEntries.legalEntityId, legalEntityId));
    const stored = await tx.select().from(fiscalPeriods).where(eq(fiscalPeriods.legalEntityId, legalEntityId));
    const now = monthOf(today());
    const start = [first?.d ? monthOf(first.d) : now, ...stored.map((s) => s.periodMonth)].sort()[0]!;
    const names = await memberNames(this.db, stored.map((s) => s.closedBy));
    const out = [];
    for (let m = start; m <= now; m = nextMonth(m)) {
      const s = stored.find((x) => x.periodMonth === m);
      out.push({ month: m.slice(0, 7), status: s?.status ?? 'open', closedAt: s?.closedAt ?? null, closedBy: s?.closedBy ? names.get(s.closedBy) ?? null : null });
    }
    return out.reverse();
  }

  async setPeriod(input: O<typeof periodSchema>) {
    const me = currentMember();
    await this.entity(input.legalEntityId);
    const month = `${input.month}-01`;
    const values = { status: input.status, closedBy: input.status === 'closed' ? me.id : null, closedAt: input.status === 'closed' ? new Date() : null };
    await this.db.tx.insert(fiscalPeriods).values({ tenantId: me.tenantId, legalEntityId: input.legalEntityId, periodMonth: month, ...values })
      .onConflictDoUpdate({ target: [fiscalPeriods.tenantId, fiscalPeriods.legalEntityId, fiscalPeriods.periodMonth], set: values });
    await this.audit.record({ action: input.status === 'closed' ? 'period.closed' : 'period.reopened', entityType: 'legal_entity', entityId: input.legalEntityId, changes: { month: input.month } });
    return this.periods(input.legalEntityId);
  }

  async assertOpen(legalEntityId: string, date: string) {
    const [p] = await this.db.tx.select().from(fiscalPeriods)
      .where(and(eq(fiscalPeriods.legalEntityId, legalEntityId), eq(fiscalPeriods.periodMonth, monthOf(date)), eq(fiscalPeriods.status, 'closed')));
    if (p) throw Errors.conflict('period_closed');
  }
}

function nextMonth(m: string) {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`;
}
