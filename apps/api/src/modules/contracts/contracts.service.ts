import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { contractListQuerySchema, createContractSchema, updateContractSchema } from '@crm/shared';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { scopeCondition } from '../../common/scope';
import { DatabaseService } from '../../db/database.service';
import { companies, contracts, invoices, orders, priceLists } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { assertActiveMember, likePattern, memberNames, requireClient } from '../crm/access';
import { diff } from '../crm/companies.service';
import { IN_FORCE, ORG_TODAY, orgToday, type Contract } from './terms';

const STATE = sql<'in_force' | 'not_started' | 'expired' | 'draft' | 'terminated'>`CASE
  WHEN ${contracts.status} <> 'active' THEN ${contracts.status}
  WHEN ${contracts.validFrom} > ${ORG_TODAY} THEN 'not_started'
  WHEN ${contracts.validTo} < ${ORG_TODAY} THEN 'expired' ELSE 'in_force' END`;

/** Contracts with customers. Visible to whoever sees the company; changed with crm.contract.manage. */
@Injectable()
export class ContractsService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  async list(q: z.output<typeof contractListQuerySchema>) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [isNull(companies.deletedAt), scopeCondition('crm.client.read', companies.ownerId)];
    if (q.companyId) where.push(eq(contracts.companyId, q.companyId));
    if (q.q) where.push(sql`lower(${contracts.number} || ' ' || coalesce(${contracts.title}, '') || ' ' || ${companies.name}) LIKE ${likePattern(q.q)}`);
    if (q.state === 'in_force') where.push(IN_FORCE);
    if (q.state === 'expiring') where.push(and(IN_FORCE, sql`${contracts.validTo} <= ${ORG_TODAY} + 30`));
    if (q.state === 'expired') where.push(sql`${contracts.status} = 'active' AND ${contracts.validTo} < ${ORG_TODAY}`);
    if (q.state === 'draft' || q.state === 'terminated') where.push(eq(contracts.status, q.state));
    const cond = and(...where);
    const [{ total }] = (await tx.select({ total: count() }).from(contracts).innerJoin(companies, eq(companies.id, contracts.companyId)).where(cond)) as [{ total: number }];
    const rows = await tx.select({ c: contracts, companyName: companies.name, state: STATE }).from(contracts).innerJoin(companies, eq(companies.id, contracts.companyId))
      .where(cond).orderBy(desc(contracts.validFrom), desc(contracts.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { items: await this.decorate(rows), total, page: q.page, limit: q.limit };
  }

  async get(id: string) {
    const tx = this.db.tx;
    const [row] = await tx.select({ c: contracts, companyName: companies.name, state: STATE }).from(contracts).innerJoin(companies, eq(companies.id, contracts.companyId)).where(eq(contracts.id, id));
    if (!row) throw Errors.notFound('contract_not_found');
    await requireClient(this.db, 'company', row.c.companyId).catch(() => { throw Errors.notFound('contract_not_found'); });
    const [{ n: orderCount }] = (await tx.select({ n: count() }).from(orders).where(eq(orders.contractId, id))) as [{ n: number }];
    const [{ n: invoiceCount }] = (await tx.select({ n: count() }).from(invoices).where(eq(invoices.contractId, id))) as [{ n: number }];
    return { ...(await this.decorate([row]))[0]!, orderCount, invoiceCount };
  }

  async create(input: z.output<typeof createContractSchema>) {
    const me = currentMember();
    await requireClient(this.db, 'company', input.companyId, 'update').catch((e) => { throw e.getStatus?.() === 404 ? Errors.badRequest('company_not_found') : e; });
    await this.assertRefs(input.priceListId, input.ownerId);
    await this.assertNumberFree(input.number);
    const [row] = await this.db.tx.insert(contracts).values({
      ...input, validFrom: input.validFrom ?? (await orgToday(this.db)), ownerId: input.ownerId === undefined ? me.id : input.ownerId,
      createdBy: me.id, tenantId: me.tenantId,
    }).returning();
    await this.audit.record({ action: 'contract.created', entityType: 'contract', entityId: row!.id, changes: { number: row!.number, company: input.companyId } });
    return this.get(row!.id);
  }

  async update(id: string, input: z.output<typeof updateContractSchema>) {
    const before = await this.find(id);
    await requireClient(this.db, 'company', before.companyId, 'update');
    await this.assertRefs(input.priceListId, input.ownerId);
    if (input.number !== undefined) await this.assertNumberFree(input.number, id);
    const validFrom = input.validFrom ?? before.validFrom;
    const validTo = input.validTo !== undefined ? input.validTo : before.validTo;
    if (validTo && validTo < validFrom) throw Errors.badRequest('contract_dates_invalid');
    const [after] = await this.db.tx.update(contracts).set(input).where(eq(contracts.id, id)).returning();
    const changes = diff(before, after!, ['number', 'title', 'status', 'signedOn', 'validFrom', 'validTo', 'paymentTermsDays', 'creditLimit', 'priceListId', 'ownerId']);
    if (Object.keys(changes).length) await this.audit.record({ action: 'contract.updated', entityType: 'contract', entityId: id, changes });
    return this.get(id);
  }

  /** Only a contract no order or invoice refers to; otherwise it is terminated. */
  async remove(id: string) {
    const c = await this.find(id);
    await requireClient(this.db, 'company', c.companyId, 'update');
    const r = await this.db.tx.execute<{ n: string }>(sql`SELECT (SELECT count(*) FROM app.orders WHERE contract_id = ${id}) + (SELECT count(*) FROM app.invoices WHERE contract_id = ${id}) AS n`);
    if (Number(r.rows[0]!.n) > 0) throw Errors.conflict('contract_in_use');
    await this.db.tx.delete(contracts).where(eq(contracts.id, id));
    await this.audit.record({ action: 'contract.deleted', entityType: 'contract', entityId: id, changes: { number: c.number } });
  }

  private async decorate(rows: { c: Contract; companyName: string; state: string }[]) {
    const names = await memberNames(this.db, rows.map((r) => r.c.ownerId));
    const plIds = [...new Set(rows.map((r) => r.c.priceListId).filter((x): x is string => !!x))];
    const pls = plIds.length ? await this.db.tx.select({ id: priceLists.id, name: priceLists.name }).from(priceLists).where(inArray(priceLists.id, plIds)) : [];
    return rows.map(({ c, companyName, state }) => ({
      ...c, state, company: { id: c.companyId, name: companyName }, priceList: pls.find((p) => p.id === c.priceListId) ?? null,
      ownerName: c.ownerId ? names.get(c.ownerId) ?? null : null,
    }));
  }

  private async find(id: string) {
    const [c] = await this.db.tx.select().from(contracts).where(eq(contracts.id, id));
    if (!c) throw Errors.notFound('contract_not_found');
    return c;
  }

  private async assertRefs(priceListId: string | null | undefined, ownerId: string | null | undefined) {
    if (priceListId) {
      const [p] = await this.db.tx.select({ id: priceLists.id }).from(priceLists).where(eq(priceLists.id, priceListId));
      if (!p) throw Errors.badRequest('price_list_not_found');
    }
    if (ownerId) await assertActiveMember(this.db, ownerId);
  }

  private async assertNumberFree(number: string, exceptId?: string) {
    const [c] = await this.db.tx.select({ id: contracts.id }).from(contracts).where(sql`lower(${contracts.number}) = lower(${number})`);
    if (c && c.id !== exceptId) throw Errors.conflict('contract_number_taken');
  }
}
