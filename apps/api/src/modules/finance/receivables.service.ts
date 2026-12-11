import { Injectable } from '@nestjs/common';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { receivablesQuerySchema, statementQuerySchema } from '@crm/shared';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import { companies, contracts, legalEntities, tenants } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { likePattern } from '../crm/access';
import { contractInForce, ORG_TODAY, termsOf } from '../contracts/terms';

const n = (v: unknown) => Number(v ?? 0);
const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * What customers owe, in the organization's base currency (documents in other currencies are left out).
 * Debt = invoices (not void) − payments received + refunds paid − returns made after the order was invoiced
 * (goods returned before invoicing are simply not billed).
 */
const ledger = (currency: string, upTo?: SQL) => sql`
  SELECT company_id, sum(debit) AS debit, sum(credit) AS credit FROM (
    SELECT company_id, total AS debit, 0 AS credit FROM app.invoices
      WHERE status <> 'void' AND currency = ${currency} AND company_id IS NOT NULL ${upTo ? sql`AND issue_date <= ${upTo}` : sql``}
    UNION ALL
    SELECT company_id, CASE WHEN direction = 'out' THEN amount ELSE 0 END, CASE WHEN direction = 'in' THEN amount ELSE 0 END FROM app.payments
      WHERE currency = ${currency} AND company_id IS NOT NULL ${upTo ? sql`AND paid_on <= ${upTo}` : sql``}
    UNION ALL
    SELECT o.company_id, 0, r.refund_amount FROM app.returns r JOIN app.orders o ON o.id = r.order_id
      WHERE r.currency = ${currency} AND o.company_id IS NOT NULL ${upTo ? sql`AND (r.created_at AT TIME ZONE ${TZ})::date <= ${upTo}` : sql``}
        AND EXISTS (SELECT 1 FROM app.invoices i WHERE i.order_id = r.order_id AND i.status <> 'void' AND i.created_at < r.created_at)
  ) x GROUP BY company_id`;
const TZ = sql`(SELECT timezone FROM platform.tenants WHERE id = app.current_tenant_id())`;
/** Unpaid remainders of open invoices by how late they are. */
const aging = (currency: string) => sql`
  SELECT company_id,
    sum(total - amount_paid) FILTER (WHERE due_date IS NULL OR due_date >= ${ORG_TODAY}) AS not_due,
    sum(total - amount_paid) FILTER (WHERE due_date < ${ORG_TODAY} AND due_date >= ${ORG_TODAY} - 30) AS d30,
    sum(total - amount_paid) FILTER (WHERE due_date < ${ORG_TODAY} - 30 AND due_date >= ${ORG_TODAY} - 60) AS d60,
    sum(total - amount_paid) FILTER (WHERE due_date < ${ORG_TODAY} - 60 AND due_date >= ${ORG_TODAY} - 90) AS d90,
    sum(total - amount_paid) FILTER (WHERE due_date < ${ORG_TODAY} - 90) AS d90p,
    min(due_date) FILTER (WHERE due_date < ${ORG_TODAY}) AS oldest_due
  FROM app.invoices WHERE status IN ('issued','partially_paid') AND currency = ${currency} AND company_id IS NOT NULL GROUP BY company_id`;

type Row = { company_id: string; name: string; debit: string; credit: string; not_due: string; d30: string; d60: string; d90: string; d90p: string; oldest_due: string | null; credit_limit: string | null; is_blocked: boolean; total?: string };

function shape(r: Row) {
  const balance = r2(n(r.debit) - n(r.credit));
  const overdueRaw = n(r.d30) + n(r.d60) + n(r.d90) + n(r.d90p);
  // returns after invoicing reduce the debt but not the invoice remainders: never show more overdue than owed
  const overdue = r2(Math.max(0, Math.min(overdueRaw, balance)));
  const limit = r.credit_limit === null ? null : n(r.credit_limit);
  return {
    company: { id: r.company_id, name: r.name }, balance, overdue,
    aging: { notDue: r2(n(r.not_due)), d1_30: r2(n(r.d30)), d31_60: r2(n(r.d60)), d61_90: r2(n(r.d90)), d90plus: r2(n(r.d90p)) },
    oldestDueDate: r.oldest_due, creditLimit: limit, isBlocked: r.is_blocked,
  };
}

@Injectable()
export class ReceivablesService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  /** Customers with a debt or a prepayment, largest debt first. */
  async list(q: z.output<typeof receivablesQuerySchema>) {
    const currency = await this.baseCurrency();
    const where: SQL[] = [sql`(round(l.debit - l.credit, 2) <> 0)`];
    if (q.q) where.push(sql`lower(c.name) LIKE ${likePattern(q.q)}`);
    if (q.overdue) where.push(sql`coalesce(a.d30, 0) + coalesce(a.d60, 0) + coalesce(a.d90, 0) + coalesce(a.d90p, 0) > 0 AND l.debit - l.credit > 0`);
    const res = await this.db.tx.execute<Row>(sql`
      WITH l AS (${ledger(currency)}), a AS (${aging(currency)})
      SELECT l.company_id, c.name, l.debit, l.credit, a.not_due, a.d30, a.d60, a.d90, a.d90p, a.oldest_due::text AS oldest_due, c.is_blocked,
        coalesce((SELECT k.credit_limit FROM app.contracts k WHERE k.company_id = c.id AND k.status = 'active' AND k.valid_from <= ${ORG_TODAY}
                   AND (k.valid_to IS NULL OR k.valid_to >= ${ORG_TODAY}) ORDER BY k.valid_from DESC LIMIT 1), c.credit_limit) AS credit_limit,
        count(*) OVER () AS total
      FROM l JOIN app.companies c ON c.id = l.company_id LEFT JOIN a ON a.company_id = l.company_id
      WHERE ${sql.join(where, sql` AND `)}
      ORDER BY l.debit - l.credit DESC, c.name LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`);
    const [tot] = (await this.db.tx.execute<{ debt: string; prepaid: string; overdue: string }>(sql`
      WITH l AS (${ledger(currency)}), a AS (${aging(currency)})
      SELECT coalesce(sum(greatest(l.debit - l.credit, 0)), 0) AS debt, coalesce(sum(greatest(l.credit - l.debit, 0)), 0) AS prepaid,
             coalesce(sum(least(greatest(l.debit - l.credit, 0), coalesce(a.d30, 0) + coalesce(a.d60, 0) + coalesce(a.d90, 0) + coalesce(a.d90p, 0))), 0) AS overdue
      FROM l LEFT JOIN a ON a.company_id = l.company_id`)).rows;
    return {
      currency, items: res.rows.map(shape), total: n(res.rows[0]?.total), page: q.page, limit: q.limit,
      totals: { debt: r2(n(tot!.debt)), prepaid: r2(n(tot!.prepaid)), overdue: r2(n(tot!.overdue)) },
    };
  }

  /** Settlement state of one company: debt, overdue, aging, credit limit and what is left of it. */
  async companyBalance(companyId: string) {
    const currency = await this.baseCurrency();
    const contract = await contractInForce(this.db, companyId);
    const terms = await termsOf(this.db, companyId, contract);
    if (!terms.exists) throw Errors.notFound('company_not_found');
    const s = await this.state(companyId, currency);
    const openOrders = await this.uninvoicedOrders(companyId, currency, null);
    return {
      currency, ...s, openOrders,
      creditLimit: terms.creditLimit, available: terms.creditLimit === null ? null : r2(terms.creditLimit - s.balance - openOrders),
      paymentTermsDays: terms.paymentTermsDays, isBlocked: terms.isBlocked, blockReason: terms.blockReason, blockOnOverdue: terms.blockOnOverdue,
      contract: contract ? { id: contract.id, number: contract.number, validTo: contract.validTo } : null,
    };
  }

  /**
   * Checked when an order is confirmed: stop flag, overdue invoices (if the company is set to block on them),
   * and the credit limit against debt + orders not yet invoiced + this order. `override` with finance.credit.manage
   * lets it through and is written to the audit log.
   */
  async creditCheck(o: { id: string; number: number; companyId: string | null; contractId: string | null; currency: string; total: number; returnedTotal: number }, override: boolean) {
    if (!o.companyId) return;
    const currency = await this.baseCurrency();
    const [contract] = o.contractId ? await this.db.tx.select().from(contracts).where(eq(contracts.id, o.contractId)) : [];
    const terms = await termsOf(this.db, o.companyId, contract ?? null);
    let problem: { code: string; details: Record<string, unknown> } | null = null;
    if (terms.isBlocked) problem = { code: 'company_blocked', details: { reason: terms.blockReason } };
    else {
      const s = await this.state(o.companyId, currency);
      if (terms.blockOnOverdue && s.overdue > 0) problem = { code: 'company_overdue', details: { overdue: s.overdue } };
      else if (terms.creditLimit !== null && o.currency === currency) {
        const exposure = r2(s.balance + (await this.uninvoicedOrders(o.companyId, currency, o.id)) + o.total - o.returnedTotal);
        if (exposure > terms.creditLimit) problem = { code: 'credit_limit_exceeded', details: { limit: terms.creditLimit, exposure } };
      }
    }
    if (!problem) return;
    const canOverride = currentMember().permissions.has('finance.credit.manage');
    if (!override || !canOverride) throw new AppError(409, problem.code, { ...problem.details, canOverride });
    await this.audit.record({ action: 'order.credit_override', entityType: 'order', entityId: o.id, changes: { number: o.number, rule: problem.code, ...problem.details } });
  }

  /** Act of reconciliation (акт звірки) for a period: opening balance, documents, closing balance. */
  async statement(companyId: string, q: z.output<typeof statementQuerySchema>) {
    const tx = this.db.tx;
    const currency = await this.baseCurrency();
    const [c] = await tx.select().from(companies).where(eq(companies.id, companyId));
    if (!c) throw Errors.notFound('company_not_found');
    const [d] = (await tx.execute<{ today: string; year: string }>(sql`SELECT ${ORG_TODAY}::text AS today, date_trunc('year', ${ORG_TODAY})::date::text AS year`)).rows;
    const from = q.from ?? d!.year, to = q.to ?? d!.today;
    const before = sql`${from}::date - 1`;
    const [open] = (await tx.execute<{ debit: string; credit: string }>(sql`SELECT debit, credit FROM (${ledger(currency, before)}) l WHERE company_id = ${companyId}`)).rows;
    const lines = (await tx.execute<{ date: string; kind: 'invoice' | 'payment' | 'refund' | 'return'; id: string; number: number | null; ref: string | null; debit: string; credit: string }>(sql`
      SELECT * FROM (
        SELECT issue_date::text AS date, 'invoice' AS kind, id, number, NULL AS ref, total AS debit, 0 AS credit, created_at FROM app.invoices
          WHERE company_id = ${companyId} AND status <> 'void' AND currency = ${currency} AND issue_date BETWEEN ${from} AND ${to}
        UNION ALL
        SELECT p.paid_on::text, CASE WHEN p.direction = 'in' THEN 'payment' ELSE 'refund' END, p.id,
               coalesce(i.number, r.number), p.reference, CASE WHEN p.direction = 'out' THEN p.amount ELSE 0 END, CASE WHEN p.direction = 'in' THEN p.amount ELSE 0 END, p.created_at
          FROM app.payments p LEFT JOIN app.invoices i ON i.id = p.invoice_id LEFT JOIN app.returns r ON r.id = p.return_id
          WHERE p.company_id = ${companyId} AND p.currency = ${currency} AND p.paid_on BETWEEN ${from} AND ${to}
        UNION ALL
        SELECT (r.created_at AT TIME ZONE ${TZ})::date::text, 'return', r.id, r.number, o.number::text, 0, r.refund_amount, r.created_at
          FROM app.returns r JOIN app.orders o ON o.id = r.order_id
          WHERE o.company_id = ${companyId} AND r.currency = ${currency} AND (r.created_at AT TIME ZONE ${TZ})::date BETWEEN ${from} AND ${to}
            AND EXISTS (SELECT 1 FROM app.invoices i WHERE i.order_id = r.order_id AND i.status <> 'void' AND i.created_at < r.created_at)
      ) x ORDER BY date, created_at`)).rows;
    const opening = r2(n(open?.debit) - n(open?.credit));
    const debit = r2(lines.reduce((a, l) => a + n(l.debit), 0)), credit = r2(lines.reduce((a, l) => a + n(l.credit), 0));
    const [seller] = await tx.select().from(legalEntities).where(and(eq(legalEntities.isDefault, true), sql`${legalEntities.deletedAt} IS NULL`));
    return {
      currency, from, to, opening, debit, credit, closing: r2(opening + debit - credit),
      lines: lines.map((l) => ({ date: l.date, kind: l.kind, id: l.id, number: l.number, ref: l.ref, debit: r2(n(l.debit)), credit: r2(n(l.credit)) })),
      company: { id: c.id, name: c.legalName || c.name, taxId: c.taxId, address: c.address },
      seller: seller ? { name: seller.name, taxId: seller.taxId, address: seller.legalAddress, directorName: seller.directorName } : null,
    };
  }

  private async state(companyId: string, currency: string) {
    const [r] = (await this.db.tx.execute<Row>(sql`
      WITH l AS (${ledger(currency)}), a AS (${aging(currency)})
      SELECT ${companyId}::uuid AS company_id, '' AS name, l.debit, l.credit, a.not_due, a.d30, a.d60, a.d90, a.d90p, a.oldest_due::text AS oldest_due, NULL AS credit_limit, false AS is_blocked
      FROM (SELECT 1) one LEFT JOIN l ON l.company_id = ${companyId} LEFT JOIN a ON a.company_id = ${companyId}`)).rows;
    const s = shape(r!);
    return { balance: s.balance, overdue: s.overdue, aging: s.aging, oldestDueDate: s.oldestDueDate };
  }

  /** Confirmed and shipped orders that have no invoice yet: they will become debt. */
  private async uninvoicedOrders(companyId: string, currency: string, exceptId: string | null) {
    const [r] = (await this.db.tx.execute<{ s: string }>(sql`
      SELECT coalesce(sum(o.total - o.returned_total), 0) AS s FROM app.orders o
      WHERE o.company_id = ${companyId} AND o.currency = ${currency} AND o.status IN ('confirmed','shipped','completed')
        ${exceptId ? sql`AND o.id <> ${exceptId}` : sql``}
        AND NOT EXISTS (SELECT 1 FROM app.invoices i WHERE i.order_id = o.id AND i.status <> 'void')`)).rows;
    return r2(n(r!.s));
  }

  private async baseCurrency() {
    const [t] = await this.db.tx.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, currentMember().tenantId));
    return t!.c;
  }
}
