import { z } from 'zod';

// ---------------------------------------------------------------------------
// Online payment of invoices through the organization's own merchant account.
// ---------------------------------------------------------------------------
export const PAYMENT_PROVIDERS = ['liqpay', 'monobank'] as const;
export type PaymentProviderKind = (typeof PAYMENT_PROVIDERS)[number];
/** Currencies each provider accepts. */
export const PROVIDER_CURRENCIES: Record<PaymentProviderKind, readonly string[]> = { liqpay: ['UAH', 'USD', 'EUR'], monobank: ['UAH', 'USD', 'EUR'] };
export const ONLINE_PAYMENT_STATUSES = ['created', 'processing', 'success', 'failure', 'reversed', 'expired'] as const;

/** Save connection settings. A blank secret keeps the stored one (it is never sent back). */
export const paymentProviderSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('liqpay'),
    publicKey: z.string().trim().min(1).max(200),
    privateKey: z.string().trim().max(200).optional(),
    isTest: z.boolean().default(false),
    isActive: z.boolean().default(true),
  }),
  z.object({
    kind: z.literal('monobank'),
    token: z.string().trim().max(200).optional(),
    isActive: z.boolean().default(true),
  }),
]);

export const createOnlinePaymentSchema = z.object({
  provider: z.enum(PAYMENT_PROVIDERS),
});
