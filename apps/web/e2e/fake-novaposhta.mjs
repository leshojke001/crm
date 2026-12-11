/**
 * A stand-in for api.novaposhta.ua for local development and the UI smoke test (no real parcels).
 *   node apps/web/e2e/fake-novaposhta.mjs 4010     → set NOVAPOSHTA_API_URL=http://127.0.0.1:4010/ for the API
 * Accepts the API key "np-key". Every delivery note it makes is "delivered" on the second status check.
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 4010);
  await startFakeNovaPoshta(port);
  console.log(`Fake Nova Poshta on http://127.0.0.1:${port}/ (API key: np-key)`);
}
