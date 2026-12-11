import { Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type { UsageMetric } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { balanceTransactions, tenantBalances } from '../../db/schema';
import { Errors, pgCode } from '../../common/errors';
import { PlatformAdminService } from './platform-admin.service';
import { SubscriptionInvoicesService } from './subscription-invoices.service';

const txColumns = {
  id: balanceTransactions.id, kind: balanceTransactions.kind, amount: balanceTransactions.amount, metric: balanceTransactions.metric,
  quantity: balanceTransactions.quantity, unitPrice: balanceTransactions.unitPrice, description: balanceTransactions.description,
  ref: balanceTransactions.ref, createdAt: balanceTransactions.createdAt,
};

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Prepaid balance of an organization for paid services (SMS). Every change is a ledger row; the balance itself is
 * maintained by a database trigger and cannot fall below the overdraft limit (0 unless the platform owner allows more).
 */
@Injectable()
export class BalanceService {
  constructor(private readonly db: DatabaseService, private readonly admins: PlatformAdminService, private readonly invoices: SubscriptionInvoicesService) {}

  async of(tenantId: string, limit = 50) {
    const settings = await this.invoices.settings();
    const [b] = await this.db.tx.select({ balance: tenantBalances.balance, overdraftLimit: tenantBalances.overdraftLimit })
      .from(tenantBalances).where(eq(tenantBalances.tenantId, tenantId));
    const transactions = await this.db.tx.select(txColumns).from(balanceTransactions).where(eq(balanceTransactions.tenantId, tenantId))
      .orderBy(desc(balanceTransactions.createdAt), desc(balanceTransactions.id)).limit(limit);
    return {
      balance: b?.balance ?? 0, overdraftLimit: b?.overdraftLimit ?? 0, currency: settings.balanceCurrency,
      minTopup: settings.minTopup, prices: settings.usagePrices, transactions,
    };
  }

  /**
   * Charges a paid service. The same idempotency key never charges twice. Throws balance_insufficient when the
   * balance (plus overdraft) does not cover it, service_not_priced when the platform owner has not set a price.
   */
  async charge(input: { tenantId: string; metric: UsageMetric; quantity: number; description: string; ref?: string; idempotencyKey?: string; userId?: string }) {
    const { usagePrices } = await this.invoices.settings();
    const price = usagePrices[input.metric];
    if (price == null) throw Errors.badRequest('service_not_priced');
    const amount = round4(price * input.quantity);
    if (amount <= 0) return { charged: 0 };
    try {
      await this.db.tx.transaction((sp) => sp.insert(balanceTransactions).values({
        tenantId: input.tenantId, kind: 'usage', amount: -amount, metric: input.metric, quantity: input.quantity, unitPrice: price,
        description: input.description, ref: input.ref ?? null, idempotencyKey: input.idempotencyKey ?? null, createdBy: input.userId ?? null,
      }));
    } catch (e) {
      if (pgCode(e) === '23514') throw Errors.conflict('balance_insufficient');
      if (pgCode(e) === '23505' && input.idempotencyKey) return { charged: 0 };
      throw e;
    }
    return { charged: amount };
  }

  /** Whether the balance covers a charge, without making it (to refuse before calling an external provider). */
  async assertCovers(tenantId: string, metric: UsageMetric, quantity: number) {
    const { usagePrices } = await this.invoices.settings();
    const price = usagePrices[metric];
    if (price == null) throw Errors.badRequest('service_not_priced');
    const [b] = await this.db.tx.select({ balance: tenantBalances.balance, overdraftLimit: tenantBalances.overdraftLimit })
      .from(tenantBalances).where(eq(tenantBalances.tenantId, tenantId));
    if ((b?.balance ?? 0) + (b?.overdraftLimit ?? 0) < round4(price * quantity)) throw Errors.conflict('balance_insufficient');
  }

  /** Platform admin: manual correction (+ credit, − debit) with a reason. */
  async adjust(tenantId: string, amount: number, description: string, userId: string) {
    try {
      await this.db.tx.transaction((sp) => sp.insert(balanceTransactions).values({ tenantId, kind: 'adjustment', amount, description, createdBy: userId }));
    } catch (e) {
      if (pgCode(e) === '23514') throw Errors.conflict('balance_insufficient');
      if (pgCode(e) === '23503') throw Errors.notFound('organization_not_found');
      throw e;
    }
    await this.admins.log('balance.adjusted', tenantId, { amount, description });
    return this.of(tenantId);
  }

  async setOverdraft(tenantId: string, overdraftLimit: number) {
    try {
      await this.db.tx.transaction(async (sp) => {
        const updated = await sp.update(tenantBalances).set({ overdraftLimit }).where(eq(tenantBalances.tenantId, tenantId)).returning({ t: tenantBalances.tenantId });
        if (!updated.length) await sp.insert(tenantBalances).values({ tenantId, overdraftLimit });
      });
    } catch (e) {
      if (pgCode(e) === '23514') throw Errors.conflict('balance_below_overdraft');
      if (pgCode(e) === '23503') throw Errors.notFound('organization_not_found');
      throw e;
    }
    await this.admins.log('balance.overdraft', tenantId, { overdraftLimit });
    return this.of(tenantId);
  }
}
