import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';

/** Stand-ins for the Binotel and Ringostat APIs. */
function fakePbx() {
  const requests: { path: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
  let callId = 5000;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ path: req.url ?? '', headers: req.headers, body });
      const send = (status: number, b: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b));
      if (req.url?.startsWith('/binotel/')) {
        if (body.key !== 'bkey' || body.secret !== 'bsecret') return send(200, { status: 'error', code: 120, message: 'Wrong key or secret' });
        if (req.url === '/binotel/settings/list-of-employees.json') return send(200, { status: 'success', listOfEmployees: {} });
        if (req.url === '/binotel/calls/internal-number-to-external-number.json') return send(200, { status: 'success', generalCallID: String(++callId) });
        if (req.url === '/binotel/stats/call-record.json') return send(200, { status: 'success', url: `https://records.binotel.example/${String(body.generalCallID)}.mp3` });
        return send(200, { status: 'error', message: 'Unknown method' });
      }
      if (req.url === '/ringo/a/v2') {
        if (req.headers['auth-key'] !== 'rkey') return send(401, { error: { message: 'Unauthorized' } });
        return send(200, { jsonrpc: '2.0', id: body.id, result: true });
      }
      send(404, {});
    });
  });
  return { server, requests };
}

describe('IP telephony (Binotel, Ringostat)', () => {
  let app: INestApplication;
  let owner: Session;
  let employee: Session & { memberId: string };
  let other: Session;
  let hookUrl: string;
  let ringoUrl: string;
  let contactId: string;
  let ownerMemberId: string;
  const pbx = fakePbx();
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object, who: Session = owner) => api(app).put(`${V}${path}`).set(bearer(who)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const hookPath = (url: string) => url.replace('https://crm.example.com', '');

  beforeAll(async () => {
    await new Promise<void>((r) => pbx.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(pbx.server.address() as AddressInfo).port}`;
    process.env.BINOTEL_API_URL = `${base}/binotel/`;
    process.env.RINGOSTAT_API_URL = `${base}/ringo/`;
    process.env.PUBLIC_API_URL = 'https://crm.example.com';
    app = await bootApp();
    owner = await register(app, { org: 'Call Co', name: 'Owner' });
    other = await register(app, { org: 'Other Co', name: 'Other' });
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    contactId = (await post('/contacts', { firstName: 'Ольга', lastName: 'Коваль', phone: '+38 (050) 123-45-67' }).expect(201)).body.id;
    ownerMemberId = ((await get('/telephony/extensions')).body as { memberId: string; name: string }[]).find((m) => m.memberId !== employee.memberId)!.memberId;
  });
  afterAll(async () => {
    await app.close();
    pbx.server.close();
    for (const k of ['BINOTEL_API_URL', 'RINGOSTAT_API_URL', 'PUBLIC_API_URL']) delete process.env[k];
  });

  it('connects Binotel (key checked) and Ringostat; secrets never returned; employees get lines', async () => {
    expect((await put('/telephony/providers', { kind: 'binotel', key: 'bkey' }).expect(400)).body.error.code).toBe('pbx_key_required');
    expect((await put('/telephony/providers', { kind: 'binotel', key: 'bkey', secret: 'wrong' }).expect(400)).body.error.code).toBe('pbx_key_invalid');
    const b = (await put('/telephony/providers', { kind: 'binotel', key: 'bkey', secret: 'bsecret' }).expect(200)).body;
    expect(b).toMatchObject({ kind: 'binotel', isActive: true, missedTasks: true });
    expect(b.webhookUrl).toMatch(/^https:\/\/crm\.example\.com\/api\/v1\/telephony\/webhook\/[A-Za-z0-9_-]{32}$/);
    expect(JSON.stringify(b)).not.toMatch(/bkey|bsecret/);
    hookUrl = b.webhookUrl;
    expect((await put('/telephony/providers', { kind: 'ringostat', authKey: 'rkey' }).expect(400)).body.error.code).toBe('project_id_invalid');
    ringoUrl = (await put('/telephony/providers', { kind: 'ringostat', authKey: 'rkey', projectId: '12345' }).expect(200)).body.webhookUrl;
    expect(ringoUrl).not.toBe(hookUrl);
    // keeping secrets when left blank
    expect((await put('/telephony/providers', { kind: 'binotel', missedTasks: true }).expect(200)).body.webhookUrl).toBe(hookUrl);

    await get('/telephony/providers', employee).expect(403);
    expect((await get('/telephony/providers', other)).body).toEqual([]);
    expect((await put('/telephony/extensions', { items: [{ memberId: employee.memberId, extension: '901' }, { memberId: ownerMemberId, extension: '901' }] }).expect(400)).body.error.code).toBe('extension_duplicate');
    const lines = (await put('/telephony/extensions', { items: [{ memberId: employee.memberId, extension: '901' }, { memberId: ownerMemberId, extension: '900' }] }).expect(200)).body;
    expect(lines.find((l: { memberId: string }) => l.memberId === employee.memberId).extension).toBe('901');
    expect((await get('/telephony/available', employee)).body).toEqual({ providers: ['binotel', 'ringostat'], extension: '901' });
  });

  it('click-to-call: the employee line rings first, then the client', async () => {
    const r = (await post('/calls', { phone: '+380501234567', contactId }, employee).expect(201)).body;
    expect(r).toEqual({ ok: true, provider: 'binotel' });
    const sent = pbx.requests.find((x) => x.path === '/binotel/calls/internal-number-to-external-number.json')!.body;
    expect(sent).toMatchObject({ internalNumber: '901', externalNumber: '0501234567', key: 'bkey' });
    // the call is in the log already, for the client it was made for
    const log = (await get('/calls')).body;
    expect(log.items[0]).toMatchObject({ direction: 'out', status: 'ringing', contact: { id: contactId }, member: { id: employee.memberId } });
    // the employee without a line cannot call
    await put('/telephony/extensions', { items: [{ memberId: employee.memberId, extension: null }] }).expect(200);
    expect((await post('/calls', { phone: '0501234567' }, employee).expect(400)).body.error.code).toBe('extension_not_set');
    await put('/telephony/extensions', { items: [{ memberId: employee.memberId, extension: '901' }] }).expect(200);
  });

  it('Binotel webhooks: ringing pop-up, completed call in the client history, recording link', async () => {
    const path = hookPath(hookUrl);
    await api(app).post(`${path}x`).type('form').send({ requestType: 'receivedTheCall' }).expect(404);
    // incoming call starts ringing on line 901
    await api(app).post(path).type('form').send({ requestType: 'receivedTheCall', generalCallID: '7001', callType: '0', externalNumber: '0501234567', internalNumber: '901' }).expect(200);
    const ringing = (await get('/calls/ringing', employee)).body;
    expect(ringing).toEqual([expect.objectContaining({ direction: 'in', status: 'ringing', contact: { id: contactId, name: 'Коваль Ольга' } })]);
    expect((await get('/calls/ringing', owner)).body).toEqual([]); // another employee's line
    // completed (form fields as Binotel sends them)
    const start = Math.floor(Date.now() / 1000) - 120;
    await api(app).post(path).type('form').send(
      `requestType=apiCallCompleted&callDetails[generalCallID]=7001&callDetails[callType]=0&callDetails[externalNumber]=0501234567&callDetails[internalNumber]=901&callDetails[startTime]=${start}&callDetails[waitsec]=7&callDetails[billsec]=95&callDetails[disposition]=ANSWER`,
    ).expect(200);
    expect((await get('/calls/ringing', employee)).body).toEqual([]);
    const call = (await get('/calls?direction=in')).body.items[0];
    expect(call).toMatchObject({ status: 'answered', talkSec: 95, waitSec: 7, member: { id: employee.memberId }, hasRecording: true });
    const timeline = (await get(`/timeline?contactId=${contactId}`)).body.items;
    expect(timeline[0]).toMatchObject({ type: 'activity', kind: 'call', direction: 'in', subject: 'Вхідний дзвінок · 1:35', durationMin: 2, meta: { callId: call.id } });
    expect((await get(`/calls/${call.id}/recording`)).body).toEqual({ url: 'https://records.binotel.example/7001.mp3' });
    // the same event again changes nothing
    await api(app).post(path).type('form').send(`requestType=apiCallCompleted&callDetails[generalCallID]=7001&callDetails[callType]=0&callDetails[externalNumber]=0501234567&callDetails[billsec]=95&callDetails[disposition]=ANSWER`).expect(200);
    expect((await get(`/timeline?contactId=${contactId}`)).body.items.filter((x: { kind?: string }) => x.kind === 'call')).toHaveLength(1);
    await get(`/calls/${call.id}`, other).expect(404);
  });

  it('a missed call from an unknown number becomes a "call back" task for the responsible employee', async () => {
    await api(app).post(hookPath(hookUrl)).type('form').send(
      'requestType=apiCallCompleted&callDetails[generalCallID]=7002&callDetails[callType]=0&callDetails[externalNumber]=0679998877&callDetails[waitsec]=25&callDetails[billsec]=0&callDetails[disposition]=NOANSWER',
    ).expect(200);
    const call = (await get('/calls?status=missed')).body.items[0];
    expect(call).toMatchObject({ phone: '0679998877', contact: null, member: null });
    expect(call.taskId).toBeTruthy();
    const task = (await get(`/tasks/${call.taskId}`)).body;
    expect(task).toMatchObject({ title: 'Передзвонити: 0679998877', status: 'open', priority: 1 });
    expect(task.assigneeId ?? task.assignee?.id).toBe(ownerMemberId);
    const audit = (await get('/audit-log')).body.items.map((e: { action: string }) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['call.missed', 'call.completed', 'telephony.saved']));
  });

  it('Ringostat: click-to-call by JSON-RPC and a call from the configured webhook body', async () => {
    await put('/telephony/providers', { kind: 'binotel', isActive: false }).expect(200);
    await post('/calls', { phone: '0501234567' }, employee).expect(201);
    const rpc = pbx.requests.find((x) => x.path === '/ringo/a/v2')!;
    expect(rpc.headers['auth-key']).toBe('rkey');
    expect(rpc.body).toMatchObject({ jsonrpc: '2.0', method: 'Api\\V2\\Callback.external', params: { caller: '0501234567', callee: '901', manager_dst: 1, direction: 'out', projectId: '12345' } });

    await api(app).post(hookPath(ringoUrl)).send({
      event: 'end', call_id: 'r-1', type: 'out', caller: '901', callee: '380501234567', status: 'ANSWERED', duration: '30', date: '2026-12-11 10:00:00',
      record: 'https://app.ringostat.com/recordings/r-1.wav', employee: '901',
    }).expect(200);
    const call = (await get('/calls?direction=out')).body.items.find((c: { provider: string }) => c.provider === 'ringostat');
    expect(call).toMatchObject({ status: 'answered', talkSec: 30, contact: { id: contactId }, member: { id: employee.memberId }, phone: '380501234567' });
    expect((await get(`/calls/${call.id}/recording`)).body).toEqual({ url: 'https://app.ringostat.com/recordings/r-1.wav' });
    // a disabled provider ignores its webhook
    await api(app).post(hookPath(hookUrl)).type('form').send('requestType=apiCallCompleted&callDetails[generalCallID]=7999&callDetails[callType]=0&callDetails[externalNumber]=0501111111&callDetails[disposition]=NOANSWER').expect(200);
    expect((await get('/calls?q=0501111111')).body.total).toBe(0);
  });
});
