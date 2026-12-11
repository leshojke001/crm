import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * LiqPay API v3 (https://www.liqpay.ua/documentation): parameters travel as base64 JSON ("data") with
 * signature = base64(sha1(private_key + data + private_key)). The checkout page accepts them as a GET link.
 */
export const LIQPAY_CHECKOUT = 'https://www.liqpay.ua/api/3/checkout';

export const liqpaySignature = (privateKey: string, data: string) =>
  createHash('sha1').update(privateKey + data + privateKey).digest('base64');

export function liqpayCheckoutUrl(publicKey: string, privateKey: string, p: {
  orderId: string; amount: number; currency: string; description: string; resultUrl: string; serverUrl: string; sandbox: boolean; language?: string;
}) {
  const params = {
    version: 3, public_key: publicKey, action: 'pay', amount: p.amount, currency: p.currency, description: p.description,
    order_id: p.orderId, result_url: p.resultUrl, server_url: p.serverUrl, language: p.language ?? 'uk', ...(p.sandbox && { sandbox: 1 }),
  };
  const data = Buffer.from(JSON.stringify(params), 'utf8').toString('base64');
  return `${LIQPAY_CHECKOUT}?${new URLSearchParams({ data, signature: liqpaySignature(privateKey, data) })}`;
}

/** Decodes callback data without trusting it (to find the order); verify the signature before acting on it. */
export function liqpayDecode(data: string): Record<string, unknown> | null {
  try { return JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as Record<string, unknown>; } catch { return null; }
}

export function liqpayVerify(privateKey: string, data: string, signature: string) {
  const a = Buffer.from(liqpaySignature(privateKey, data));
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** LiqPay status → our status. "sandbox" is a successful test payment. */
export function liqpayStatus(s: unknown, sandboxAllowed: boolean): 'success' | 'failure' | 'reversed' | 'processing' {
  if (s === 'success' || (s === 'sandbox' && sandboxAllowed)) return 'success';
  if (s === 'failure' || s === 'error' || s === 'sandbox') return 'failure';
  if (s === 'reversed') return 'reversed';
  return 'processing';
}
