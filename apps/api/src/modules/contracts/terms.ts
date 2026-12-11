import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { Errors } from '../../common/errors';
import { DatabaseService } from '../../db/database.service';
import { companies, contracts } from '../../db/schema';

/** Today in the organization's time zone. */
export const ORG_TODAY = sql`(now() AT TIME ZONE (SELECT timezone FROM platform.tenants WHERE id = app.current_tenant_id()))::date`;
/** The contract is signed off (active) and today is within its dates. */
export const IN_FORCE = sql`(${contracts.status} = 'active' AND ${contracts.validFrom} <= ${ORG_TODAY} AND (${contracts.validTo} IS NULL OR ${contracts.validTo} >= ${ORG_TODAY}))`;

export async function orgToday(db: DatabaseService): Promise<string> {
  const r = await db.tx.execute<{ d: string }>(sql`SELECT ${ORG_TODAY}::text AS d`);
  return r.rows[0]!.d;
}

export type Contract = typeof contracts.$inferSelect;

/** The company's contract in force; with several, the one that started last. */
export async function contractInForce(db: DatabaseService, companyId: string | null | undefined): Promise<Contract | null> {
  if (!companyId) return null;
  const [c] = await db.tx.select().from(contracts).where(and(eq(contracts.companyId, companyId), IN_FORCE)).orderBy(desc(contracts.validFrom), desc(contracts.createdAt)).limit(1);
  return c ?? null;
}

/**
 * The contract for a new document: `undefined` = the one in force, `null` = none, an id = that one
 * (it must belong to the company and be in force).
 */
export async function resolveContract(db: DatabaseService, companyId: string | null | undefined, contractId: string | null | undefined): Promise<Contract | null> {
  if (contractId === null) return null;
  if (contractId === undefined) return contractInForce(db, companyId);
  const [c] = await db.tx.select({ c: contracts, inForce: IN_FORCE }).from(contracts).where(eq(contracts.id, contractId));
  if (!c) throw Errors.badRequest('contract_not_found');
  if (c.c.companyId !== companyId) throw Errors.badRequest('contract_company_mismatch');
  if (!c.inForce) throw Errors.badRequest('contract_not_in_force');
  return c.c;
}

/** Commercial terms: the contract's where it sets them, else the company's. */
export async function termsOf(db: DatabaseService, companyId: string | null | undefined, contract: Contract | null) {
  const [c] = companyId
    ? await db.tx.select({
      paymentTermsDays: companies.paymentTermsDays, creditLimit: companies.creditLimit, priceListId: companies.priceListId, discount: companies.defaultDiscountPct,
      isBlocked: companies.isBlocked, blockReason: companies.blockReason, blockOnOverdue: companies.blockOnOverdue,
    }).from(companies).where(and(eq(companies.id, companyId), isNull(companies.deletedAt)))
    : [];
  return {
    exists: !!c,
    paymentTermsDays: contract?.paymentTermsDays ?? c?.paymentTermsDays ?? 0,
    creditLimit: contract?.creditLimit ?? c?.creditLimit ?? null,
    priceListId: contract?.priceListId ?? c?.priceListId ?? null,
    discountPct: c?.discount ?? 0,
    isBlocked: c?.isBlocked ?? false,
    blockReason: c?.blockReason ?? null,
    blockOnOverdue: c?.blockOnOverdue ?? false,
  };
}
