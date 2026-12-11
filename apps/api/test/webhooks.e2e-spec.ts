import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { WebhooksService } from '../src/modules/webhooks/webhooks.service';
import { addMember, api, bearer, bootApp, dbAs, register, Session } from './helpers';

const V = '/api/v1';
interface Hit { url: string; headers: http.IncomingHttpHeaders; body: string }

describe('Webhooks', () => {
  let app: INestApplication;
  let owner: Session;
  let other: Session;
  let server: http.Server;
  let base: string;
  const hits: Hit[] = [];
  let failing = false;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object) => api(app).patch(`${V}${path}`).set(bearer(owner)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const work = () => app.get(WebhooksService).processDue();

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => { hits.push({ url: req.url ?? '', headers: req.headers, body }); res.writeHead(failing ? 503 : 200).end(failing ? 'down' : 'thanks'); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    app = await bootApp();
    owner = await register(app, { org: 'Hook Co', name: 'Owner' });
    other = await register(app, { org: 'Other Co', name: 'Other' });
  });
  afterAll(async () => { await app.close(); server.close(); });

  let id: string;
  let secret: string;
  it('creates an endpoint and shows its signing secret once', async () => {
    expect((await get('/webhooks/events')).body).toContain('order.created');
    await post('/webhooks', { url: `${base}/x`, events: ['nope.created'] }).expect(400);
    await post('/webhooks', { url: 'ftp://x', events: ['*'] }).expect(400);
    const res = (await post('/webhooks', { url: `${base}/crm`, description: 'ERP', events: ['company.*', 'order.created'] }).expect(201)).body;
    expect(res).toMatchObject({ url: `${base}/crm`, events: ['company.*', 'order.created'], isActive: true, week: { delivered: 0 } });
    expect(res.secret).toMatch(/^whsec_/);
    id = res.id; secret = res.secret;
    expect((await get('/webhooks')).body[0].secret).toBeUndefined();
    expect((await get('/webhooks', other)).body).toEqual([]);
    await get(`/webhooks/${id}`, other).expect(404);
    // the secret is stored encrypted
    const db = await dbAs('owner');
    const { rows } = await db.query('select secret_enc from app.webhook_endpoints');
    await db.end();
    expect(Buffer.from(rows[0].secret_enc).toString('latin1')).not.toContain(secret);
  });

  it('only administrators manage webhooks', async () => {
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    const employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    await get('/webhooks', employee).expect(403);
  });

  it('delivers subscribed events with the record and a valid signature', async () => {
    const company = (await post('/companies', { name: 'ТОВ Вебхук' }).expect(201)).body;
    await post('/contacts', { firstName: 'Not subscribed' }).expect(201);
    await post('/companies', { name: 'Other org' }, other).expect(201);
    expect(await work()).toBe(1);
    expect(hits).toHaveLength(1);
    const h = hits[0]!;
    expect(h.url).toBe('/crm');
    expect(h.headers).toMatchObject({ 'x-andq-event': 'company.created', 'user-agent': 'andQ-Webhooks/1.0' });
    const payload = JSON.parse(h.body);
    expect(payload).toMatchObject({ type: 'company.created', entity: { type: 'company', id: company.id }, object: { id: company.id, name: 'ТОВ Вебхук' } });
    expect(payload.id).toBe(h.headers['x-andq-event-id']);
    const expected = 'sha256=' + createHmac('sha256', secret).update(`${h.headers['x-andq-timestamp']}.${h.body}`).digest('hex');
    expect(h.headers['x-andq-signature']).toBe(expected);
    const ds = (await get(`/webhooks/${id}/deliveries`)).body;
    expect(ds).toMatchObject([{ eventType: 'company.created', status: 'delivered', attempts: 1, responseStatus: 200, responseBody: 'thanks' }]);
    expect(await work()).toBe(0);
  });

  it('retries failures with backoff and can be retried by hand', async () => {
    failing = true;
    await patch(`/companies/${(await get('/companies')).body.items[0].id}`, { name: 'ТОВ Вебхук 2' }).expect(200);
    expect(await work()).toBe(1);
    let [d] = (await get(`/webhooks/${id}/deliveries?status=pending`)).body;
    expect(d).toMatchObject({ eventType: 'company.updated', attempts: 1, responseStatus: 503, error: 'http_503' });
    expect(new Date(d.nextAttemptAt).getTime()).toBeGreaterThan(Date.now() + 50_000);
    expect(await work()).toBe(0);                // not due yet
    // make it the last attempt and due now
    const db = await dbAs('owner');
    await db.query(`update app.webhook_deliveries set attempts = 7 where id = $1`, [d.id]);
    await db.query(`update platform.webhook_queue set due_at = now() where delivery_id = $1`, [d.id]);
    await db.end();
    expect(await work()).toBe(1);
    [d] = (await get(`/webhooks/${id}/deliveries?status=failed`)).body;
    expect(d).toMatchObject({ attempts: 8, status: 'failed', nextAttemptAt: null });
    expect((await get(`/webhooks/${id}`)).body).toMatchObject({ failureCount: 2, isActive: true });

    failing = false;
    await post(`/webhooks/deliveries/${d.id}/retry`, {}).expect(200);
    await post(`/webhooks/deliveries/${d.id}/retry`, {}).expect(409);
    expect(await work()).toBe(1);
    expect((await get(`/webhooks/${id}/deliveries?status=delivered`)).body).toHaveLength(2);
    expect((await get(`/webhooks/${id}`)).body.failureCount).toBe(0);
  });

  it('sends a test event, rotates the secret, stops when disabled', async () => {
    await post(`/webhooks/${id}/test`, {}).expect(200);
    const rotated = (await post(`/webhooks/${id}/secret`, {}).expect(200)).body.secret;
    expect(rotated).not.toBe(secret);
    await work();
    const h = hits.at(-1)!;
    expect(h.headers['x-andq-event']).toBe('webhook.test');
    expect(h.headers['x-andq-signature']).toBe('sha256=' + createHmac('sha256', rotated).update(`${h.headers['x-andq-timestamp']}.${h.body}`).digest('hex'));

    await patch(`/webhooks/${id}`, { isActive: false }).expect(200);
    const before = hits.length;
    await post('/companies', { name: 'Quiet' }).expect(201);
    expect(await work()).toBe(0);
    expect(hits.length).toBe(before);
    await api(app).delete(`${V}/webhooks/${id}`).set(bearer(owner)).expect(204);
    expect((await get('/webhooks')).body).toEqual([]);
  });
});
