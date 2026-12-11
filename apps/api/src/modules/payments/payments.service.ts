import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { PROVIDER_CURRENCIES, type PaymentProviderKind, type paymentProviderSchema } from '@crm/shared';
import { SecretBox } from '../../common/crypto';
import { AppError, Errors } from '../../common/errors';
import { currentMember, requestContext } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { DatabaseService } from '../../db/database.service';
import { invoices, members, onlinePaymentRefs, onlinePayments, paymentProviders, users } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { FinanceService } from '../finance/finance.service';
import { AccessService } from '../roles/access.service';
import { liqpayCheckoutUrl, liqpayDecode, liqpayStatus, liqpayVerify } from './liqpay';
import { MonobankClient, MonobankError, monobankStatus, monobankVerify } from './monobank';

type Provider = typeof paymentProviders.$inferSelect;
type Online = typeof onlinePayments.$inferSelect;
const r2 = (x: number) => Math.round(x * 100) / 100;
const LINK_VALID_DAYS = 7;

/**
 * Online payment of invoices with the organization's own LiqPay / Monobank account. A link is made for the amount
 * still due; the provider's signed callback turns a successful payment into an ordinary invoice payment
 * (method "online"), recorded on behalf of the member who connected the provider.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger('Payments');
  private readonly box: SecretBox;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly finance: FinanceService,
    private readonly access: AccessService,
  ) {
    this.box = new SecretBox(env);
  }

  private get apiBase() {
    return `${(this.env.PUBLIC_API_URL ?? this.env.APP_URL).replace(/\/+$/, '')}/api/v1`;
  }

  // ---------------------------------------------------------------- providers
  async providers() {
    const rows = await this.db.tx.select({ p: paymentProviders, memberName: users.fullName }).from(paymentProviders)
      .innerJoin(members, eq(members.id, paymentProviders.memberId)).innerJoin(users, eq(users.id, members.userId));
    return rows.map(({ p, memberName }) => ({
      kind: p.kind, isActive: p.isActive, isTest: p.isTest, publicKey: p.publicKey, member: { id: p.memberId, name: memberName }, updatedAt: p.updatedAt,
      callbackUrl: p.kind === 'liqpay' ? `${this.apiBase}/payments/liqpay/callback` : `${this.apiBase}/payments/monobank/callback/…`,
    }));
  }

  async saveProvider(input: z.output<typeof paymentProviderSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const [existing] = await tx.select().from(paymentProviders).where(eq(paymentProviders.kind, input.kind));
    const secret = input.kind === 'liqpay' ? input.privateKey : input.token;
    if (!existing && !secret) throw Errors.badRequest('provider_secret_required');
    let settings = existing?.settings ?? {};
    if (input.kind === 'monobank' && secret) {
      // checks the token and keeps the key that signs webhooks
      settings = { monobankPubKey: await this.monobankKey(secret) };
    }
    const values = {
      isActive: input.isActive, isTest: input.kind === 'liqpay' ? input.isTest : false, publicKey: input.kind === 'liqpay' ? input.publicKey : null, settings,
      ...(secret && { secretEnc: this.box.seal(secret) }),
    };
    if (existing) await tx.update(paymentProviders).set(values).where(eq(paymentProviders.id, existing.id));
    else await tx.insert(paymentProviders).values({ ...values, secretEnc: this.box.seal(secret!), tenantId: me.tenantId, kind: input.kind, memberId: me.id, createdBy: me.id });
    await this.audit.record({ action: 'payment_provider.saved', entityType: 'payment_provider', changes: { kind: input.kind, isActive: input.isActive, ...(secret && { secret: 'changed' }) } });
    return (await this.providers()).find((p) => p.kind === input.kind)!;
  }

  async removeProvider(kind: PaymentProviderKind) {
    const [p] = await this.db.tx.delete(paymentProviders).where(eq(paymentProviders.kind, kind)).returning();
    if (!p) throw Errors.notFound('provider_not_found');
    await this.audit.record({ action: 'payment_provider.deleted', entityType: 'payment_provider', changes: { kind } });
  }

  // ---------------------------------------------------------------- payment links
  async list(invoiceId: string) {
    await this.finance.get(invoiceId); // visibility + 404
    const rows = await this.db.tx.select().from(onlinePayments).where(eq(onlinePayments.invoiceId, invoiceId)).orderBy(desc(onlinePayments.createdAt));
    return rows.map((o) => this.view(o));
  }

  /** A payment link for the amount still due on the invoice. */
  async createLink(invoiceId: string, kind: PaymentProviderKind) {
    const tx = this.db.tx;
    const me = currentMember();
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!inv) throw Errors.notFound('invoice_not_found');
    if (inv.status === 'void') throw Errors.conflict('invoice_void');
    const due = r2(inv.total - inv.amountPaid);
    if (due <= 0) throw Errors.conflict('invoice_paid');
    const [p] = await tx.select().from(paymentProviders).where(and(eq(paymentProviders.kind, kind), eq(paymentProviders.isActive, true)));
    if (!p) throw Errors.badRequest('provider_not_connected');
    if (!PROVIDER_CURRENCIES[kind].includes(inv.currency)) throw Errors.badRequest('provider_currency_unsupported', { currency: inv.currency });

    const [o] = await tx.insert(onlinePayments).values({ tenantId: me.tenantId, invoiceId, kind, amount: due, currency: inv.currency, createdBy: me.id }).returning();
    await tx.insert(onlinePaymentRefs).values({ id: o!.id, tenantId: me.tenantId });
    const description = `Рахунок № ${inv.number}`;
    const resultUrl = `${this.apiBase}/payments/return`;
    let set: Partial<Online>;
    if (kind === 'liqpay') {
      set = { pageUrl: liqpayCheckoutUrl(p.publicKey ?? '', this.box.open(p.secretEnc), {
        orderId: o!.id, amount: due, currency: inv.currency, description, resultUrl, serverUrl: `${this.apiBase}/payments/liqpay/callback`, sandbox: p.isTest,
      }) };
    } else {
      const res = await this.monobank(p).createInvoice({
        amount: due, currency: inv.currency, reference: o!.id, destination: description, redirectUrl: resultUrl,
        webHookUrl: `${this.apiBase}/payments/monobank/callback/${o!.id}`, validitySec: LINK_VALID_DAYS * 86_400,
      }).catch((e: unknown) => { throw this.providerError(e); });
      set = { pageUrl: res.pageUrl, externalId: res.invoiceId };
    }
    const [after] = await tx.update(onlinePayments).set(set).where(eq(onlinePayments.id, o!.id)).returning();
    await this.audit.record({ action: 'invoice.payment_link', entityType: 'invoice', entityId: invoiceId, changes: { number: inv.number, provider: kind, amount: due } });
    return this.view(after!);
  }

  // ---------------------------------------------------------------- callbacks (public, signed)
  async liqpayCallback(data: string | undefined, signature: string | undefined) {
    const decoded = data ? liqpayDecode(data) : null;
    const id = typeof decoded?.order_id === 'string' ? decoded.order_id : null;
    if (!data || !signature || !id) throw Errors.badRequest('callback_invalid');
    return this.withPayment(id, async (o, p) => {
      if (o.kind !== 'liqpay' || !liqpayVerify(this.box.open(p.secretEnc), data, signature)) throw Errors.forbidden('signature_invalid');
      const status = liqpayStatus(decoded!.status, p.isTest);
      const ref = decoded!.payment_id != null ? String(decoded!.payment_id) : null;
      await this.apply(o, status, decoded!, ref, Number(decoded!.amount), String(decoded!.currency ?? ''));
    });
  }

  async monobankCallback(id: string, raw: Buffer | undefined, xSign: string | undefined) {
    if (!raw || !xSign) throw Errors.badRequest('callback_invalid');
    return this.withPayment(id, async (o, p) => {
      if (o.kind !== 'monobank') throw Errors.forbidden('signature_invalid');
      let key = p.settings.monobankPubKey;
      if (!key || !monobankVerify(key, raw, xSign)) {
        // the bank may have rotated its key: fetch it once more
        key = await this.monobankKey(this.box.open(p.secretEnc)).catch(() => undefined);
        if (!key || !monobankVerify(key, raw, xSign)) throw Errors.forbidden('signature_invalid');
        await this.db.tx.update(paymentProviders).set({ settings: { ...p.settings, monobankPubKey: key } }).where(eq(paymentProviders.id, p.id));
      }
      const body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (body.invoiceId !== o.externalId) throw Errors.badRequest('callback_invalid');
      // webhooks may arrive out of order: ignore one older than what we have
      const last = o.lastEvent?.modifiedDate;
      if (typeof last === 'string' && typeof body.modifiedDate === 'string' && body.modifiedDate < last) return;
      await this.apply(o, monobankStatus(body.status), body, String(body.invoiceId), Number(body.finalAmount ?? body.amount) / 100, o.currency);
    });
  }

  /** Runs in the payment's organization, on behalf of the member who connected the provider. */
  private async withPayment(id: string, fn: (o: Online, p: Provider) => Promise<void>) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw Errors.badRequest('callback_invalid');
    const ref = await this.db.transaction({ tenantId: null }, async (tx) => (await tx.select().from(onlinePaymentRefs).where(eq(onlinePaymentRefs.id, id)))[0]);
    if (!ref) throw Errors.notFound('online_payment_not_found');
    await this.db.transaction({ tenantId: ref.tenantId }, async (tx) => {
      // concurrent callbacks of one payment run one after another
      await tx.select({ id: onlinePayments.id }).from(onlinePayments).where(eq(onlinePayments.id, id)).for('update');
      const [row] = await tx.select({ o: onlinePayments, p: paymentProviders, userId: members.userId }).from(onlinePayments)
        .innerJoin(paymentProviders, eq(paymentProviders.kind, onlinePayments.kind)).innerJoin(members, eq(members.id, paymentProviders.memberId))
        .where(eq(onlinePayments.id, id));
      if (!row) throw Errors.notFound('online_payment_not_found');
      await this.db.setContext(tx, { tenantId: ref.tenantId, userId: row.userId });
      const member = await this.access.loadMember(row.userId, ref.tenantId);
      if (!member) throw Errors.forbidden('provider_member_inactive');
      const ctx = requestContext.getStore();
      if (ctx) ctx.member = member;
      await fn(row.o, row.p);
    });
    return { ok: true };
  }

  private async apply(o: Online, status: Online['status'], event: Record<string, unknown>, externalId: string | null, amount: number, currency: string) {
    const tx = this.db.tx;
    const set: Partial<Online> = { status, lastEvent: event, ...(externalId && { externalId }) };
    if (status === 'success' && !o.paymentId) {
      try {
        if (currency && currency !== o.currency) throw Errors.badRequest('currency_mismatch');
        const [inv] = await tx.select({ total: invoices.total, paid: invoices.amountPaid }).from(invoices).where(eq(invoices.id, o.invoiceId));
        const due = r2((inv?.total ?? 0) - (inv?.paid ?? 0));
        const value = r2(Math.min(Number.isFinite(amount) && amount > 0 ? amount : o.amount, due));
        if (value <= 0) throw Errors.conflict('invoice_paid');
        // a savepoint: a refused payment must not undo the status we record
        const p = await tx.transaction(() => this.finance.createPayment({
          invoiceId: o.invoiceId, method: 'online', amount: value, reference: `${o.kind === 'liqpay' ? 'LiqPay' : 'Monobank'} ${externalId ?? o.id}`.slice(0, 100),
          comment: value < amount ? `Отримано ${amount} ${o.currency}, зараховано залишок до сплати` : undefined,
        }));
        set.paymentId = p.id;
        set.error = null;
      } catch (e) {
        set.error = e instanceof AppError ? e.code : 'payment_not_recorded';
        this.logger.warn(`online payment ${o.id}: ${(e as Error).message}`);
      }
    }
    if (status === 'reversed' && o.paymentId) {
      await this.finance.deletePayment(o.paymentId);
      set.paymentId = null;
    }
    await tx.update(onlinePayments).set(set).where(eq(onlinePayments.id, o.id));
  }

  // ---------------------------------------------------------------- helpers
  private monobank(p: Provider) {
    return new MonobankClient(this.env.MONOBANK_API_URL, this.box.open(p.secretEnc));
  }

  private async monobankKey(token: string) {
    return new MonobankClient(this.env.MONOBANK_API_URL, token).pubKey().catch((e: unknown) => { throw this.providerError(e); });
  }

  private providerError(e: unknown) {
    return e instanceof MonobankError ? new AppError(e.code === 'provider_token_invalid' ? 400 : 502, e.code, { detail: e.message }) : e;
  }

  private view(o: Online) {
    return {
      id: o.id, kind: o.kind, amount: o.amount, currency: o.currency, status: o.status, url: o.pageUrl, paymentId: o.paymentId, error: o.error,
      createdAt: o.createdAt, updatedAt: o.updatedAt,
    };
  }
}
