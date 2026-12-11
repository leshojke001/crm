import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import type { Client } from 'pg';
import { ShippingService } from '../src/modules/shipping/shipping.service';
import { addMember, api, bearer, bootApp, dbAs, register, Session } from './helpers';

const V = '/api/v1';
type Call = { apiKey: string; modelName: string; calledMethod: string; methodProperties: Record<string, unknown> };

/** A stand-in for api.novaposhta.ua that answers the way its documentation describes. */
function fakeNovaPoshta() {
  const calls: Call[] = [];
  const docs: { ref: string; number: string; status: number; deleted?: boolean }[] = [];
  const ok = (data: unknown[]) => ({ success: true, data, errors: [], warnings: [], info: [], messageCodes: [], errorCodes: [], warningCodes: [], infoCodes: [] });
  const fail = (e: string) => ({ success: false, data: [], errors: [e], errorCodes: ['20000100013'] });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const c = JSON.parse(body) as Call;
      calls.push(c);
      const send = (b: object) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(b));
      if (c.apiKey !== 'np-key') return send(fail('API key expired'));
      const p = c.methodProperties;
      switch (`${c.modelName}.${c.calledMethod}`) {
        case 'Counterparty.getCounterparties': return send(ok([{ Ref: 'sender-1', Description: 'ФОП Продавець' }]));
        case 'Counterparty.getCounterpartyContactPersons': return send(ok([{ Ref: 'contact-1', Description: 'Продавець Петро', Phones: '0671234567' }]));
        case 'Address.getCities': return send(ok([{ Ref: 'city-kyiv', Description: 'Київ', AreaDescription: 'Київська', SettlementTypeDescription: 'місто' }]));
        case 'Address.getWarehouses': return send(ok([
          { Ref: 'wh-1', Description: 'Відділення №1: вул. Пирогівський шлях, 135', Number: '1', CategoryOfWarehouse: 'Branch' },
          { Ref: 'pm-1', Description: 'Поштомат №2001', Number: '2001', CategoryOfWarehouse: 'Postomat' },
        ]));
        case 'Counterparty.save': return send(ok([{ Ref: 'rcpt-1', Description: `${String(p.LastName)} ${String(p.FirstName)}`, ContactPerson: { data: [{ Ref: 'rcpt-contact-1' }] } }]));
        case 'InternetDocument.save': {
          if (!p.Sender || !p.Recipient || !p.CitySender || !p.SenderAddress || !p.RecipientAddress || !/^\d{2}\.\d{2}\.\d{4}$/.test(String(p.DateTime))) return send(fail('Missing fields'));
          if (p.ServiceType === 'WarehousePostomat' && !Array.isArray(p.OptionsSeat)) return send(fail('OptionsSeat is required'));
          const d = { ref: `doc-${docs.length + 1}`, number: `204500000${String(docs.length + 1).padStart(5, '0')}`, status: 1 };
          docs.push(d);
          return send(ok([{ Ref: d.ref, IntDocNumber: d.number, CostOnSite: 95, EstimatedDeliveryDate: '20.12.2026', TypeDocument: 'InternetDocument' }]));
        }
        case 'InternetDocument.delete': {
          const d = docs.find((x) => x.ref === p.DocumentRefs);
          if (!d) return send(fail('Document not found'));
          d.deleted = true;
          return send(ok([{ Ref: d.ref }]));
        }
        case 'TrackingDocument.getStatusDocuments': {
          const list = (p.Documents as { DocumentNumber: string }[]).map((x) => {
            const d = docs.find((y) => y.number === x.DocumentNumber);
            const code = d?.status ?? 3;
            const text = { 1: 'Відправник самостійно створив цю накладну', 5: 'Відправлення прямує до міста Київ', 7: 'Прибув на відділення', 9: 'Відправлення отримано', 3: 'Номер не знайдено' }[code];
            return { Number: x.DocumentNumber, StatusCode: String(code), Status: text, ScheduledDeliveryDate: '21.12.2026 18:00:00', RecipientDateTime: code === 9 ? '21.12.2026 14:05:00' : '', DocumentCost: '95' };
          });
          return send(ok(list));
        }
        default: return send(fail(`Unknown method ${c.modelName}.${c.calledMethod}`));
      }
    });
  });
  return { server, calls, docs };
}

describe('Delivery notes (Nova Poshta)', () => {
  let app: INestApplication;
  let owner: Session;
  let other: Session;
  let employee: Session;
  let db: Client;
  let orderId: string;
  const np = fakeNovaPoshta();
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object) => api(app).put(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const ttn = { lastName: 'Шевченко', firstName: 'Тарас', phone: '+38 (050) 111-22-33', city: { ref: 'city-kyiv', name: 'Київ' },
    warehouse: { ref: 'wh-1', name: 'Відділення №1' }, payer: 'recipient', weight: 1.5, description: 'Товари', codAmount: 500 };

  beforeAll(async () => {
    await new Promise<void>((r) => np.server.listen(0, '127.0.0.1', r));
    process.env.NOVAPOSHTA_API_URL = `http://127.0.0.1:${(np.server.address() as AddressInfo).port}/v2.0/json/`;
    app = await bootApp();
    db = await dbAs('owner');
    owner = await register(app, { org: 'Ship Co', name: 'Owner' });
    other = await register(app, { org: 'Other Co', name: 'Other' });
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    const variant = (await post('/products', { kind: 'service', name: 'Послуга', variants: [{ price: 750 }] }).expect(201)).body.variants[0].id;
    orderId = (await post('/orders', { items: [{ variantId: variant, qty: 2 }] }).expect(201)).body.id;
  });
  afterAll(async () => {
    await db.end();
    await app.close();
    np.server.close();
    delete process.env.NOVAPOSHTA_API_URL;
  });

  it('connects the account: checks the key, takes the sender; the key is never returned', async () => {
    await put('/shipping-carriers', { kind: 'novaposhta' }).expect(400);
    expect((await put('/shipping-carriers', { kind: 'novaposhta', apiKey: 'wrong' }).expect(400)).body.error.code).toBe('carrier_key_invalid');
    const c = (await put('/shipping-carriers', { kind: 'novaposhta', apiKey: 'np-key' }).expect(200)).body;
    expect(c).toMatchObject({ kind: 'novaposhta', isActive: true, ready: false, sender: { ref: 'sender-1', contactRef: 'contact-1', phone: '380671234567' } });
    expect(JSON.stringify(c)).not.toContain('np-key');
    // not ready without the branch the parcels are handed in at
    expect((await post(`/orders/${orderId}/shipments`, ttn).expect(400)).body.error.code).toBe('carrier_not_configured');
    expect((await get('/shipping/novaposhta/cities?q=Ки')).body[0]).toMatchObject({ ref: 'city-kyiv', name: 'Київ' });
    const wh = (await get('/shipping/novaposhta/warehouses?cityRef=city-kyiv')).body;
    expect(wh.map((w: { postomat: boolean }) => w.postomat)).toEqual([false, true]);
    const ready = (await put('/shipping-carriers', { kind: 'novaposhta', city: { ref: 'city-kyiv', name: 'Київ' }, warehouse: { ref: 'wh-1', name: 'Відділення №1' }, defaultWeight: 1 }).expect(200)).body;
    expect(ready).toMatchObject({ ready: true, defaultWeight: 1, defaultPayer: 'recipient' });
    const { rows } = await db.query('select secret_enc from app.shipping_carriers');
    expect(Buffer.from(rows[0].secret_enc).toString('utf8')).not.toContain('np-key');

    await get('/shipping-carriers', employee).expect(403);
    expect((await get('/shipping-carriers/available', employee)).body).toEqual([{ kind: 'novaposhta', defaultPayer: 'recipient', defaultDescription: null, defaultWeight: 1 }]);
    expect((await get('/shipping-carriers', other)).body).toEqual([]);
    expect((await get('/shipping/novaposhta/cities?q=Ки', other).expect(400)).body.error.code).toBe('carrier_not_connected');
  });

  let shipmentId: string;
  it('makes a delivery note for an order (employees can) with cash on delivery', async () => {
    expect((await post(`/orders/${orderId}/shipments`, { ...ttn, phone: '12345' }, employee).expect(400)).body.error.code).toBe('validation_failed');
    expect((await post(`/orders/${orderId}/shipments`, { ...ttn, warehouse: { ref: 'pm-1', name: 'Поштомат', postomat: true } }, employee).expect(400)).body.error.code).toBe('validation_failed');
    const s = (await post(`/orders/${orderId}/shipments`, ttn, employee).expect(201)).body;
    expect(s).toMatchObject({ carrier: 'novaposhta', number: '20450000000001', status: 'created', declaredValue: 1500, codAmount: 500, deliveryCost: 95, estimatedDelivery: '2026-12-20',
      recipient: { phone: '380501112233', lastName: 'Шевченко' } });
    expect(s.trackingUrl).toBe('https://novaposhta.ua/tracking/?cargo_number=20450000000001');
    shipmentId = s.id;
    const sent = np.calls.find((c) => c.calledMethod === 'save' && c.modelName === 'InternetDocument')!.methodProperties;
    expect(sent).toMatchObject({ PayerType: 'Recipient', ServiceType: 'WarehouseWarehouse', Sender: 'sender-1', ContactSender: 'contact-1', SendersPhone: '380671234567',
      CitySender: 'city-kyiv', SenderAddress: 'wh-1', Recipient: 'rcpt-1', ContactRecipient: 'rcpt-contact-1', RecipientsPhone: '380501112233', Cost: '1500',
      BackwardDeliveryData: [{ PayerType: 'Recipient', CargoType: 'Money', RedeliveryString: '500' }] });
    // a parcel locker needs the parcel size
    const pm = (await post(`/orders/${orderId}/shipments`, { ...ttn, codAmount: undefined, warehouse: { ref: 'pm-1', name: 'Поштомат', postomat: true }, length: 30, width: 20, height: 10 }).expect(201)).body;
    expect(np.calls.at(-1)!.methodProperties).toMatchObject({ ServiceType: 'WarehousePostomat', OptionsSeat: [{ volumetricLength: '30' }] });
    expect((await get(`/orders/${orderId}/shipments`)).body.map((x: { id: string }) => x.id)).toEqual([pm.id, shipmentId]);
    await get(`/orders/${orderId}/shipments`, other).expect(404);
    await get(`/shipments/${shipmentId}`, other).expect(404);
    // cancel the second one: deleted at the carrier too
    expect((await post(`/shipments/${pm.id}/cancel`, {}).expect(201)).body.status).toBe('canceled');
    expect(np.docs[1]!.deleted).toBe(true);
    await post(`/shipments/${pm.id}/cancel`, {}).expect(409);
    const audit = (await get('/audit-log')).body.items.map((e: { action: string }) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['shipment.created', 'shipment.canceled', 'shipping_carrier.saved']));
  });

  it('follows the status: refresh now, and the worker for parcels on the way', async () => {
    np.docs[0]!.status = 5;
    expect((await post(`/shipments/${shipmentId}/refresh`, {}).expect(201)).body).toMatchObject({ status: 'in_transit', statusText: 'Відправлення прямує до міста Київ', estimatedDelivery: '2026-12-21' });
    await post(`/shipments/${shipmentId}/cancel`, {}).expect(409); // already on the way

    np.docs[0]!.status = 9;
    await db.query('update platform.shipment_tracking set due_at = now() where shipment_id = $1', [shipmentId]);
    expect(await app.get(ShippingService).trackDue()).toBe(1);
    const s = (await get(`/shipments/${shipmentId}`)).body;
    expect(s).toMatchObject({ status: 'delivered', statusText: 'Відправлення отримано' });
    expect(s.deliveredAt).toBeTruthy();
    // delivered: no more tracking
    expect((await db.query('select 1 from platform.shipment_tracking where shipment_id = $1', [shipmentId])).rowCount).toBe(0);
    const changes = (await get('/audit-log')).body.items.filter((e: { action: string }) => e.action === 'shipment.status_changed');
    expect(changes.map((e: { changes: { to: string } }) => e.changes.to)).toEqual(['delivered', 'in_transit']);
  });
});
