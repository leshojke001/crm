import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';

describe('Online shop integrations (OpenCart)', () => {
  let app: INestApplication;
  let owner: Session;
  let other: Session;
  let main: string;
  let listId: string;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object) => api(app).patch(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const shop = (key: string) => ({
    get: (path: string) => api(app).get(`${V}/shop${path}`).set('X-Api-Key', key),
    post: (path: string, body: object) => api(app).post(`${V}/shop${path}`).set('X-Api-Key', key).send(body),
  });

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Shop Co', name: 'Owner' });
    other = await register(app, { org: 'Other Co', name: 'Other' });
    main = (await get('/warehouses')).body[0].id;
    const cable = (await post('/products', { name: 'Кабель', variants: [{ sku: 'CAB-1', price: 100 }] }).expect(201)).body.variants[0].id;
    const lamp = (await post('/products', { name: 'Лампа', variants: [{ sku: 'LMP-1', price: 200 }] }).expect(201)).body.variants[0].id;
    await post('/products', { kind: 'service', name: 'Монтаж', variants: [{ sku: 'SRV-1', price: 500 }] }).expect(201);
    await post('/stock-documents', { kind: 'receipt', warehouseId: main, lines: [{ variantId: cable, qty: 10, costPrice: 50 }, { variantId: lamp, qty: 3, costPrice: 120 }] }).expect(201);
    listId = (await post('/price-lists', { name: 'Сайт', baseDiscountPct: 10 }).expect(201)).body.id;
    await api(app).put(`${V}/price-lists/${listId}/items`).set(bearer(owner)).send({ items: [{ variantId: cable, price: 95 }] }).expect(200);
  });
  afterAll(async () => { await app.close(); });

  let key: string;
  let id: string;
  it('connects a shop and shows its API key once', async () => {
    const res = (await post('/integrations', { name: 'Мій магазин', shopUrl: 'https://shop.example.com/', warehouseId: main, priceListId: listId }).expect(201)).body;
    expect(res).toMatchObject({ kind: 'opencart', name: 'Мій магазин', shopUrl: 'https://shop.example.com', warehouse: { id: main }, priceList: { id: listId, name: 'Сайт' }, member: { name: 'Owner' }, ordersCount: 0 });
    expect(res.apiKey).toMatch(/^andq_[\w-]{43}$/);
    expect(res.keyPrefix).toBe(res.apiKey.slice(0, 12));
    key = res.apiKey; id = res.id;
    const listed = (await get('/integrations').expect(200)).body;
    expect(listed).toHaveLength(1);
    expect(listed[0].apiKey).toBeUndefined();
    await post('/integrations', { name: 'мій МАГАЗИН', warehouseId: main }).expect(409);
    await post('/integrations', { name: 'X', warehouseId: main, shopUrl: 'not a url' }).expect(400);
    // another organization sees nothing
    expect((await get('/integrations', other)).body).toEqual([]);
    await get(`/integrations/${id}`, other).expect(404);
  });

  it('only administrators manage integrations', async () => {
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    const employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    await get('/integrations', employee).expect(403);
  });

  it('authenticates the shop by its key', async () => {
    expect((await shop(key).get('/ping').expect(200)).body).toMatchObject({ ok: true, integration: { id, name: 'Мій магазин' } });
    expect((await shop('andq_wrong').get('/ping').expect(401)).body.error.code).toBe('api_key_invalid');
    await api(app).get(`${V}/shop/ping`).expect(401);
  });

  it('gives the shop prices from its price list and free stock', async () => {
    const feed = (await shop(key).get('/feed').expect(200)).body;
    expect(feed).toMatchObject({ warehouse: { id: main }, priceList: { name: 'Сайт', currency: 'UAH' }, total: 3, page: 1 });
    expect(feed.items).toEqual([
      { sku: 'CAB-1', name: 'Кабель', kind: 'goods', price: 95, currency: 'UAH', stock: 10, active: true },
      { sku: 'LMP-1', name: 'Лампа', kind: 'goods', price: 180, currency: 'UAH', stock: 3, active: true },
      { sku: 'SRV-1', name: 'Монтаж', kind: 'service', price: 450, currency: 'UAH', stock: null, active: true },
    ]);
    expect((await shop(key).get('/feed?limit=2&page=2')).body.items.map((x: { sku: string }) => x.sku)).toEqual(['SRV-1']);
    // without a price list: base prices
    await patch(`/integrations/${id}`, { priceListId: null }).expect(200);
    expect((await shop(key).get('/feed')).body.items[0]).toMatchObject({ sku: 'CAB-1', price: 100 });
    expect((await get(`/integrations/${id}`)).body.lastFeedAt).toBeTruthy();
  });

  let orderId: string;
  it('turns a shop order into an andQ order with a new customer', async () => {
    const body = {
      externalId: '1001', number: '1001', currency: 'UAH',
      customer: { firstName: 'Ірина', lastName: 'Коваль', email: 'Iryna@Example.com', phone: '+38 (050) 111-22-33' },
      deliveryAddress: 'Київ, вул. Хрещатик, 1', comment: 'Подзвонити перед доставкою',
      items: [{ sku: 'cab-1', qty: 2, unitPrice: 99.5 }, { sku: 'LMP-1', qty: 1, unitPrice: 200 }],
    };
    const res = (await shop(key).post('/orders', body).expect(200)).body;
    expect(res).toMatchObject({ created: true, number: expect.any(Number) });
    orderId = res.orderId;
    const o = (await get(`/orders/${orderId}`)).body;
    expect(o).toMatchObject({
      status: 'new', source: 'opencart', externalNumber: '1001', total: 399, ownerName: 'Owner',
      deliveryAddress: 'Київ, вул. Хрещатик, 1', contact: { name: 'Коваль Ірина' },
    });
    expect(o.comment).toBe('Мій магазин: #1001\nПодзвонити перед доставкою');
    expect(o.items).toMatchObject([{ qty: 2, unitPrice: 99.5, discountPct: 0 }, { qty: 1, unitPrice: 200 }]);
    const c = (await get(`/contacts/${o.contact.id}`)).body;
    expect(c).toMatchObject({ email: 'iryna@example.com', phone: '+380501112233' });

    // the same order pushed again is not duplicated
    expect((await shop(key).post('/orders', body).expect(200)).body).toMatchObject({ created: false, orderId });
    // a repeat customer (same e-mail) is recognized
    const second = (await shop(key).post('/orders', { ...body, externalId: '1002', number: '1002', customer: { email: 'iryna@example.com' } }).expect(200)).body;
    expect((await get(`/orders/${second.orderId}`)).body.contact.id).toBe(o.contact.id);
    expect((await get(`/integrations/${id}`)).body).toMatchObject({ ordersCount: 2, lastOrderAt: expect.any(String), lastError: null });
  });

  it('refuses unknown SKUs and remembers the error', async () => {
    const res = await shop(key).post('/orders', { externalId: '1003', currency: 'UAH', items: [{ sku: 'NOPE', qty: 1, unitPrice: 1 }] }).expect(400);
    expect(res.body.error).toMatchObject({ code: 'shop_sku_unknown', details: { skus: ['NOPE'] } });
    expect((await get(`/integrations/${id}`)).body.lastError).toBe('shop_sku_unknown {"skus":["NOPE"]}');
  });

  it('a disabled integration and a rotated key stop working', async () => {
    await patch(`/integrations/${id}`, { isActive: false }).expect(200);
    expect((await shop(key).get('/ping').expect(403)).body.error.code).toBe('integration_disabled');
    await patch(`/integrations/${id}`, { isActive: true }).expect(200);
    const rotated = (await post(`/integrations/${id}/key`, {}).expect(200)).body;
    expect(rotated.apiKey).not.toBe(key);
    await shop(key).get('/ping').expect(401);
    await shop(rotated.apiKey).get('/ping').expect(200);
    key = rotated.apiKey;
  });

  it('deleting an integration keeps its orders', async () => {
    await api(app).delete(`${V}/integrations/${id}`).set(bearer(owner)).expect(204);
    await shop(key).get('/ping').expect(401);
    expect((await get(`/orders/${orderId}`).expect(200)).body).toMatchObject({ source: 'opencart', externalNumber: '1001' });
    const audit = (await get('/audit-log?entityType=integration')).body;
    expect(JSON.stringify(audit)).toContain('integration.deleted');
  });
});
