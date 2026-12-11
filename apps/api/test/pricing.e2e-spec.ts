import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';

describe('Price lists and personal discounts', () => {
  let app: INestApplication;
  let owner: Session;
  let cable: string;   // base price 100, listed with tiers
  let lamp: string;    // base price 200, not listed
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object, who: Session = owner) => api(app).put(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object) => api(app).patch(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Price Co', name: 'Owner' });
    const mk = async (name: string, price: number) => (await post('/products', { kind: 'service', name, vatRate: 20, variants: [{ price }] }).expect(201)).body.variants[0].id as string;
    cable = await mk('Кабель', 100);
    lamp = await mk('Лампа', 200);
  });
  afterAll(async () => { await app.close(); });

  let listId: string;
  it('creates a price list with quantity tiers and a general percent', async () => {
    const pl = (await post('/price-lists', { name: 'Опт', baseDiscountPct: '10' }).expect(201)).body;
    expect(pl).toMatchObject({ name: 'Опт', currency: 'UAH', baseDiscountPct: 10, isActive: true, items: [] });
    listId = pl.id;
    await post('/price-lists', { name: 'опт' }).expect(409);
    await post('/price-lists', { name: 'X', validFrom: '2027-01-02', validTo: '2027-01-01' }).expect(400);
    const dup = await put(`/price-lists/${listId}/items`, { items: [{ variantId: cable, minQty: 1, price: 90 }, { variantId: cable, minQty: 1, price: 80 }] }).expect(400);
    expect(dup.body.error.details[0].message).toBe('price_tier_duplicate');
    const saved = (await put(`/price-lists/${listId}/items`, { items: [{ variantId: cable, price: '90' }, { variantId: cable, minQty: 10, price: '80,50' }] }).expect(200)).body;
    expect(saved.items).toMatchObject([{ productName: 'Кабель', minQty: 1, price: 90, basePrice: 100 }, { minQty: 10, price: 80.5 }]);
    expect((await get('/price-lists')).body).toMatchObject([{ name: 'Опт', itemCount: 2, companyCount: 0 }]);
  });

  it('prices orders for a company: tier by quantity, general percent, personal discount', async () => {
    const plain = (await post('/companies', { name: 'Роздріб' }).expect(201)).body.id;
    await post('/companies', { name: 'Bad', priceListId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    const dealer = (await post('/companies', { name: 'Дилер', priceListId: listId, defaultDiscountPct: '5' }).expect(201)).body;
    expect(dealer).toMatchObject({ priceList: { id: listId, name: 'Опт' }, defaultDiscountPct: 5 });

    const q = (await post('/prices/quote', { companyId: dealer.id, items: [{ variantId: cable, qty: 3 }, { variantId: cable, qty: 12 }, { variantId: lamp, qty: 1 }] }).expect(200)).body;
    expect(q).toMatchObject([
      { unitPrice: 90, basePrice: 100, discountPct: 5, source: 'list', minQty: 1, priceList: { name: 'Опт' } },
      { unitPrice: 80.5, source: 'list', minQty: 10 },
      { unitPrice: 180, source: 'adjusted', minQty: null },
    ]);
    expect((await post('/prices/quote', { companyId: plain, items: [{ variantId: cable }] }).expect(200)).body[0]).toMatchObject({ unitPrice: 100, discountPct: 0, source: 'base', priceList: null });

    const o = (await post('/orders', { companyId: dealer.id, items: [{ variantId: cable, qty: 10 }, { variantId: lamp, qty: 1, unitPrice: 150, discountPct: 0 }] }).expect(201)).body;
    expect(o.items).toMatchObject([{ unitPrice: 80.5, discountPct: 5, lineTotal: 764.75 }, { unitPrice: 150, discountPct: 0, lineTotal: 150 }]);
    // a price list in another currency or out of its dates does not apply
    await patch(`/price-lists/${listId}`, { validTo: '2020-01-01', validFrom: null }).expect(200);
    expect((await post('/prices/quote', { companyId: dealer.id, items: [{ variantId: cable }] })).body[0]).toMatchObject({ unitPrice: 100, discountPct: 5, source: 'base' });
    await patch(`/price-lists/${listId}`, { validTo: null }).expect(200);
    expect((await post('/prices/quote', { companyId: dealer.id, currency: 'EUR', items: [{ variantId: cable }] })).body[0]).toMatchObject({ unitPrice: 100, source: 'base' });
  });

  it('employees see price lists but only administrators change them; deleting unlinks companies', async () => {
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    const emp = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    await get('/price-lists', emp).expect(200);
    await post('/price-lists', { name: 'Мій' }, emp).expect(403);
    await put(`/price-lists/${listId}/items`, { items: [] }, emp).expect(403);
    await post('/prices/quote', { items: [{ variantId: cable }] }, emp).expect(200);
    await api(app).delete(`${V}/price-lists/${listId}`).set(bearer(owner)).expect(204);
    const companies = (await get('/companies?q=Дилер')).body.items;
    expect((await get(`/companies/${companies[0].id}`)).body).toMatchObject({ priceListId: null, priceList: null, defaultDiscountPct: 5 });
  });
});
