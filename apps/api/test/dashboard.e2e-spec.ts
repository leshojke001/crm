import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';

describe('Dashboard KPI', () => {
  let app: INestApplication;
  let owner: Session;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'KPI Co', name: 'Owner' });
    const main = (await get('/warehouses')).body[0].id;
    const cable = (await post('/products', { name: 'Кабель', variants: [{ price: 100, costPrice: 60 }] }).expect(201)).body.variants[0].id;
    await post('/stock-documents', { kind: 'receipt', warehouseId: main, lines: [{ variantId: cable, qty: 10, unitCost: 60 }] }).expect(201);
    const company = (await post('/companies', { name: 'ТОВ Покупець' }).expect(201)).body.id;
    const o1 = (await post('/orders', { companyId: company, items: [{ variantId: cable, qty: 3 }] }).expect(201)).body;
    await post('/orders', { companyId: company, items: [{ variantId: cable, qty: 1 }] }).expect(201);
    const o3 = (await post('/orders', { companyId: company, items: [{ variantId: cable, qty: 5 }] }).expect(201)).body;
    await post(`/orders/${o3.id}/cancel`, {}).expect(200);
    const inv = (await post('/invoices', { orderId: o1.id }).expect(201)).body;
    await post('/payments', { invoiceId: inv.id, method: 'cash', amount: 100 }).expect(201);
    const pipeline = (await get('/pipelines')).body[0];
    const won = pipeline.stages.find((s: { kind: string }) => s.kind === 'won').id;
    const d = (await post('/deals', { title: 'Угода', amount: 5000, companyId: company }).expect(201)).body;
    await post(`/deals/${d.id}/move`, { stageId: won }).expect(200);
    await post('/deals', { title: 'Відкрита', amount: 700 }).expect(201);
    await post('/tasks', { title: 'Прострочена', dueAt: new Date(Date.now() - 3600e3).toISOString() }).expect(201);
  });
  afterAll(async () => { await app.close(); });

  it('sums sales, deals, clients, tasks, receivables and stock for the period', async () => {
    const b = (await get('/dashboard?period=30d').expect(200)).body;
    expect(b).toMatchObject({
      period: '30d', currency: 'UAH',
      sales: { orders: 2, revenue: 400, avgOrder: 200, prevOrders: 0, open: { new: 2 }, bucket: 'day', top: [{ name: 'Кабель', qty: 4, amount: 400 }] },
      deals: { open: 1, openAmount: 700, won: 1, wonAmount: 5000, lost: 0, winRate: 100, created: 2 },
      clients: { companies: 1, newCompanies: 1 },
      tasks: { open: 1, overdue: 1, done: 0 },
      finance: { receivable: 200, unpaid: 1, received: 100, refunded: 0 },
      inventory: { products: 1, inStock: 1, low: 0, value: 600 },
      team: { active: 1, total: 1 },
    });
    expect(b.sales.series).toHaveLength(30);
    expect(b.sales.series.at(-1)).toMatchObject({ revenue: 400, orders: 2 });
    expect((await get('/dashboard?period=year')).body.sales).toMatchObject({ bucket: 'month', orders: 2 });
    await get('/dashboard?period=decade').expect(400);
  });

  it('shows only the blocks the member may see', async () => {
    const role = (await post('/roles', { name: 'Тільки задачі', permissions: ['task.task.read'] }).expect(201)).body;
    const m = await addMember(app, owner, [role.id]);
    const b = (await get('/dashboard', m).expect(200)).body;
    expect(Object.keys(b).sort()).toEqual(['currency', 'from', 'period', 'tasks']);
    expect(b.tasks).toMatchObject({ open: 0, overdue: 0 });
  });
});
