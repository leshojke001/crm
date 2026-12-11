import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';

describe('Invoices and payments', () => {
  let app: INestApplication;
  let owner: Session;
  let company: string;
  let order: { id: string; items: { id: string }[] };
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object) => api(app).patch(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Invoice Co', name: 'Owner' });
    await post('/legal-entities', { name: 'ТОВ «Продавець»', taxId: '14360570', iban: 'UA21 3223 1300 0002 6007 2335 6600 1', bankName: 'Банк' }).expect(201);
    company = (await post('/companies', { name: 'ТОВ Покупець', legalName: 'ТОВ «Покупець Плюс»', paymentTermsDays: 14 }).expect(201)).body.id;
    const svc = (await post('/products', { kind: 'service', name: 'Консультація', vatRate: 20, variants: [{ price: 1200 }] }).expect(201)).body.variants[0].id;
    order = (await post('/orders', { companyId: company, items: [{ variantId: svc, qty: 2, discountPct: 5 }] }).expect(201)).body;
  });
  afterAll(async () => { await app.close(); });

  let invoiceId: string;
  it('issues an invoice from an order with the seller and buyer requisites and the payment terms', async () => {
    const inv = (await post('/invoices', { orderId: order.id, issueDate: '2026-11-01' }).expect(201)).body;
    expect(inv).toMatchObject({
      number: 1, status: 'issued', total: 2280, taxTotal: 380, discountTotal: 120, amountPaid: 0, balance: 2280, issueDate: '2026-11-01', dueDate: '2026-11-15',
      order: { id: order.id }, company: { name: 'ТОВ Покупець' },
      seller: { name: 'ТОВ «Продавець»', taxId: '14360570', iban: 'UA213223130000026007233566001' }, buyer: { name: 'ТОВ «Покупець Плюс»' },
    });
    expect(inv.items).toMatchObject([{ description: 'Консультація', qty: 2, unitPrice: 1200, discountPct: 5, lineTotal: 2280 }]);
    invoiceId = inv.id;
    const dup = await post('/invoices', { orderId: order.id }).expect(409);
    expect(dup.body.error).toMatchObject({ code: 'order_already_invoiced', details: { invoiceId } });
    expect((await get('/invoices?status=overdue').expect(200)).body.items.map((i: { number: number }) => i.number)).toEqual([1]);
  });

  it('records partial and full payments, refuses overpayment, updates the order payment status', async () => {
    const over = await post('/payments', { invoiceId, method: 'bank_transfer', amount: 3000 }).expect(400);
    expect(over.body.error).toMatchObject({ code: 'payment_exceeds_due', details: { due: 2280 } });
    const p1 = (await post('/payments', { invoiceId, method: 'bank_transfer', amount: '1000', reference: 'ПД 15' }).expect(201)).body;
    expect((await get(`/invoices/${invoiceId}`)).body).toMatchObject({ status: 'partially_paid', amountPaid: 1000, balance: 1280 });
    expect((await get(`/orders/${order.id}`)).body).toMatchObject({ paymentStatus: 'partially_paid', invoiced: 2280, paid: 1000 });
    // items cannot change once money came in, and the invoice cannot be voided
    await patch(`/invoices/${invoiceId}`, { items: [{ description: 'Інше', qty: 1, unitPrice: 1 }] }).expect(409);
    await post(`/invoices/${invoiceId}/void`, {}).expect(409);
    await post('/payments', { invoiceId, method: 'cash', amount: 1280 }).expect(201);
    expect((await get(`/invoices/${invoiceId}`)).body).toMatchObject({ status: 'paid', balance: 0 });
    expect((await get(`/orders/${order.id}`)).body.paymentStatus).toBe('paid');
    // deleting a payment brings the balance back
    await api(app).delete(`${V}/payments/${p1.id}`).set(bearer(owner)).expect(204);
    expect((await get(`/invoices/${invoiceId}`)).body).toMatchObject({ status: 'partially_paid', amountPaid: 1280 });
    const list = (await get('/payments?direction=in')).body;
    expect(list.items).toMatchObject([{ amount: 1280, method: 'cash', invoice: { number: 1 }, company: { name: 'ТОВ Покупець' } }]);
  });

  it('issues manual invoices, edits and voids unpaid ones', async () => {
    const inv = (await post('/invoices', { items: [{ description: 'Доставка', qty: 1, unitPrice: '150,50', vatRate: 20 }] }).expect(201)).body;
    expect(inv).toMatchObject({ number: 2, total: 150.5, taxTotal: 25.08, dueDate: null, company: null });
    const upd = (await patch(`/invoices/${inv.id}`, { companyId: company, dueDate: '2030-01-01', items: [{ description: 'Доставка', qty: 2, unitPrice: 150 }] }).expect(200)).body;
    expect(upd).toMatchObject({ total: 300, taxTotal: 0, dueDate: '2030-01-01' });
    await patch(`/invoices/${inv.id}`, { issueDate: '2030-02-01' }).expect(400);
    expect((await post(`/invoices/${inv.id}/void`, { reason: 'Помилка' }).expect(200)).body).toMatchObject({ status: 'void', voidReason: 'Помилка' });
    await post('/payments', { invoiceId: inv.id, method: 'cash', amount: 1 }).expect(409);
    expect((await post('/invoices', {}).expect(400)).body.error.code).toBe('validation_failed');
  });

  it('refunds a customer return up to its amount', async () => {
    const goods = (await post('/products', { name: 'Кабель', variants: [{ price: 100 }] }).expect(201)).body.variants[0].id;
    const wh = (await get('/warehouses')).body[0].id;
    await post('/stock-documents', { kind: 'receipt', warehouseId: wh, lines: [{ variantId: goods, qty: 5 }] }).expect(201);
    const o = (await post('/orders', { companyId: company, items: [{ variantId: goods, qty: 3 }] }).expect(201)).body;
    await post(`/orders/${o.id}/ship`, {}).expect(200);
    const r = (await post(`/orders/${o.id}/returns`, { items: [{ itemId: o.items[0].id, qty: 1 }] }).expect(201)).body.returns[0];
    expect((await post('/payments', { returnId: r.id, method: 'card', amount: 150 }).expect(400)).body.error.details).toEqual({ due: 100 });
    await post('/payments', { returnId: r.id, method: 'card', amount: 100 }).expect(201);
    expect((await get(`/orders/${o.id}`)).body.returns[0]).toMatchObject({ refundAmount: 100, refunded: 100 });
    expect((await get('/payments?direction=out')).body.items).toMatchObject([{ direction: 'out', amount: 100, return: { id: r.id } }]);
  });

  it('employees issue invoices and take payments but cannot delete payments', async () => {
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    const emp = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    const inv = (await post('/invoices', { items: [{ description: 'Послуга', qty: 1, unitPrice: 10 }] }, emp).expect(201)).body;
    const p = (await post('/payments', { invoiceId: inv.id, method: 'cash', amount: 10 }, emp).expect(201)).body;
    await api(app).delete(`${V}/payments/${p.id}`).set(bearer(emp)).expect(403);
  });
});
