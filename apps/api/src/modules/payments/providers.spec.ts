import { createSign, generateKeyPairSync } from 'node:crypto';
import { liqpayCheckoutUrl, liqpayDecode, liqpaySignature, liqpayStatus, liqpayVerify } from './liqpay';
import { monobankStatus, monobankVerify } from './monobank';

describe('LiqPay protocol', () => {
  it('signs as documented: base64(sha1(private + data + private))', () => {
    // known vector computed independently: sha1("prvdataprv") in base64
    expect(liqpaySignature('prv', 'data')).toBe(Buffer.from(require('node:crypto').createHash('sha1').update('prvdataprv').digest()).toString('base64'));
  });
  it('builds a checkout link and verifies callbacks', () => {
    const url = new URL(liqpayCheckoutUrl('pub', 'prv', { orderId: 'o1', amount: 10.5, currency: 'UAH', description: 'Рахунок № 1', resultUrl: 'https://a/r', serverUrl: 'https://a/s', sandbox: true }));
    expect(url.origin + url.pathname).toBe('https://www.liqpay.ua/api/3/checkout');
    const data = url.searchParams.get('data')!;
    expect(liqpayDecode(data)).toMatchObject({ version: 3, public_key: 'pub', action: 'pay', amount: 10.5, currency: 'UAH', order_id: 'o1', sandbox: 1, description: 'Рахунок № 1' });
    expect(liqpayVerify('prv', data, url.searchParams.get('signature')!)).toBe(true);
    expect(liqpayVerify('other', data, url.searchParams.get('signature')!)).toBe(false);
    expect(liqpayDecode('%%%')).toBeNull();
  });
  it('maps statuses; a sandbox payment counts only in test mode', () => {
    expect(liqpayStatus('success', false)).toBe('success');
    expect(liqpayStatus('sandbox', true)).toBe('success');
    expect(liqpayStatus('sandbox', false)).toBe('failure');
    expect(liqpayStatus('reversed', false)).toBe('reversed');
    expect(liqpayStatus('wait_accept', false)).toBe('processing');
  });
});

describe('Monobank protocol', () => {
  it('verifies X-Sign (ECDSA SHA-256 over the raw body) with the base64 PEM key', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pub = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }) as string).toString('base64');
    const body = Buffer.from('{"invoiceId":"x","status":"success"}');
    const sign = createSign('SHA256').update(body).sign(privateKey).toString('base64');
    expect(monobankVerify(pub, body, sign)).toBe(true);
    expect(monobankVerify(pub, Buffer.from('{"invoiceId":"x","status":"failure"}'), sign)).toBe(false);
    expect(monobankVerify('bad', body, sign)).toBe(false);
  });
  it('maps statuses', () => {
    expect(['created', 'processing', 'hold', 'success', 'failure', 'reversed', 'expired'].map(monobankStatus))
      .toEqual(['created', 'processing', 'processing', 'success', 'failure', 'reversed', 'expired']);
  });
});
