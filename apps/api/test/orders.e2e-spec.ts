import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';
interface Item { id: string; lineNo: number; qty: number; lineTotal: number; taxTotal: number; qtyShipped: number; qtyReturned: number }

describe('Orders: reserve on confirm, ship from stock, returns', () => {
  let app: INestApplication;
  let owner: Session;
  let main: string;
  let cable: string;     // plain goods, 10 in stock
  let milk: string;      // lot goods: two lots
  let phone: string;     // serial goods
  let install: string;   // service
  let company: string;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object) => api(app).patch(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const stock = async (variantId: string) => {
    const p = (await get(`/products?q=`).expect(200)).body.items.flatMap((x: { variants: { id: string; onHand: number; reserved: number }[] }) => x.variants);
    const v = p.find((x: { id: string }) => x.id === variantId);
    return { onHand: v.onHand, reserved: v.reserved };
  };

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Orders Co', name: 'Owner' });
    main = (await get('/warehouses')).body[0].id;
    const mk = async (body: object) => (await post('/products', body).expect(201)).body.variants[0].id as string;
    cable = await mk({ name: 'Кабель', vatRate: 20, variants: [{ price: 120 }] });
    milk = await mk({ name: 'Молоко', tracking: 'lot', variants: [{ price: 40 }] });
    phone = await mk({ name: 'Телефон', tracking: 'serial', variants: [{ price: 10000 }] });
    install = await mk({ kind: 'service', name: 'Монтаж', vatRate: 20, variants: [{ price: 600 }] });
    await post('/stock-documents', { kind: 'receipt', warehouseId: main, lines: [
      { variantId: cable, qty: 10, unitCost: 80 },
      { variantId: milk, qty: 5, lotNumber: 'M-LATE', expiresOn: '2031-01-01' },
      { variantId: milk, qty: 5, lotNumber: 'M-EARLY', expiresOn: '2030-01-01' },
      { variantId: phone, qty: 2, serials: ['IMEI-1', 'IMEI-2'] },
    ] }).expect(201);
    company = (await post('/companies', { name: 'ТОВ Покупець' }).expect(201)).body.id;
  });
  afterAll(async () => { await app.close(); });

  let orderId: string;
  it('prices lines (VAT included, discounts) and numbers orders', async () => {
    const o = (await post('/orders', { companyId: company, items: [
      { variantId: cable, qty: 4, discountPct: '10' }, { variantId: install, qty: 1, unitPrice: '500' },
    ] }).expect(201)).body;
    expect(o).toMatchObject({ number: 1, status: 'new', currency: 'UAH', subtotal: 980, discountTotal: 48, total: 932, company: { name: 'ТОВ Покупець' } });
    // VAT 20% included: 432 → 72, 500 → 83.33
    expect(o.items.map((i: Item) => [i.lineTotal, i.taxTotal])).toEqual([[432, 72], [500, 83.33]]);
    expect(o.taxTotal).toBe(155.33);
    orderId = o.id;
    expect((await post('/orders', { items: [{ variantId: cable, qty: 1.5 }] }).expect(400)).body.error).toMatchObject({ code: 'qty_fractional', details: { line: 1 } });
    expect((await get('/orders?q=покупець').expect(200)).body.items.map((x: { number: number }) => x.number)).toEqual([1]);
  });

  it('confirming reserves goods; free stock is checked; editing re-reserves; cancel releases', async () => {
    await post(`/orders/${orderId}/confirm`, {}).expect(200);
    expect(await stock(cable)).toEqual({ onHand: 10, reserved: 4 });
    // only 6 are free now
    const other = (await post('/orders', { items: [{ variantId: cable, qty: 7 }] }).expect(201)).body;
    const r = await post(`/orders/${other.id}/confirm`, {}).expect(400);
    expect(r.body.error).toMatchObject({ code: 'insufficient_stock', details: { line: 1, available: 6 } });
    await patch(`/orders/${orderId}`, { items: [{ variantId: cable, qty: 5 }, { variantId: install, qty: 1 }] }).expect(200);
    expect(await stock(cable)).toEqual({ onHand: 10, reserved: 5 });
    await post(`/orders/${other.id}/cancel`, { reason: 'Передумали' }).expect(200);
    const c = (await get(`/orders/${other.id}`)).body;
    expect(c).toMatchObject({ status: 'canceled', cancelReason: 'Передумали' });
    expect(c.history.map((h: { to: string }) => h.to)).toEqual(['new', 'canceled']);
  });

  it('ships the order from stock (services are not stocked) and locks it', async () => {
    const o = (await post(`/orders/${orderId}/ship`, {}).expect(200)).body;
    expect(o.status).toBe('shipped');
    expect(o.items.map((i: Item) => i.qtyShipped)).toEqual([5, 1]);
    expect(o.shipment).toMatchObject({ number: 1 });
    expect(await stock(cable)).toEqual({ onHand: 5, reserved: 0 });
    await patch(`/orders/${orderId}`, { comment: 'x' }).expect(409);
    await post(`/orders/${orderId}/cancel`, {}).expect(409);
    // the shipment is in the stock journal but cannot be canceled there
    const docs = (await get('/stock-documents?kind=shipment')).body.items;
    expect(docs[0]).toMatchObject({ kind: 'shipment', order: { id: orderId, number: 1 } });
    expect((await post(`/stock-documents/${docs[0].id}/cancel`, {}).expect(409)).body.error.code).toBe('stock_document_of_order');
  });

  it('accepts a partial return and puts goods back on stock', async () => {
    const o = (await get(`/orders/${orderId}`)).body;
    const [cab, svc] = o.items as Item[];
    const tooMany = await post(`/orders/${orderId}/returns`, { reason: 'Брак', items: [{ itemId: cab!.id, qty: 6 }] }).expect(400);
    expect(tooMany.body.error).toMatchObject({ code: 'return_exceeds_shipped', details: { line: 1, available: 5 } });
    const after = (await post(`/orders/${orderId}/returns`, { reason: 'Брак', items: [{ itemId: cab!.id, qty: 2 }, { itemId: svc!.id, qty: 1 }] }).expect(201)).body;
    // 2 of 5 cables = 2/5 of 600 (no discount now) → 240; the service (list price 600 after the edit) is refunded but not restocked
    expect(after.returns).toMatchObject([{ number: 1, refundAmount: 840, items: [{ qty: 2, restock: true, amount: 240 }, { qty: 1, restock: false, amount: 600 }] }]);
    expect(after.returnedTotal).toBe(840);
    expect(await stock(cable)).toEqual({ onHand: 7, reserved: 0 });
    await post(`/orders/${orderId}/complete`, {}).expect(200);
  });

  it('ships lots first-expiring first and serial numbers by name; returns go back to the same lots and serials', async () => {
    const o = (await post('/orders', { items: [{ variantId: milk, qty: 7 }, { variantId: phone, qty: 1 }] }).expect(201)).body;
    // a serial number that is not in stock
    const bad = await post(`/orders/${o.id}/ship`, { items: [{ itemId: o.items[1].id, serials: ['IMEI-9'] }] }).expect(400);
    expect(bad.body.error).toMatchObject({ code: 'serial_not_in_stock', details: { line: 2, serial: 'IMEI-9' } });
    await post(`/orders/${o.id}/ship`, { items: [{ itemId: o.items[1].id, serials: ['IMEI-2'] }] }).expect(200);
    const st = (await get(`/products/${(await get(`/orders/${o.id}`)).body.items[0].productId}/stock`)).body;
    expect(st.lots.map((l: { lotNumber: string; onHand: number }) => [l.lotNumber, l.onHand])).toEqual([['M-LATE', 3]]);
    // the phone shipped in another order cannot be returned here
    const wrong = await post(`/orders/${o.id}/returns`, { items: [{ itemId: o.items[1].id, qty: 1, serials: ['IMEI-1'] }] }).expect(400);
    expect(wrong.body.error).toMatchObject({ code: 'serial_not_sold', details: { serial: 'IMEI-1' } });
    await post(`/orders/${o.id}/returns`, { items: [{ itemId: o.items[0].id, qty: 3 }, { itemId: o.items[1].id, qty: 1, serials: ['imei-2'] }] }).expect(201);
    const st2 = (await get(`/products/${(await get(`/orders/${o.id}`)).body.items[0].productId}/stock`)).body;
    // back into the later lot first (the earlier one shipped 5, the later 2)
    expect(st2.lots.map((l: { lotNumber: string; onHand: number }) => [l.lotNumber, l.onHand])).toEqual([['M-EARLY', 1], ['M-LATE', 5]]);
    const ph = (await get(`/orders/${o.id}`)).body.items[1].productId;
    expect((await get(`/products/${ph}/stock`)).body.serials.map((s: { serial: string }) => s.serial).sort()).toEqual(['IMEI-1', 'IMEI-2']);
  });

  it('employees take and ship orders by default; read-only roles cannot', async () => {
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    const emp = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    const o = (await post('/orders', { items: [{ variantId: cable, qty: 1 }] }, emp).expect(201)).body;
    await post(`/orders/${o.id}/ship`, {}, emp).expect(200);
    const viewer = (await post('/roles', { name: 'Перегляд замовлень', permissions: ['sales.order.read'] }).expect(201)).body;
    const v = await addMember(app, owner, [viewer.id]);
    await get('/orders', v).expect(200);
    await post('/orders', { items: [{ variantId: cable, qty: 1 }] }, v).expect(403);
  });
});
