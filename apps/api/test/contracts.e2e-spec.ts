import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';

describe('Contracts, credit control, receivables', () => {
  let app: INestApplication;
  let owner: Session;
  let emp: Session;
  let svc: string;     // service, price 1000
  let company: string;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object, who: Session = owner) => api(app).patch(`${V}${path}`).set(bearer(who)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const order = async (qty: number, who: Session = owner, extra: object = {}) =>
    (await post('/orders', { companyId: company, items: [{ variantId: svc, qty }], ...extra }, who).expect(201)).body as { id: string; total: number; contract: { id: string } | null };

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Credit Co', name: 'Owner' });
    svc = (await post('/products', { kind: 'service', name: 'Аудит', variants: [{ price: 1000 }] }).expect(201)).body.variants[0].id;
    company = (await post('/companies', { name: 'ТОВ Боржник', paymentTermsDays: 5 }).expect(201)).body.id;
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    emp = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
  });
  afterAll(async () => { await app.close(); });

  let contractId: string;
  it('keeps contracts whose terms override the company while in force', async () => {
    const pl = (await post('/price-lists', { name: 'Договірні', baseDiscountPct: 20 }).expect(201)).body;
    const c = (await post('/contracts', { companyId: company, number: '15/2026', title: 'Постачання', validFrom: '2026-01-01', paymentTermsDays: 30, priceListId: pl.id }, emp).expect(201)).body;
    expect(c).toMatchObject({ number: '15/2026', state: 'in_force', company: { name: 'ТОВ Боржник' }, priceList: { name: 'Договірні' }, ownerName: expect.any(String) });
    contractId = c.id;
    await post('/contracts', { companyId: company, number: '15/2026' }).expect(409);
    await post('/contracts', { companyId: company, number: 'X', validFrom: '2026-02-01', validTo: '2026-01-01' }).expect(400);
    await post('/contracts', { companyId: company, number: 'OLD', validFrom: '2020-01-01', validTo: '2020-12-31' }).expect(201);
    expect((await get('/contracts?state=expired')).body.items.map((x: { number: string }) => x.number)).toEqual(['OLD']);
    expect((await get(`/contracts?companyId=${company}&state=in_force`)).body.total).toBe(1);

    // a new order takes the contract and its price list; the invoice takes the contract's payment terms
    const o = await order(1);
    expect(o).toMatchObject({ contract: { id: contractId, number: '15/2026' }, total: 800 });
    const inv = (await post('/invoices', { orderId: o.id, issueDate: '2026-11-01' }).expect(201)).body;
    expect(inv).toMatchObject({ contract: { number: '15/2026' }, dueDate: '2026-12-01' });
    await post('/orders', { companyId: company, contractId: (await get('/contracts?state=expired')).body.items[0].id, items: [{ variantId: svc, qty: 1 }] }).expect(400);
    const none = await order(1, owner, { contractId: null });
    expect(none).toMatchObject({ contract: null, total: 1000 });
    await api(app).delete(`${V}/contracts/${contractId}`).set(bearer(owner)).expect(409);
  });

  it('counts the debt and its age, and makes an act of reconciliation', async () => {
    const b = (await get(`/companies/${company}/balance`).expect(200)).body;
    // invoice 800 issued 2026-11-01, due 2026-12-01 (overdue by today 2026-12-11); order of 1000 is open, not invoiced
    expect(b).toMatchObject({ currency: 'UAH', balance: 800, overdue: 800, openOrders: 0, creditLimit: null, paymentTermsDays: 30, contract: { number: '15/2026' } });
    expect(b.aging).toMatchObject({ d1_30: 800, notDue: 0 });
    const inv = (await get('/invoices')).body.items[0];
    await post('/payments', { invoiceId: inv.id, method: 'bank_transfer', amount: 300, paidOn: '2026-11-20' }).expect(201);
    const r = (await get('/receivables').expect(200)).body;
    expect(r.items).toMatchObject([{ company: { name: 'ТОВ Боржник' }, balance: 500, overdue: 500 }]);
    expect(r.totals).toMatchObject({ debt: 500, overdue: 500 });
    expect((await get('/receivables?overdue=true')).body.total).toBe(1);
    const st = (await get(`/companies/${company}/statement?from=2026-11-01&to=2026-11-30`).expect(200)).body;
    expect(st).toMatchObject({ opening: 0, debit: 800, credit: 300, closing: 500, company: { name: 'ТОВ Боржник' } });
    expect(st.lines.map((l: { kind: string }) => l.kind)).toEqual(['invoice', 'payment']);
    expect((await get(`/companies/${company}/statement?from=2026-11-21&to=2026-12-31`)).body).toMatchObject({ opening: 500, closing: 500, lines: [] });
  });

  it('checks the credit limit and the stop flag when an order is confirmed', async () => {
    // only finance.credit.manage may set the limit
    await patch(`/companies/${company}`, { creditLimit: 1000 }, emp).expect(403);
    await patch(`/companies/${company}`, { creditLimit: 1000 }).expect(200);
    const o1 = await order(1, emp);  // 800 with the contract price; debt 500 + 800 > 1000
    const refused = await post(`/orders/${o1.id}/confirm`, {}, emp).expect(409);
    expect(refused.body.error).toMatchObject({ code: 'credit_limit_exceeded', details: { limit: 1000, exposure: 1300, canOverride: false } });
    await post(`/orders/${o1.id}/confirm`, { override: true }, emp).expect(409);
    await post(`/orders/${o1.id}/confirm`, { override: true }).expect(200);
    expect((await get('/audit-log')).body.items.some((e: { action: string }) => e.action === 'order.credit_override')).toBe(true);
    expect((await get(`/companies/${company}/balance`)).body).toMatchObject({ openOrders: 800, available: -300 });

    // the contract's limit wins while it is in force
    await patch(`/contracts/${contractId}`, { creditLimit: 5000 }).expect(200);
    const o2 = await order(1, emp);
    await post(`/orders/${o2.id}/confirm`, {}, emp).expect(200);

    // stop flag and blocking on overdue
    await patch(`/companies/${company}`, { isBlocked: true, blockReason: 'Суд' }).expect(200);
    const o3 = await order(1, emp);
    expect((await post(`/orders/${o3.id}/ship`, { items: [] }, emp).expect(409)).body.error).toMatchObject({ code: 'company_blocked', details: { reason: 'Суд' } });
    await patch(`/companies/${company}`, { isBlocked: false, blockOnOverdue: true }).expect(200);
    expect((await post(`/orders/${o3.id}/confirm`, {}, emp).expect(409)).body.error).toMatchObject({ code: 'company_overdue', details: { overdue: 500 } });
    // other company edits by employees are still fine
    await patch(`/companies/${company}`, { phone: '+380501112233', creditLimit: 1000, isBlocked: false }, emp).expect(200);
  });
});
