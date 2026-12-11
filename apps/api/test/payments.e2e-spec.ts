import { createSign, generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { liqpaySignature } from '../src/modules/payments/liqpay';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';

/** A stand-in for api.monobank.ua that behaves as its documentation describes. */
function fakeMonobank() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const invoices: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.headers['x-token'] !== 'mono-token') return res.writeHead(403).end('{"errCode":"FORBIDDEN"}');
      if (req.url === '/api/merchant/pubkey') {
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ key: Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }) as string).toString('base64') }));
      }
      if (req.url === '/api/merchant/invoice/create' && req.method === 'POST') {
        const b = JSON.parse(body);
        const invoiceId = `inv${invoices.length + 1}`;
        invoices.push({ ...b, invoiceId });
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ invoiceId, pageUrl: `https://pay.mbnk.biz/${invoiceId}` }));
      }
      res.writeHead(404).end();
    });
  });
  const sign = (raw: string) => createSign('SHA256').update(raw).sign(privateKey).toString('base64');
  return { server, invoices, sign };
}

describe('Online payment of invoices (LiqPay, Monobank)', () => {
  let app: INestApplication;
  let owner: Session;
  let other: Session;
  const mono = fakeMonobank();
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object) => api(app).put(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const invoice = async (amount: number) => (await post('/invoices', { items: [{ description: 'Послуга', qty: 1, unitPrice: amount, vatRate: 20 }] }).expect(201)).body;

  beforeAll(async () => {
    await new Promise<void>((r) => mono.server.listen(0, '127.0.0.1', r));
    process.env.MONOBANK_API_URL = `http://127.0.0.1:${(mono.server.address() as AddressInfo).port}`;
    process.env.PUBLIC_API_URL = 'https://crm.example.com';
    app = await bootApp();
    owner = await register(app, { org: 'Pay Co', name: 'Owner' });
    other = await register(app, { org: 'Other Co', name: 'Other' });
  });
  afterAll(async () => {
    await app.close();
    mono.server.close();
    delete process.env.MONOBANK_API_URL;
    delete process.env.PUBLIC_API_URL;
  });

  it('connects providers; secrets are never returned', async () => {
    await put('/payment-providers', { kind: 'liqpay', publicKey: 'sandbox_pub' }).expect(400);
    const lp = (await put('/payment-providers', { kind: 'liqpay', publicKey: 'sandbox_pub', privateKey: 'sandbox_prv', isTest: true }).expect(200)).body;
    expect(lp).toMatchObject({ kind: 'liqpay', isActive: true, isTest: true, publicKey: 'sandbox_pub', callbackUrl: 'https://crm.example.com/api/v1/payments/liqpay/callback' });
    expect(JSON.stringify(lp)).not.toContain('sandbox_prv');
    expect((await put('/payment-providers', { kind: 'monobank', token: 'wrong' }).expect(400)).body.error.code).toBe('provider_token_invalid');
    await put('/payment-providers', { kind: 'monobank', token: 'mono-token' }).expect(200);
    // keeping the stored secret when it is left blank
    await put('/payment-providers', { kind: 'liqpay', publicKey: 'sandbox_pub', isTest: true }).expect(200);
    expect((await get('/payment-providers')).body.map((p: { kind: string }) => p.kind).sort()).toEqual(['liqpay', 'monobank']);
    expect((await get('/payment-providers', other)).body).toEqual([]);
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    const employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    await get('/payment-providers', employee).expect(403);
    expect((await get('/payment-providers/available', employee)).body).toHaveLength(2);
  });

  it('LiqPay: a link for the amount due, a signed callback records the payment once', async () => {
    const inv = await invoice(1200);
    const link = (await post(`/invoices/${inv.id}/online-payments`, { provider: 'liqpay' }).expect(201)).body;
    expect(link).toMatchObject({ kind: 'liqpay', amount: 1200, currency: 'UAH', status: 'created' });
    const url = new URL(link.url);
    const params = JSON.parse(Buffer.from(url.searchParams.get('data')!, 'base64').toString());
    expect(params).toMatchObject({ public_key: 'sandbox_pub', amount: 1200, order_id: link.id, sandbox: 1, server_url: 'https://crm.example.com/api/v1/payments/liqpay/callback' });
    expect(url.searchParams.get('signature')).toBe(liqpaySignature('sandbox_prv', url.searchParams.get('data')!));

    const callback = (status: string, key = 'sandbox_prv') => {
      const data = Buffer.from(JSON.stringify({ order_id: link.id, status, amount: 1200, currency: 'UAH', payment_id: 777 })).toString('base64');
      return api(app).post(`${V}/payments/liqpay/callback`).type('form').send({ data, signature: liqpaySignature(key, data) });
    };
    await callback('sandbox', 'forged').expect(403);
    expect((await get(`/invoices/${inv.id}`)).body.amountPaid).toBe(0);
    await callback('sandbox').expect(200);
    await callback('sandbox').expect(200);   // a repeated callback does not pay twice
    const after = (await get(`/invoices/${inv.id}`)).body;
    expect(after).toMatchObject({ amountPaid: 1200, status: 'paid' });
    expect(after.payments).toMatchObject([{ method: 'online', amount: 1200, reference: 'LiqPay 777' }]);
    expect((await get(`/invoices/${inv.id}/online-payments`)).body).toMatchObject([{ status: 'success', paymentId: expect.any(String), error: null }]);
    await post(`/invoices/${inv.id}/online-payments`, { provider: 'liqpay' }).expect(409);    // nothing left to pay

    // a reversal removes the payment
    await callback('reversed').expect(200);
    expect((await get(`/invoices/${inv.id}`)).body.amountPaid).toBe(0);
  });

  it('Monobank: invoice created at the bank, webhook verified by its key', async () => {
    const inv = await invoice(99.99);
    const link = (await post(`/invoices/${inv.id}/online-payments`, { provider: 'monobank' }).expect(201)).body;
    expect(link).toMatchObject({ kind: 'monobank', url: 'https://pay.mbnk.biz/inv1', amount: 99.99 });
    expect(mono.invoices[0]).toMatchObject({ amount: 9999, ccy: 980, merchantPaymInfo: { reference: link.id }, webHookUrl: `https://crm.example.com/api/v1/payments/monobank/callback/${link.id}` });

    const hook = (b: object, sign?: string) => {
      const raw = JSON.stringify(b);
      return api(app).post(`${V}/payments/monobank/callback/${link.id}`).set('content-type', 'application/json').set('x-sign', sign ?? mono.sign(raw)).send(raw);
    };
    await hook({ invoiceId: 'inv1', status: 'success', amount: 9999, finalAmount: 9999, ccy: 980, modifiedDate: '2026-12-11T10:00:00Z' }, mono.sign('{}')).expect(403);
    await hook({ invoiceId: 'inv1', status: 'processing', amount: 9999, ccy: 980, modifiedDate: '2026-12-11T10:00:00Z' }).expect(200);
    await hook({ invoiceId: 'inv1', status: 'success', amount: 9999, finalAmount: 9999, ccy: 980, modifiedDate: '2026-12-11T10:01:00Z' }).expect(200);
    // an older webhook arriving late does not change the result
    await hook({ invoiceId: 'inv1', status: 'processing', amount: 9999, ccy: 980, modifiedDate: '2026-12-11T10:00:30Z' }).expect(200);
    expect((await get(`/invoices/${inv.id}`)).body).toMatchObject({ amountPaid: 99.99, status: 'paid' });
    expect((await get(`/invoices/${inv.id}/online-payments`)).body[0]).toMatchObject({ status: 'success' });
    await api(app).post(`${V}/payments/monobank/callback/00000000-0000-4000-8000-000000000000`).set('x-sign', 'x').send({}).expect(404);
  });

  it('refuses links that cannot work', async () => {
    const inv = await invoice(10);
    await api(app).delete(`${V}/payment-providers/monobank`).set(bearer(owner)).expect(204);
    expect((await post(`/invoices/${inv.id}/online-payments`, { provider: 'monobank' }).expect(400)).body.error.code).toBe('provider_not_connected');
    await post(`/invoices/${inv.id}/online-payments`, { provider: 'liqpay' }, other).expect(404);
    expect((await api(app).get(`${V}/payments/return`).expect(200)).text).toContain('Дякуємо');
  });
});
