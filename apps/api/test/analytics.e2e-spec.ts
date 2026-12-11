import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';

describe('Analytics: sales report', () => {
  let app: INestApplication;
  let owner: Session;
  let employee: Session & { memberId: string };
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
  const daysAgo = (k: number) => new Date(Date.parse(`${today}T12:00:00Z`) - k * 864e5).toISOString().slice(0, 10);
  const report = async (groupBy: string, who: Session = owner, from = daysAgo(6)) => (await get(`/analytics/sales?from=${from}&to=${today}&groupBy=${groupBy}`, who).expect(200)).body;

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Analytics Co', name: 'Owner' });
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    const a = (await post('/companies', { name: 'Альфа' }).expect(201)).body.id;
    const b = (await post('/companies', { name: 'Бета' }).expect(201)).body.id;
    const cat = (await post('/product-categories', { name: 'Кабелі' }).expect(201)).body.id;
    const cable = (await post('/products', { name: 'Кабель', categoryId: cat, vatRate: 20, variants: [{ price: 120, sku: 'CAB-1' }] }).expect(201)).body.variants[0].id;
    const work = (await post('/products', { kind: 'service', name: 'Монтаж', vatRate: 20, variants: [{ price: 600, sku: 'SRV-1' }] }).expect(201)).body.variants[0].id;
    const wh = (await get('/warehouses')).body[0].id;
    await post('/stock-documents', { kind: 'receipt', warehouseId: wh, lines: [{ variantId: cable, qty: 20, unitCost: 60 }] }).expect(201);
    const o1 = (await post('/orders', { companyId: a, items: [{ variantId: cable, qty: 2 }, { variantId: work, qty: 1 }] }).expect(201)).body;
    await post(`/orders/${o1.id}/ship`, {}).expect(200);
    const o2 = (await post('/orders', { companyId: b, ownerId: employee.memberId, items: [{ variantId: cable, qty: 5 }] }).expect(201)).body;
    await post(`/orders/${o2.id}/ship`, {}).expect(200);
    await post(`/orders/${o2.id}/returns`, { items: [{ itemId: o2.items[0].id, qty: 1 }] }).expect(201);
    await post('/orders', { companyId: a, items: [{ variantId: cable, qty: 3 }] }).expect(201); // not shipped: not a sale yet
  });
  afterAll(async () => { await app.close(); });

  it('counts shipped orders less returns, with cost and margin', async () => {
    const r = await report('period');
    expect(r).toMatchObject({ currency: 'UAH', bucket: 'day', withCost: true });
    expect(r.totals).toEqual({ orders: 2, qty: 7, revenue: 1320, net: 1100, cost: 360, margin: 740, marginPct: 67.3 });
    expect(r.previous).toMatchObject({ from: daysAgo(13), to: daysAgo(7), orders: 0, revenue: 0 });
    expect(r.rows).toHaveLength(7);
    expect(r.rows.at(-1)).toMatchObject({ key: today, revenue: 1320, share: 100 });
    expect(r.rows[0]).toMatchObject({ key: daysAgo(6), revenue: 0, orders: 0 });
  });

  it('groups by manager, client, product and category', async () => {
    expect((await report('manager')).rows.map((x: { label: string; revenue: number }) => [x.label, x.revenue])).toEqual([['Owner', 840], [expect.stringMatching(/^Member/), 480]]);
    expect((await report('company')).rows.map((x: { label: string; net: number; margin: number }) => [x.label, x.net, x.margin])).toEqual([['Альфа', 700, 580], ['Бета', 400, 160]]);
    expect((await report('product')).rows.map((x: { label: string; qty: number; share: number }) => [x.label, x.qty, x.share])).toEqual([['Кабель · CAB-1', 6, 54.5], ['Монтаж · SRV-1', 1, 45.5]]);
    expect((await report('category')).rows.map((x: { label: string | null; revenue: number }) => [x.label, x.revenue])).toEqual([['Кабелі', 720], [null, 600]]);
  });

  it('hides cost from those who may not see it; validates the period', async () => {
    const r = await report('company', employee);
    expect(r.withCost).toBe(false);
    expect(r.totals).toEqual({ orders: 2, qty: 7, revenue: 1320, net: 1100 });
    expect(r.rows[0]).not.toHaveProperty('margin');
    expect((await get(`/analytics/sales?from=${today}&to=${daysAgo(1)}`).expect(400)).body.error.code).toBe('validation_failed');
    expect((await report('period', owner, daysAgo(400))).bucket).toBe('month');
  });
});
