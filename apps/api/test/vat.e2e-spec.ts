import { INestApplication } from '@nestjs/common';
import type { Client } from 'pg';
import { registrationDeadline } from '@crm/shared';
import { api, bearer, bootApp, dbAs, register, Session } from './helpers';

const V = '/api/v1';
interface TaxInvoice {
  id: string; kind: string; number: number; issueDate: string; firstEvent: string; status: string; total: number; baseAmount: number; vatAmount: number;
  buyer: { name: string; vatNumber: string; nonPayer: boolean }; order: { number: number } | null; correctsId: string | null; deadline: string;
  lines: { name: string; uktzed: string | null; qty: number; price: number; base: number; vatRate: number | null; vat: number }[];
}

describe('ПДВ: tax invoices by the first event, adjustments, registration', () => {
  let app: INestApplication;
  let db: Client;
  let owner: Session;
  let le: string;
  let payer: string;
  let retail: string;
  let goods: string;
  let service: string;
  const post = (path: string, body: object) => api(app).post(`${V}${path}`).set(bearer(owner)).send(body);
  const put = (path: string, body: object) => api(app).put(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string) => api(app).get(`${V}${path}`).set(bearer(owner));
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
  const month = today.slice(0, 7);
  const register_ = async () => (await get(`/accounting/tax-invoices?legalEntityId=${le}&month=${month}`).expect(200)).body as { items: TaxInvoice[]; summary: Record<string, unknown> };
  const order = async (companyId: string) => (await post('/orders', { companyId, items: [{ variantId: goods, qty: 2 }, { variantId: service, qty: 1 }] }).expect(201)).body as { id: string; number: number; items: { id: string }[] };

  beforeAll(async () => {
    app = await bootApp();
    db = await dbAs('owner');
    owner = await register(app, { org: 'VAT Co', name: 'Owner' });
    le = (await post('/legal-entities', { name: 'ТОВ «Платник»', taxId: '14360570', vatPayer: true, vatNumber: '143605726543', isDefault: true }).expect(201)).body.id;
    payer = (await post('/companies', { name: 'Покупець', legalName: 'ТОВ «Покупець»', vatNumber: '123456789012' }).expect(201)).body.id;
    retail = (await post('/companies', { name: 'Роздріб' }).expect(201)).body.id;
    goods = (await post('/products', { name: 'Кабель', vatRate: 20, uktzed: '8544 49 95', variants: [{ price: 120 }] }).expect(201)).body.variants[0].id;
    service = (await post('/products', { kind: 'service', name: 'Монтаж', vatRate: 20, uktzed: '43.21', variants: [{ price: 600 }] }).expect(201)).body.variants[0].id;
    const wh = (await get('/warehouses')).body[0].id;
    await post('/stock-documents', { kind: 'receipt', warehouseId: wh, lines: [{ variantId: goods, qty: 20 }] }).expect(201);
  });
  afterAll(async () => { await db.end(); await app.close(); });

  it('validates the codes; only a VAT payer turns tax invoices on', async () => {
    expect((await post('/products', { name: 'Товар', uktzed: '12a', variants: [{ price: 1 }] }).expect(400)).body.error.details[0].message).toBe('uktzed_invalid');
    expect((await post('/companies', { name: 'Компанія', vatNumber: '123' }).expect(400)).body.error.details[0].message).toBe('vat_number_invalid');
    const other = (await post('/legal-entities', { name: 'ФОП Іваненко', kind: 'fop' }).expect(201)).body.id;
    expect((await put(`/accounting/entities/${other}/vat`, { isEnabled: true, startDate: `${month}-01` }).expect(400)).body.error.code).toBe('not_vat_payer');
    expect((await get(`/accounting/entities/${le}/vat`).expect(200)).body).toMatchObject({ vatPayer: true, isEnabled: false });
  });

  let a: { id: string; number: number; items: { id: string }[] };
  it('issues tax invoices for earlier shipments on demand', async () => {
    a = await order(payer);
    await post(`/orders/${a.id}/ship`, {}).expect(200);
    expect((await register_()).items).toEqual([]);
    await put(`/accounting/entities/${le}/vat`, { isEnabled: true, startDate: `${month}-01` }).expect(200);
    expect((await post(`/accounting/entities/${le}/vat/sync`, {}).expect(201)).body).toEqual({ created: 1 });
    expect((await post(`/accounting/entities/${le}/vat/sync`, {}).expect(201)).body).toEqual({ created: 0 });
    const [ti] = (await register_()).items;
    expect(ti).toMatchObject({
      kind: 'tax_invoice', number: 1, issueDate: today, firstEvent: 'shipment', status: 'draft', total: 840, baseAmount: 700, vatAmount: 140,
      buyer: { name: 'ТОВ «Покупець»', vatNumber: '123456789012', nonPayer: false }, order: { number: a.number }, deadline: registrationDeadline(today),
    });
    expect(ti!.lines).toEqual([
      { name: 'Кабель', uktzed: '85444995', unit: 'шт', qty: 2, price: 100, base: 200, vatRate: 20, vat: 40 },
      { name: 'Монтаж', uktzed: '43.21', unit: 'шт', qty: 1, price: 500, base: 500, vatRate: 20, vat: 100 },
    ]);
    // payment after the shipment is not a new event
    const inv = (await post('/invoices', { orderId: a.id }).expect(201)).body;
    await post('/payments', { invoiceId: inv.id, method: 'bank_transfer', amount: 840 }).expect(201);
    expect((await register_()).items).toHaveLength(1);
  });

  it('prepayment first: a tax invoice for the payment, then one for the rest at shipment', async () => {
    const b = await order(payer);
    const inv = (await post('/invoices', { orderId: b.id }).expect(201)).body;
    await post('/payments', { invoiceId: inv.id, method: 'bank_transfer', amount: 300 }).expect(201);
    await post(`/orders/${b.id}/ship`, {}).expect(200);
    const items = (await register_()).items.filter((x) => x.order?.number === b.number);
    expect(items.map((x) => [x.number, x.firstEvent, x.total, x.baseAmount, x.vatAmount])).toEqual([[2, 'payment', 300, 250, 50], [3, 'shipment', 540, 450, 90]]);
    expect(items[0]!.lines).toEqual([{ name: `Попередня оплата за замовленням № ${b.number}`, uktzed: null, unit: 'послуга', qty: 1, price: 250, base: 250, vatRate: 20, vat: 50 }]);
  });

  it('a customer return makes an adjustment; a buyer without ІПН gets a tax invoice for a non-payer', async () => {
    await post(`/orders/${a.id}/returns`, { items: [{ itemId: a.items[0]!.id, qty: 1 }] }).expect(201);
    const c = (await post('/orders', { companyId: retail, items: [{ variantId: service, qty: 1 }] }).expect(201)).body;
    await post(`/orders/${c.id}/ship`, {}).expect(200);
    const { items, summary } = await register_();
    const first = items.find((x) => x.number === 1 && x.kind === 'tax_invoice')!;
    expect(items.find((x) => x.kind === 'adjustment')).toMatchObject({
      number: 1, firstEvent: 'return', total: -120, baseAmount: -100, vatAmount: -20, correctsId: first.id,
      lines: [{ name: 'Кабель', qty: -1, price: 100, base: -100, vat: -20 }],
    });
    expect(items.at(-1)).toMatchObject({ number: 4, buyer: { name: 'Неплатник', vatNumber: '100000000000', nonPayer: true }, total: 600, vatAmount: 100 });
    expect(summary).toEqual({
      invoices: { count: 4, base: 1900, vat: 380 }, adjustments: { count: 1, base: -100, vat: -20 }, liabilities: 360, unregistered: 5,
    });
  });

  it('records the registration in ЄРПН; drafts can be canceled; registered ones are final', async () => {
    const { items } = await register_();
    const first = items.find((x) => x.number === 1 && x.kind === 'tax_invoice')!;
    const nonPayer = items.find((x) => x.buyer.nonPayer)!;
    expect((await post(`/accounting/tax-invoices/${first.id}/cancel`, { reason: 'x' }).expect(409)).body.error.code).toBe('tax_invoice_has_adjustments');
    await post(`/accounting/tax-invoices/${first.id}/register`, { registrationNo: '9123456789', registeredOn: '2000-01-01' }).expect(400);
    const reg = (await post(`/accounting/tax-invoices/${first.id}/register`, { registrationNo: '9123456789', registeredOn: today }).expect(201)).body;
    expect(reg).toMatchObject({ status: 'registered', registrationNo: '9123456789', seller: { name: 'ТОВ «Платник»', vatNumber: '143605726543' } });
    expect((await post(`/accounting/tax-invoices/${first.id}/register`, { registrationNo: '1', registeredOn: today }).expect(409)).body.error.code).toBe('tax_invoice_registered');
    await expect(db.query('update app.tax_invoices set total = 1 where id = $1', [first.id])).rejects.toThrow(/registered/);
    await expect(db.query('update app.tax_invoices set lines = $2 where id = $1', [nonPayer.id, '[]'])).rejects.toThrow(/immutable/);
    expect((await post(`/accounting/tax-invoices/${nonPayer.id}/cancel`, { reason: 'Помилка' }).expect(201)).body).toMatchObject({ status: 'canceled', cancelReason: 'Помилка' });
    expect((await register_()).summary).toMatchObject({ liabilities: 260, unregistered: 3 });
    expect((await get('/accounting/tax-invoices/due').expect(200)).body.map((x: TaxInvoice) => x.status)).toEqual(
      registrationDeadline(today) <= new Date(Date.now() + 3 * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' }) ? ['draft', 'draft', 'draft'] : [],
    );
  });
});
