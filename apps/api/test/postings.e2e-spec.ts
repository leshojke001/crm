import { INestApplication } from '@nestjs/common';
import { api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';
interface Entry { id: string; number: number; description: string; sourceType: string; status: string; reversalOfId: string | null; total: number }
interface Line { account: { code: string }; debit: number; credit: number; company: { id: string } | null }

describe('Automatic postings (sales, payments, returns)', () => {
  let app: INestApplication;
  let owner: Session;
  let le: string;
  let company: string;
  let goods: string;
  let service: string;
  let wh: string;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object) => api(app).put(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string) => api(app).get(`${V}${path}`).set(bearer(owner));
  const month = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' }).slice(0, 7);
  const accounts = { receivable: '361', revenueGoods: '702', revenueServices: '703', vat: '641', cogs: '902', inventory: '281', bank: '311', cash: '301' };
  const journal = async () => ((await get(`/accounting/journal?legalEntityId=${le}&limit=200`).expect(200)).body.items as Entry[]).sort((a, b) => a.number - b.number);
  /** Lines of an entry as "Д 361 840" / "К 702 240", in a stable order. */
  const lines = async (id: string) => ((await get(`/accounting/journal/${id}`).expect(200)).body.lines as Line[])
    .map((l) => (l.debit ? `Д ${l.account.code} ${l.debit}` : `К ${l.account.code} ${l.credit}`)).sort();
  const ship = async (items: { variantId: string; qty: number }[]) => {
    const o = (await post('/orders', { companyId: company, items }).expect(201)).body;
    await post(`/orders/${o.id}/ship`, {}).expect(200);
    return o as { id: string; number: number; items: { id: string }[] };
  };

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Postings Co', name: 'Owner' });
    le = (await post('/legal-entities', { name: 'ТОВ «Проводки»', taxId: '14360570', vatPayer: true, vatNumber: '143605726543' }).expect(201)).body.id;
    company = (await post('/companies', { name: 'ТОВ Покупець' }).expect(201)).body.id;
    goods = (await post('/products', { name: 'Кабель', vatRate: 20, variants: [{ price: 120 }] }).expect(201)).body.variants[0].id;
    service = (await post('/products', { kind: 'service', name: 'Монтаж', vatRate: 20, variants: [{ price: 600 }] }).expect(201)).body.variants[0].id;
    wh = (await get('/warehouses')).body[0].id;
    await post('/stock-documents', { kind: 'receipt', warehouseId: wh, lines: [{ variantId: goods, qty: 10, unitCost: 60 }] }).expect(201);
    await post(`/accounting/entities/${le}/enable`, {}).expect(201);
  });
  afterAll(async () => { await app.close(); });

  let first: { id: string; number: number; items: { id: string }[] };
  it('is off by default; account codes must be postable accounts of the chart', async () => {
    first = await ship([{ variantId: goods, qty: 2 }, { variantId: service, qty: 1 }]);
    const s = (await get(`/accounting/entities/${le}/postings`).expect(200)).body;
    expect(s).toMatchObject({ isEnabled: false, startDate: `${month}-01`, accounts, pending: 0 });
    expect(await journal()).toEqual([]);
    const bad = await put(`/accounting/entities/${le}/postings`, { isEnabled: true, startDate: `${month}-01`, accounts: { ...accounts, bank: '31', cash: '999' } }).expect(400);
    expect(bad.body.error.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'accounts.bank', message: 'account_not_postable' }), expect.objectContaining({ path: 'accounts.cash', message: 'account_not_found' }),
    ]));
  });

  it('posts earlier documents on demand: revenue with VAT, cost of goods sold', async () => {
    const s = (await put(`/accounting/entities/${le}/postings`, { isEnabled: true, startDate: `${month}-01`, accounts }).expect(200)).body;
    expect(s).toMatchObject({ isEnabled: true, pending: 1 });
    expect((await post(`/accounting/entities/${le}/postings/sync`, {}).expect(201)).body).toEqual({ posted: 1, failed: [] });
    expect((await post(`/accounting/entities/${le}/postings/sync`, {}).expect(201)).body).toEqual({ posted: 0, failed: [] });
    const [sale] = await journal();
    expect(sale).toMatchObject({ sourceType: 'sale', description: `Реалізація за замовленням № ${first.number}`, total: 1100 });
    // 2 × 120 goods + 600 service, prices include 20 % VAT; cost 2 × 60
    expect(await lines(sale!.id)).toEqual(['Д 361 840', 'Д 702 40', 'Д 703 100', 'Д 902 120', 'К 281 120', 'К 641 140', 'К 702 240', 'К 703 600'].sort());
  });

  it('posts payments, refunds and returns as they happen', async () => {
    const inv = (await post('/invoices', { orderId: first.id }).expect(201)).body;
    await post('/payments', { invoiceId: inv.id, method: 'bank_transfer', amount: 500 }).expect(201);
    const cash = (await post('/payments', { invoiceId: inv.id, method: 'cash', amount: 340 }).expect(201)).body;
    const ret = (await post(`/orders/${first.id}/returns`, { items: [{ itemId: first.items[0]!.id, qty: 1 }] }).expect(201)).body.returns[0];
    await post('/payments', { returnId: ret.id, method: 'card', amount: 120 }).expect(201);
    const j = await journal();
    expect(j.map((e) => [e.sourceType, e.total])).toEqual([['sale', 1100], ['payment', 500], ['payment', 340], ['return', 200], ['payment', 120]]);
    expect(await lines(j[1]!.id)).toEqual(['Д 311 500', 'К 361 500']);
    expect(await lines(j[2]!.id)).toEqual(['Д 301 340', 'К 361 340']);
    expect(await lines(j[3]!.id)).toEqual(['Д 281 60', 'Д 641 20', 'Д 702 120', 'К 361 120', 'К 702 20', 'К 902 60'].sort());
    expect(await lines(j[4]!.id)).toEqual(['Д 361 120', 'К 311 120']);

    // a deleted payment gets a reversal
    await api(app).delete(`${V}/payments/${cash.id}`).set(bearer(owner)).expect(204);
    const after = await journal();
    expect(after.find((e) => e.id === j[2]!.id)!.status).toBe('reversed');
    expect(after.at(-1)).toMatchObject({ reversalOfId: j[2]!.id, total: 340 });

    // receivable: 840 − 500 − 120 (return) + 120 (refund) = 340
    const tb = (await get(`/accounting/trial-balance?legalEntityId=${le}&from=${month}-01&to=${month}-28`).expect(200)).body;
    expect(tb.rows.find((r: { code: string }) => r.code === '361')).toMatchObject({ closing: { debit: 340, credit: 0 } });
    expect(tb.totals.closing.debit).toBe(tb.totals.closing.credit);
  });

  it('a posting problem never blocks the sale; it is shown in the settings', async () => {
    await put('/accounting/periods', { legalEntityId: le, month, status: 'closed' }).expect(200);
    const o = await ship([{ variantId: goods, qty: 1 }]);
    const s = (await get(`/accounting/entities/${le}/postings`).expect(200)).body;
    expect(s).toMatchObject({ pending: 1, lastError: `order ${o.number}: period_closed` });
    await put('/accounting/periods', { legalEntityId: le, month, status: 'open' }).expect(200);
    expect((await post(`/accounting/entities/${le}/postings/sync`, {}).expect(201)).body.posted).toBe(1);
    const last = (await journal()).at(-1)!;
    expect(await lines(last.id)).toEqual(['Д 361 120', 'Д 702 20', 'Д 902 60', 'К 281 60', 'К 641 20', 'К 702 120'].sort());
  });

  it('turning postings off stops them', async () => {
    await put(`/accounting/entities/${le}/postings`, { isEnabled: false, startDate: `${month}-01`, accounts }).expect(200);
    const before = (await journal()).length;
    await ship([{ variantId: goods, qty: 1 }]);
    expect((await journal()).length).toBe(before);
    expect((await post(`/accounting/entities/${le}/postings/sync`, {}).expect(400)).body.error.code).toBe('postings_disabled');
  });
});
