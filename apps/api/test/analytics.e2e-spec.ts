import { INestApplication } from '@nestjs/common';
import type { Client } from 'pg';
import { addMember, api, bearer, bootApp, dbAs, register, Session } from './helpers';

const V = '/api/v1';

describe('Analytics: sales report', () => {
  let app: INestApplication;
  let owner: Session;
  let employee: Session & { memberId: string };
  let ids: { a: string; cable: string };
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
    ids = { a, cable };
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

  describe('team KPI', () => {
    let db: Client;
    beforeAll(async () => {
      db = await dbAs('owner');
      const deal = async (who: Session) => (await post('/deals', { title: 'Угода', amount: 1000 }, who).expect(201)).body.id as string;
      const stages = (await get('/pipelines')).body[0].stages as { id: string; kind: string }[];
      const won = stages.find((x) => x.kind === 'won')!.id, lost = stages.find((x) => x.kind === 'lost')!.id;
      await post(`/deals/${await deal(owner)}/move`, { stageId: won }).expect(200);
      await post(`/deals/${await deal(owner)}/move`, { stageId: lost }).expect(200);
      await deal(employee);
      const past = new Date(Date.now() - 3600_000).toISOString();
      const future = new Date(Date.now() + 86400_000).toISOString();
      const t1 = (await post('/tasks', { title: 'Вчасно', dueAt: future }, employee).expect(201)).body.id;
      await api(app).patch(`${V}/tasks/${t1}`).set(bearer(employee)).send({ status: 'done' }).expect(200);
      await post('/tasks', { title: 'Прострочена', dueAt: past }, employee).expect(201);
      for (const [i, dir, status, talk] of [[1, 'out', 'answered', 120], [2, 'in', 'answered', 60], [3, 'in', 'missed', 0]] as const) {
        await db.query(`insert into app.calls (tenant_id, provider, external_id, direction, status, phone, member_id, started_at, talk_sec)
          values ($1, 'binotel', $2, $3, $4, '+380501234567', $5, now(), $6)`, [owner.tenantId, `c${i}`, dir, status, employee.memberId, talk]);
      }
    });
    afterAll(async () => { await db.end(); });

    it('shows sales, deals, tasks, calls and new clients per employee', async () => {
      const r = (await get(`/analytics/team?from=${daysAgo(6)}&to=${today}`).expect(200)).body;
      expect(r).toMatchObject({ all: true, withCost: true });
      const byName = (name: string | RegExp) => r.rows.find((x: { name: string }) => (typeof name === 'string' ? x.name === name : name.test(x.name)));
      expect(byName('Owner')).toMatchObject({
        sales: { orders: 1, revenue: 840, margin: 580 }, deals: { created: 2, won: 1, wonAmount: 1000, lost: 1, open: 0, winRate: 50 }, newClients: 2,
      });
      expect(byName(/^Member/)).toMatchObject({
        sales: { orders: 1, revenue: 480, margin: 160 }, deals: { created: 1, won: 0, open: 1, winRate: null },
        tasks: { done: 1, overdue: 1, onTimePct: 100 }, calls: { outgoing: 1, answered: 1, missed: 1, talkMin: 3 }, newClients: 0,
      });
    });

    it('an employee without analytics.team.read sees only their own row, without cost', async () => {
      const r = (await get(`/analytics/team?from=${daysAgo(6)}&to=${today}`, employee).expect(200)).body;
      expect(r).toMatchObject({ all: false, withCost: false });
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].memberId).toBe(employee.memberId);
      expect(r.rows[0].sales).toEqual({ orders: 1, revenue: 480 });
    });
  });

  describe('clients', () => {
    beforeAll(async () => {
      const db = await dbAs('owner');
      const shipAt = async (companyId: string, days: number) => {
        const o = (await post('/orders', { companyId, items: [{ variantId: ids.cable, qty: 1 }] }).expect(201)).body;
        await post(`/orders/${o.id}/ship`, {}).expect(200);
        await db.query(`update app.orders set shipped_at = now() - make_interval(days => $2) where id = $1`, [o.id, days]);
      };
      await shipAt(ids.a, 30);                                                       // Альфа bought before: returning
      await shipAt((await post('/companies', { name: 'Гамма' }).expect(201)).body.id, 60); // bought only before: lapsed
      await db.end();
    });

    it('ranks clients with ABC and RFM, tells new from returning, lists lapsed ones', async () => {
      const r = (await get(`/analytics/clients?from=${daysAgo(6)}&to=${today}`).expect(200)).body;
      expect(r.summary).toMatchObject({ clients: 2, revenue: 1320, new: 1, returning: 1, newRevenue: 480, lapsed: 1, abc: { A: { clients: 2, revenue: 1320 }, B: { clients: 0 } } });
      expect(r.rows.map((x: { name: string; revenue: number; isNew: boolean; ordersEver: number; abc: string }) => [x.name, x.revenue, x.isNew, x.ordersEver, x.abc]))
        .toEqual([['Альфа', 840, false, 2, 'A'], ['Бета', 480, true, 1, 'A']]);
      expect(r.rows[1]).toMatchObject({ segment: 'new', type: 'company', daysSinceLast: 0, share: 36.4 });
      expect(r.lapsed).toEqual([expect.objectContaining({ name: 'Гамма', ordersEver: 1, revenueEver: 120 })]);
      expect(r.lapsed[0].lastOn < daysAgo(6)).toBe(true);
    });
  });

  describe('stock', () => {
    it('values stock, measures sales speed and finds slow and dead goods', async () => {
      const lamp = (await post('/products', { name: 'Стара лампа', variants: [{ price: 30, sku: 'LMP-1' }] }).expect(201)).body.variants[0].id;
      const wh = (await get('/warehouses')).body[0].id;
      await post('/stock-documents', { kind: 'receipt', warehouseId: wh, lines: [{ variantId: lamp, qty: 5, unitCost: 10 }] }).expect(201);
      const r = (await get(`/analytics/stock?from=${daysAgo(6)}&to=${today}`).expect(200)).body;
      expect(r).toMatchObject({ days: 7, withCost: true, summary: { inStock: 2, units: 17, value: 770, out: 0, low: 1, dead: 1, deadValue: 50 } });
      expect(r.rows.map((x: { sku: string; onHand: number; sold: number; coverDays: number | null; status: string; value: number }) => [x.sku, x.onHand, x.sold, x.coverDays, x.status, x.value]))
        .toEqual([['CAB-1', 12, 8, 11, 'low', 720], ['LMP-1', 5, 0, null, 'dead', 50]]);
      expect(r.rows[0]).toMatchObject({ category: 'Кабелі', lastSale: today, perDay: 1.14, turnover: 0.67 });
      const e = (await get(`/analytics/stock?from=${daysAgo(6)}&to=${today}&warehouseId=${wh}`, employee).expect(200)).body;
      expect(e.withCost).toBe(false);
      expect(e.summary.value).toBeUndefined();
      expect(e.rows[0]).not.toHaveProperty('value');
    });
  });
});
