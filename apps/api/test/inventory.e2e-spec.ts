import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';
interface Variant { id: string; sku: string; price: number; costPrice?: number | null; onHand: number }
interface Product { id: string; name: string; tracking: string; variants: Variant[]; unit: { code: string } }

describe('Catalog and inventory: products, warehouses, lots and serial numbers', () => {
  let app: INestApplication;
  let owner: Session;
  let main: string;
  let second: string;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const doc = (body: Record<string, unknown>, status = 201) => post('/stock-documents', body).expect(status);

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Stock Co', name: 'Owner' });
  });
  afterAll(async () => { await app.close(); });

  it('a new organization gets units and a main warehouse', async () => {
    const units = (await get('/units').expect(200)).body;
    expect(units.map((u: { code: string }) => u.code)).toEqual(['шт', 'кг', 'г', 'л', 'м', 'м²', 'уп', 'год', 'посл']);
    const ws = (await get('/warehouses').expect(200)).body;
    expect(ws).toMatchObject([{ name: 'Основний склад', isDefault: true }]);
    main = ws[0].id;
    second = (await post('/warehouses', { name: 'Магазин' }).expect(201)).body.id;
    await post('/warehouses', { name: 'магазин' }).expect(409);
    await api(app).patch(`${V}/warehouses/${main}`).set(bearer(owner)).send({ isDefault: false }).expect(400);
  });

  let plain: Product;
  it('creates goods and services with variants, generates SKUs and keeps them unique', async () => {
    plain = (await post('/products', { name: 'Кабель ВВГ 3x2.5', variants: [{ price: '35,90', costPrice: 28 }] }).expect(201)).body;
    expect(plain.variants[0]).toMatchObject({ sku: expect.stringMatching(/^SKU-\d{6}$/), price: 35.9, costPrice: 28, onHand: 0 });
    expect(plain.unit.code).toBe('шт');
    const shirt = (await post('/products', { name: 'Футболка', variants: [{ name: 'S', sku: 'TS-S', price: 300 }, { name: 'M', sku: 'TS-M', price: 300 }] }).expect(201)).body;
    expect(shirt.variants.map((v: Variant) => v.sku)).toEqual(['TS-S', 'TS-M']);
    expect((await post('/products', { name: 'Дубль', variants: [{ sku: 'ts-s', price: 1 }] }).expect(409)).body.error.code).toBe('sku_taken');
    const svc = await post('/products', { kind: 'service', name: 'Монтаж', vatRate: 20, variants: [{ price: 500 }] }).expect(201);
    expect(svc.body).toMatchObject({ kind: 'service', vatRate: 20, tracking: 'none' });
    expect((await post('/products', { kind: 'service', name: 'Ремонт', tracking: 'serial', variants: [{ price: 1 }] }).expect(400)).body.error.code).toBe('validation_failed');
    // edit variants: change a price, add one, remove one
    const upd = await api(app).patch(`${V}/products/${shirt.id}`).set(bearer(owner))
      .send({ variants: [{ id: shirt.variants[0].id, name: 'S', sku: 'TS-S', price: 320 }, { name: 'L', sku: 'TS-L', price: 340 }] }).expect(200);
    expect(upd.body.variants.map((v: Variant) => [v.sku, v.price])).toEqual([['TS-S', 320], ['TS-L', 340]]);
    const found = (await get('/products?q=ts-l').expect(200)).body;
    expect(found.items.map((p: Product) => p.name)).toEqual(['Футболка']);
  });

  it('receives, writes off, transfers and counts goods; never goes below zero', async () => {
    const v = plain.variants[0]!.id;
    const r = (await doc({ kind: 'receipt', warehouseId: main, supplierRef: 'РН-15', lines: [{ variantId: v, qty: 100, unitCost: 27.5 }] })).body;
    expect(r).toMatchObject({ kind: 'receipt', number: 1, status: 'posted', totalQty: 100, totalCost: 2750 });
    const wo = await doc({ kind: 'write_off', warehouseId: main, lines: [{ variantId: v, qty: 101 }] }, 400);
    expect(wo.body.error).toMatchObject({ code: 'insufficient_stock', details: { line: 1, available: 100 } });
    await doc({ kind: 'write_off', warehouseId: main, comment: 'Брак', lines: [{ variantId: v, qty: 3 }] });
    await doc({ kind: 'transfer', warehouseId: main, toWarehouseId: second, lines: [{ variantId: v, qty: 20 }] });
    expect((await doc({ kind: 'write_off', warehouseId: main, lines: [{ variantId: v, qty: 1.5 }] }, 400)).body.error.code).toBe('qty_fractional');
    const cnt = (await doc({ kind: 'count', warehouseId: second, lines: [{ variantId: v, qty: 18 }] })).body;
    expect(cnt.lines[0]).toMatchObject({ qty: 18, change: -2 });
    const stock = (await get(`/products/${plain.id}/stock`).expect(200)).body;
    const at = (w: string) => stock.levels.find((l: { warehouseId: string }) => l.warehouseId === w).onHand;
    expect([at(main), at(second)]).toEqual([77, 18]);
    const p = (await get(`/products/${plain.id}`)).body;
    expect(p.variants[0]).toMatchObject({ onHand: 95, costPrice: 27.5 });
    const moves = (await get(`/stock-movements?productId=${plain.id}`)).body;
    expect(moves.items.map((m: { reason: string; qty: number }) => `${m.reason}:${m.qty}`)).toEqual(['count:-2', 'transfer_in:20', 'transfer_out:-20', 'write_off:-3', 'receipt:100']);
    // the receipt cannot be canceled while its goods are gone
    expect((await post(`/stock-documents/${r.id}/cancel`, {}).expect(400)).body.error.code).toBe('insufficient_stock');
    await api(app).delete(`${V}/products/${plain.id}`).set(bearer(owner)).expect(409);
    // low stock
    await api(app).patch(`${V}/stock-levels/${second}/${v}`).set(bearer(owner)).send({ minQty: 25 }).expect(200);
    expect((await get('/products?stock=low')).body.items.map((x: Product) => x.name)).toEqual(['Кабель ВВГ 3x2.5']);
  });

  it('tracks lots with expiry dates and takes the first-expiring lot first', async () => {
    const milk = (await post('/products', { name: 'Молоко 2,5%', tracking: 'lot', shelfLifeDays: 10, unitId: (await get('/units')).body[3].id, variants: [{ price: 42 }] }).expect(201)).body;
    const v = milk.variants[0].id;
    expect((await doc({ kind: 'receipt', warehouseId: main, lines: [{ variantId: v, qty: 10 }] }, 400)).body.error.code).toBe('lot_required');
    await doc({ kind: 'receipt', warehouseId: main, lines: [
      { variantId: v, qty: 10, lotNumber: 'L-LATE', manufacturedOn: '2026-12-05' },             // expires 12-15 from shelf life
      { variantId: v, qty: 4.5, lotNumber: 'L-EARLY', expiresOn: '2026-12-12' },
    ] });
    const wo = (await doc({ kind: 'write_off', warehouseId: main, lines: [{ variantId: v, qty: 6 }] })).body;
    expect(wo.lines[0].lots).toEqual([{ lotNumber: 'L-EARLY', expiresOn: '2026-12-12', qty: 4.5 }, { lotNumber: 'L-LATE', expiresOn: '2026-12-15', qty: 1.5 }]);
    const stock = (await get(`/products/${milk.id}/stock`)).body;
    expect(stock.lots.map((l: { lotNumber: string; onHand: number }) => [l.lotNumber, l.onHand])).toEqual([['L-LATE', 8.5]]);
    const lotId = stock.lots[0].id;
    const cnt = (await doc({ kind: 'count', warehouseId: main, lines: [{ variantId: v, lotId, qty: 8 }] })).body;
    expect(cnt.lines[0].change).toBe(-0.5);
    expect((await doc({ kind: 'transfer', warehouseId: main, toWarehouseId: second, lines: [{ variantId: v, lotId, qty: 9 }] }, 400)).body.error.code).toBe('insufficient_stock');
  });

  it('tracks serial numbers through receipt, transfer, write-off and cancellation', async () => {
    const phone = (await post('/products', { name: 'Смартфон X', tracking: 'serial', variants: [{ price: 15000 }] }).expect(201)).body;
    const v = phone.variants[0].id;
    expect((await doc({ kind: 'receipt', warehouseId: main, lines: [{ variantId: v, qty: 3, serials: ['SN1', 'SN2'] }] }, 400)).body.error.code).toBe('serials_count');
    expect((await doc({ kind: 'receipt', warehouseId: main, lines: [{ variantId: v, qty: 2, serials: ['SN1', 'sn1'] }] }, 400)).body.error.code).toBe('serial_duplicate');
    const rec = (await doc({ kind: 'receipt', warehouseId: main, lines: [{ variantId: v, qty: 3, serials: ['SN1', 'SN2', 'SN3'], unitCost: 12000 }] })).body;
    expect((await doc({ kind: 'receipt', warehouseId: main, lines: [{ variantId: v, qty: 1, serials: ['SN2'] }] }, 400)).body.error).toMatchObject({ code: 'serial_in_stock', details: { serial: 'SN2' } });
    await doc({ kind: 'transfer', warehouseId: main, toWarehouseId: second, lines: [{ variantId: v, qty: 1, serials: ['SN3'] }] });
    expect((await doc({ kind: 'write_off', warehouseId: main, lines: [{ variantId: v, qty: 1, serials: ['SN3'] }] }, 400)).body.error.code).toBe('serial_not_in_stock');
    const wo = (await doc({ kind: 'write_off', warehouseId: main, lines: [{ variantId: v, qty: 1, serials: ['SN1'] }] })).body;
    expect(wo.lines[0].serials).toEqual(['SN1']);
    let stock = (await get(`/products/${phone.id}/stock`)).body;
    expect(stock.serials.map((s: { serial: string; warehouseId: string }) => [s.serial, s.warehouseId === main ? 'main' : 'second'])).toEqual([['SN2', 'main'], ['SN3', 'second']]);
    // cancel the write-off: SN1 is back in the main warehouse
    const c = (await post(`/stock-documents/${wo.id}/cancel`, {}).expect(200)).body;
    expect(c).toMatchObject({ status: 'canceled', canceledByName: 'Owner' });
    await post(`/stock-documents/${wo.id}/cancel`, {}).expect(409);
    stock = (await get(`/products/${phone.id}/stock`)).body;
    expect(stock.serials.map((s: { serial: string }) => s.serial)).toEqual(['SN1', 'SN2', 'SN3']);
    // the receipt cannot be canceled while SN3 sits in another warehouse
    expect((await post(`/stock-documents/${rec.id}/cancel`, {}).expect(400)).body.error).toMatchObject({ code: 'serial_not_in_stock', details: { serial: 'SN3' } });
    const docs = (await get(`/stock-documents?variantId=${v}`)).body;
    expect(docs.items.map((d: { kind: string; status: string }) => `${d.kind}:${d.status}`)).toEqual(['write_off:canceled', 'transfer:posted', 'receipt:posted']);
  });

  it('employees see goods and stock but not purchase costs, and cannot post documents', async () => {
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    const emp = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    const p = (await get(`/products/${plain.id}`, emp).expect(200)).body;
    expect(p.variants[0].costPrice).toBeUndefined();
    expect(p.canSeeCost).toBe(false);
    const d = (await get('/stock-documents?kind=receipt', emp).expect(200)).body;
    expect(d.items[0].totalCost).toBeUndefined();
    await post('/stock-documents', { kind: 'receipt', warehouseId: main, lines: [{ variantId: plain.variants[0]!.id, qty: 1 }] }, emp).expect(403);
    await post('/products', { name: 'Не можна', variants: [{ price: 1 }] }, emp).expect(403);
  });
});
