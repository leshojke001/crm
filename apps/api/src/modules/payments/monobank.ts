import { createVerify } from 'node:crypto';

/**
 * Monobank acquiring (https://monobank.ua/api-docs/acquiring): invoices are created with the merchant token
 * (X-Token); status webhooks are signed: X-Sign = base64 ECDSA(SHA-256) over the raw body, checked with the key
 * from /api/merchant/pubkey (base64 PEM).
 */
export const CCY: Record<string, number> = { UAH: 980, USD: 840, EUR: 978 };

export class MonobankError extends Error {
  constructor(readonly code: 'provider_token_invalid' | 'provider_unreachable' | 'provider_rejected', detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

export class MonobankClient {
  constructor(private readonly baseUrl: string, private readonly token: string) {}

  async createInvoice(p: { amount: number; currency: string; reference: string; destination: string; redirectUrl: string; webHookUrl: string; validitySec: number }) {
    return this.call<{ invoiceId: string; pageUrl: string }>('POST', '/api/merchant/invoice/create', {
      amount: Math.round(p.amount * 100), ccy: CCY[p.currency], merchantPaymInfo: { reference: p.reference, destination: p.destination },
      redirectUrl: p.redirectUrl, webHookUrl: p.webHookUrl, validity: p.validitySec,
    });
  }

  async pubKey(): Promise<string> {
    return (await this.call<{ key: string }>('GET', '/api/merchant/pubkey')).key;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl.replace(/\/+$/, '') + path, {
        method, headers: { 'X-Token': this.token, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new MonobankError('provider_unreachable', (e as Error).message);
    }
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new MonobankError('provider_token_invalid');
    if (!res.ok) throw new MonobankError('provider_rejected', `${res.status} ${text.slice(0, 200)}`);
    return JSON.parse(text) as T;
  }
}

export function monobankVerify(pubKeyBase64: string, rawBody: Buffer, xSign: string): boolean {
  try {
    const pem = Buffer.from(pubKeyBase64, 'base64').toString('utf8');
    return createVerify('SHA256').update(rawBody).verify(pem, Buffer.from(xSign, 'base64'));
  } catch {
    return false;
  }
}

export function monobankStatus(s: unknown): 'created' | 'processing' | 'success' | 'failure' | 'reversed' | 'expired' {
  return s === 'success' ? 'success' : s === 'failure' ? 'failure' : s === 'reversed' ? 'reversed' : s === 'expired' ? 'expired'
    : s === 'processing' || s === 'hold' ? 'processing' : 'created';
}
