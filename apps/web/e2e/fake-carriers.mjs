/**
 * Stand-ins for the Nova Poshta and Ukrposhta APIs for local development and the UI smoke test (no real parcels).
 *   node apps/web/e2e/fake-carriers.mjs 4010
 *   → API with NOVAPOSHTA_API_URL=http://127.0.0.1:4010/ and UKRPOSHTA_API_URL=http://127.0.0.1:4011/
 * Nova Poshta: API key "np-key". Ukrposhta: tokens "ecom-bearer", "cp-token", "track-bearer",
 * sender UUID 11111111-2222-4333-8444-555555555555. A parcel is "on the way" at the first status check, then delivered.
 */
import http from 'node:http';

export function startFakeNovaPoshta(port) {
  const docs = [];
  const ok = (data) => ({ success: true, data, errors: [], warnings: [], info: [] });
  const fail = (e) => ({ success: false, data: [], errors: [e] });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (b) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(b));
      let c;
      try { c = JSON.parse(body); } catch { return send(fail('Bad JSON')); }
      if (c.apiKey !== 'np-key') return send(fail('API key expired'));
      const p = c.methodProperties ?? {};
      switch (`${c.modelName}.${c.calledMethod}`) {
        case 'Counterparty.getCounterparties': return send(ok([{ Ref: 'sender-1', Description: 'ФОП Демо Відправник' }]));
        case 'Counterparty.getCounterpartyContactPersons': return send(ok([{ Ref: 'contact-1', Description: 'Демо Петро', Phones: '0671234567' }]));
        case 'Address.getCities': return send(ok([
          { Ref: 'city-kyiv', Description: 'Київ', AreaDescription: 'Київська', SettlementTypeDescription: 'місто' },
          { Ref: 'city-lviv', Description: 'Львів', AreaDescription: 'Львівська', SettlementTypeDescription: 'місто' },
        ].filter((x) => x.Description.toLowerCase().startsWith(String(p.FindByString ?? '').toLowerCase()))));
        case 'Address.getWarehouses': return send(ok([
          { Ref: `${p.CityRef}-wh-1`, Description: 'Відділення №1: вул. Центральна, 1', Number: '1', CategoryOfWarehouse: 'Branch' },
          { Ref: `${p.CityRef}-wh-2`, Description: 'Відділення №2: вул. Садова, 10', Number: '2', CategoryOfWarehouse: 'Branch' },
          { Ref: `${p.CityRef}-pm-1`, Description: 'Поштомат №2001: ТЦ «Демо»', Number: '2001', CategoryOfWarehouse: 'Postomat' },
        ]));
        case 'Counterparty.save': return send(ok([{ Ref: `rcpt-${Date.now()}`, ContactPerson: { data: [{ Ref: `rcpt-contact-${Date.now()}` }] } }]));
        case 'InternetDocument.save': {
          const d = { ref: `doc-${docs.length + 1}`, number: `2045${String(Date.now()).slice(-10)}`, checks: 0, deleted: false };
          docs.push(d);
          const eta = new Date(Date.now() + 2 * 86_400_000);
          return send(ok([{ Ref: d.ref, IntDocNumber: d.number, CostOnSite: 95, EstimatedDeliveryDate: `${String(eta.getDate()).padStart(2, '0')}.${String(eta.getMonth() + 1).padStart(2, '0')}.${eta.getFullYear()}` }]));
        }
        case 'InternetDocument.delete': return send(ok([{ Ref: p.DocumentRefs }]));
        case 'TrackingDocument.getStatusDocuments': return send(ok((p.Documents ?? []).map((x) => {
          const d = docs.find((y) => y.number === x.DocumentNumber);
          const code = !d ? 3 : d.checks++ === 0 ? 5 : 9;
          return { Number: x.DocumentNumber, StatusCode: String(code), Status: { 3: 'Номер не знайдено', 5: 'Відправлення прямує до міста отримувача', 9: 'Відправлення отримано' }[code] };
        })));
        default: return send(fail(`Unknown method ${c.modelName}.${c.calledMethod}`));
      }
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

export const UP_SENDER = '11111111-2222-4333-8444-555555555555';

export function startFakeUkrposhta(port) {
  const shipments = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
      const auth = req.headers.authorization ?? '';
      const send = (status, b) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b));
      if (url.pathname.startsWith('/status-tracking/0.0.1/')) {
        if (auth !== 'Bearer track-bearer') return send(401, { code: 'UPE0501', message: 'Unauthorized' });
        const found = {};
        const notFound = [];
        for (const b of body ?? []) {
          const s = shipments.find((x) => x.barcode === b);
          if (!s) { notFound.push(b); continue; }
          const event = s.checks++ === 0 ? 20800 : 41000;
          found[b] = [{ barcode: b, event, eventName: event === 20800 ? 'Відправлення в дорозі' : 'Вручено', date: new Date().toISOString().slice(0, 19) }];
        }
        return send(200, { found, notFound });
      }
      if (auth !== 'Bearer ecom-bearer') return send(401, { code: 'UPE0501', message: 'Unauthorized' });
      if (req.method === 'POST' && url.pathname === '/ecom/0.0.1/addresses') return send(200, { id: Date.now() % 1e6, postcode: body?.postcode });
      if (url.searchParams.get('token') !== 'cp-token') return send(401, { code: 'UPE0502', message: 'Invalid token' });
      if (req.method === 'GET' && url.pathname === `/ecom/0.0.1/clients/${UP_SENDER}`) return send(200, { uuid: UP_SENDER, name: 'ФОП Демо Відправник' });
      if (req.method === 'GET' && url.pathname.startsWith('/ecom/0.0.1/clients/')) return send(404, { code: 'UPE0201', message: 'Client not found' });
      if (req.method === 'POST' && url.pathname === '/ecom/0.0.1/clients') return send(200, { uuid: `rcpt-${Date.now()}` });
      if (req.method === 'POST' && url.pathname === '/ecom/0.0.1/shipments') {
        const s = { uuid: `sh-${shipments.length + 1}`, barcode: `05${String(Date.now()).slice(-11)}`, checks: 0 };
        shipments.push(s);
        return send(200, { uuid: s.uuid, barcode: s.barcode, deliveryPrice: 55, status: 'CREATED' });
      }
      if (req.method === 'DELETE' && url.pathname.startsWith('/ecom/0.0.1/shipments/')) return send(200, {});
      send(404, { code: 'UPE0201', message: 'Unknown' });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

/** Binotel API: key "bkey", secret "bsecret". */
export function startFakeBinotel(port) {
  let callId = 9000;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
      const send = (b) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(b));
      if (body.key !== 'bkey' || body.secret !== 'bsecret') return send({ status: 'error', code: 120, message: 'Wrong key or secret' });
      if (req.url === '/settings/list-of-employees.json') return send({ status: 'success', listOfEmployees: {} });
      if (req.url === '/calls/internal-number-to-external-number.json') return send({ status: 'success', generalCallID: String(++callId) });
      if (req.url === '/stats/call-record.json') return send({ status: 'success', url: `https://records.binotel.example/${String(body.generalCallID)}.mp3` });
      send({ status: 'error', message: 'Unknown method' });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 4010);
  await startFakeNovaPoshta(port);
  await startFakeUkrposhta(port + 1);
  await startFakeBinotel(port + 2);
  console.log(`Fake Nova Poshta on http://127.0.0.1:${port}/ (API key: np-key), fake Ukrposhta on http://127.0.0.1:${port + 1}/, fake Binotel on http://127.0.0.1:${port + 2}/ (bkey / bsecret)`);
}
