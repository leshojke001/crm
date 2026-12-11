import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';
interface Line { variantId: string; unitPrice: number | null; priceSource: string; discountPct: number; discountSource: string; ruleName: string | null }

describe('B2B pricing: price lists, wholesale tiers, personal discounts, discount rules', () => {
  let app: INestApplication;
  let owner: Session;
  let employee: Session;
  let cable: string;      // retail 100, cost 60, category Cables
  let cableProduct: string;
  let lamp: string;       // retail 200, cost 150, category Light
  let usb: string;        // retail 50, subcategory of Cables
  let cables: string;
  let usbCat: string;
  let opt: string;        // price list "Опт"
  let buyer: string;      // company with the list
  let other: string;      // company without terms
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object, who: Session = owner) => api(app).put(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object, who: Session = owner) => api(app).patch(`${V}${path}`).set(bearer(who)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const resolve = async (companyId: string | null, items: [string, number][]) =>
    (await post('/pricing/resolve', { companyId, items: items.map(([variantId, qty]) => ({ variantId, qty })) }).expect(200)).body as { currency: string; priceList: { name: string } | null; items: Line[] };

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Pricing Co', name: 'Owner' });
    const roles = (await get('/roles').expect(200)).body as { id: string; systemKey: string | null }[];
    employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    cables = (await post('/product-categories', { name: 'Кабелі' }).expect(201)).body.id;
    usbCat = (await post('/product-categories', { name: 'USB', parentId: cables }).expect(201)).body.id;
    const light = (await post('/product-categories', { name: 'Світло' }).expect(201)).body.id;
    const c = (await post('/products', { name: 'Кабель ВВГ', categoryId: cables, vatRate: 20, variants: [{ sku: 'CAB-1', price: 100, costPrice: 60 }] }).expect(201)).body;
    cable = c.variants[0].id; cableProduct = c.id;
    lamp = (await post('/products', { name: 'Лампа', categoryId: light, variants: [{ sku: 'LMP-1', price: 200, costPrice: 150 }] }).expect(201)).body.variants[0].id;
    usb = (await post('/products', { name: 'USB-кабель', categoryId: usbCat, variants: [{ sku: 'USB-1', price: 50 }] }).expect(201)).body.variants[0].id;
    buyer = (await post('/companies', { name: 'ТОВ Оптовик' }).expect(201)).body.id;
    other = (await post('/companies', { name: 'ТОВ Роздріб' }).expect(201)).body.id;
  });
  afterAll(async () => { await app.close(); });

  it('creates price lists; names are unique; only managers of pricing may change them', async () => {
    const l = (await post('/price-lists', { name: 'Опт', adjustPct: '-10' }).expect(201)).body;
    expect(l).toMatchObject({ name: 'Опт', currency: 'UAH', baseKind: 'price', adjustPct: -10, isActive: true, itemCount: 0, companies: [] });
    opt = l.id;
    expect((await post('/price-lists', { name: 'опт' }).expect(409)).body.error.code).toBe('price_list_name_taken');
    expect((await post('/price-lists', { name: 'X', adjustPct: 2000 }).expect(400)).body.error.code).toBe('validation_failed');
    await post('/price-lists', { name: 'Дилер' }, employee).expect(403);
    // employees can see price lists
    expect((await get('/price-lists', employee).expect(200)).body.map((x: { name: string }) => x.name)).toEqual(['Опт']);
  });

  it('saves prices with wholesale tiers by variant or SKU and reports unknown SKUs', async () => {
    const r = (await put(`/price-lists/${opt}/items`, { items: [
      { variantId: cable, price: 90 },
      { sku: 'cab-1', minQty: 10, price: '80' },
      { sku: 'CAB-1', minQty: 100, price: 70 },
      { sku: 'NOPE', price: 1 },
    ] }).expect(200)).body;
    expect(r).toEqual({ saved: 3, removed: 0, unknown: [{ row: 4, sku: 'NOPE' }] });
    const items = (await get(`/price-lists/${opt}/items`).expect(200)).body;
    expect(items.total).toBe(1);
    expect(items.items[0]).toMatchObject({ sku: 'CAB-1', basePrice: 100, tiers: [{ minQty: 1, price: 90 }, { minQty: 10, price: 80 }, { minQty: 100, price: 70 }] });
    expect(items.items[0]).toHaveProperty('costPrice', 60);   // the owner sees purchase prices
    expect((await get(`/price-lists/${opt}/items`, employee).expect(200)).body.items[0]).not.toHaveProperty('costPrice');
    // update one tier, delete another
    await put(`/price-lists/${opt}/items`, { items: [{ variantId: cable, minQty: 10, price: 82 }] }).expect(200);
    await api(app).delete(`${V}/price-lists/${opt}/items?variantId=${cable}&minQty=100`).set(bearer(owner)).expect(204);
    expect((await get(`/price-lists/${opt}/items?q=ввг`).expect(200)).body.items[0].tiers).toEqual([{ minQty: 1, price: 90 }, { minQty: 10, price: 82 }]);
  });

  it('resolves prices: retail without terms, list tiers by quantity, the list rule for unlisted goods', async () => {
    const retail = await resolve(other, [[cable, 5], [lamp, 1]]);
    expect(retail.priceList).toBeNull();
    expect(retail.items.map((l) => [l.unitPrice, l.priceSource, l.discountPct])).toEqual([[100, 'base', 0], [200, 'base', 0]]);
    // only pricing managers set terms
    await patch(`/companies/${buyer}/terms`, { priceListId: opt }, employee).expect(403);
    const terms = (await patch(`/companies/${buyer}/terms`, { priceListId: opt }).expect(200)).body;
    expect(terms).toMatchObject({ priceList: { name: 'Опт' }, discountPct: 0, rules: [] });
    const r = await resolve(buyer, [[cable, 1], [cable, 9], [cable, 10], [cable, 500], [lamp, 1]]);
    expect(r.priceList).toMatchObject({ name: 'Опт' });
    expect(r.items.map((l) => [l.unitPrice, l.priceSource])).toEqual([[90, 'list'], [90, 'list'], [82, 'list'], [82, 'list'], [180, 'list_rule']]);
    // a markup over the purchase price
    await patch(`/price-lists/${opt}`, { baseKind: 'cost', adjustPct: 20 }).expect(200);
    expect((await resolve(buyer, [[lamp, 1], [usb, 1]])).items.map((l) => [l.unitPrice, l.priceSource])).toEqual([[180, 'list_rule'], [50, 'base']]); // usb has no cost price
    await patch(`/price-lists/${opt}`, { baseKind: 'price', adjustPct: -10 }).expect(200);
  });

  it('applies the best discount: personal, or a rule for a category (with subcategories), a product, a quantity or dates', async () => {
    await patch(`/companies/${buyer}/terms`, { discountPct: '3' }).expect(200);
    await post('/discount-rules', { name: 'Кабелі -5%', categoryId: cables, discountPct: 5 }).expect(201);
    await post('/discount-rules', { name: 'Оптовику лампи', companyId: buyer, productId: (await get(`/products?q=лампа`)).body.items[0].id, discountPct: 12, minQty: 5 }).expect(201);
    await post('/discount-rules', { name: 'Минула акція', discountPct: 50, validFrom: '2020-01-01', validTo: '2020-12-31' }).expect(201);
    await post('/discount-rules', { name: 'Вимкнена', discountPct: 40, isActive: false }).expect(201);
    expect((await post('/discount-rules', { name: 'X', categoryId: cables, productId: cableProduct, discountPct: 1 }).expect(400)).body.error.code).toBe('validation_failed');
    await post('/discount-rules', { name: 'Y', discountPct: 1 }, employee).expect(403);

    const r = await resolve(buyer, [[cable, 1], [usb, 1], [lamp, 1], [lamp, 5]]);
    expect(r.items.map((l) => [l.discountPct, l.discountSource, l.ruleName])).toEqual([
      [5, 'rule', 'Кабелі -5%'], [5, 'rule', 'Кабелі -5%'], [3, 'personal', null], [12, 'rule', 'Оптовику лампи'],
    ]);
    // the company rule does not apply to other customers; the general one does
    expect((await resolve(other, [[lamp, 5], [usb, 1]])).items.map((l) => l.discountPct)).toEqual([0, 5]);
    const terms = (await get(`/companies/${buyer}/terms`, employee).expect(200)).body;
    expect(terms.rules.map((x: { name: string }) => x.name)).toEqual(['Оптовику лампи']);
    const all = (await get('/discount-rules').expect(200)).body as { name: string; inEffect: boolean }[];
    expect(all.find((x) => x.name === 'Минула акція')!.inEffect).toBe(false);
    expect((await get('/discount-rules?companyId=none&active=true').expect(200)).body.map((x: { name: string }) => x.name)).toEqual(['Кабелі -5%', 'Минула акція']);
  });

  it('orders take the customer price and discount by default; explicit values win; prices in another currency must be entered', async () => {
    const o = (await post('/orders', { companyId: buyer, items: [
      { variantId: cable, qty: 10 }, { variantId: lamp, qty: 1 }, { variantId: usb, qty: 2, unitPrice: 45, discountPct: 0 },
    ] }, employee).expect(201)).body;
    expect(o.currency).toBe('UAH');
    expect(o.items.map((i: { unitPrice: number; discountPct: number }) => [i.unitPrice, i.discountPct])).toEqual([[82, 5], [180, 3], [45, 0]]);
    expect(o.total).toBe(779 + 174.6 + 90);
    // a EUR price list: its currency becomes the order default; goods without a EUR price need a price
    const eur = (await post('/price-lists', { name: 'Експорт', currency: 'EUR' }).expect(201)).body.id;
    await put(`/price-lists/${eur}/items`, { items: [{ variantId: cable, price: '2.5' }] }).expect(200);
    await patch(`/companies/${other}/terms`, { priceListId: eur }).expect(200);
    const bad = await post('/orders', { companyId: other, items: [{ variantId: cable, qty: 1 }, { variantId: lamp, qty: 1 }] }).expect(400);
    expect(bad.body.error).toMatchObject({ code: 'price_missing', details: { line: 2, currency: 'EUR' } });
    const e = (await post('/orders', { companyId: other, items: [{ variantId: cable, qty: 2 }, { variantId: lamp, qty: 1, unitPrice: 6 }] }).expect(201)).body;
    expect(e).toMatchObject({ currency: 'EUR', total: 10.75 });   // 2 × 2.5 − 5 % (the cables rule is for everybody) + 6
  });

  it('builds a price sheet for a customer and for a list; deleting a list returns customers to retail prices', async () => {
    const s = (await get(`/pricing/sheet?companyId=${buyer}`).expect(200)).body;
    expect(s.currency).toBe('UAH');
    const cab = s.rows.find((x: { sku: string }) => x.sku === 'CAB-1');
    expect(cab).toMatchObject({ price: 90, discountPct: 5, finalPrice: 85.5, tiers: [{ minQty: 10, price: 82 }] });
    const ls = (await get(`/pricing/sheet?priceListId=${opt}&categoryId=${cables}`).expect(200)).body;
    expect(ls.rows.map((x: { sku: string; finalPrice: number }) => [x.sku, x.finalPrice])).toEqual([['USB-1', 45], ['CAB-1', 90]]);
    expect((await get('/price-lists').expect(200)).body.find((x: { name: string }) => x.name === 'Опт')).toMatchObject({ itemCount: 1, companyCount: 1 });
    await api(app).delete(`${V}/price-lists/${opt}`).set(bearer(owner)).expect(204);
    const t = (await get(`/companies/${buyer}/terms`).expect(200)).body;
    expect(t.priceList).toBeNull();
    expect((await resolve(buyer, [[cable, 10]])).items[0]).toMatchObject({ unitPrice: 100, priceSource: 'base', discountPct: 5 });
    const log = (await get('/audit-log?limit=100').expect(200)).body.items.map((x: { action: string }) => x.action);
    expect(log).toEqual(expect.arrayContaining(['price_list.created', 'price_list.items_saved', 'company.terms_updated', 'discount_rule.created', 'price_list.deleted']));
  });

  it('a full re-import replaces the list content', async () => {
    const l = (await post('/price-lists', { name: 'Дилер' }).expect(201)).body.id;
    await put(`/price-lists/${l}/items`, { items: [{ variantId: cable, price: 95 }, { variantId: lamp, price: 190 }] }).expect(200);
    const r = (await put(`/price-lists/${l}/items`, { replace: true, items: [{ sku: 'LMP-1', price: 185 }, { sku: 'USB-1', price: 40 }] }).expect(200)).body;
    expect(r).toMatchObject({ saved: 2, removed: 1 });
    expect((await get(`/price-lists/${l}/items`).expect(200)).body.items.map((x: { sku: string; tiers: { price: number }[] }) => [x.sku, x.tiers[0]!.price])).toEqual([['USB-1', 40], ['LMP-1', 185]]);
  });
});
