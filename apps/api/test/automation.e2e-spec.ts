import { INestApplication } from '@nestjs/common';
import type { Client } from 'pg';
import { addMember, api, bearer, bootApp, dbAs, register, Session } from './helpers';

const V = '/api/v1';
interface Stage { id: string; name: string; kind: string }
interface Task { id: string; title: string; description: string | null; priority: number; dueAt: string | null; assigneeId: string | null; dealId: string | null; companyId: string | null }

describe('Automation rules (event → task)', () => {
  let app: INestApplication;
  let db: Client;
  let owner: Session;
  let employee: Session & { memberId: string };
  let other: Session;
  let pipelineId: string;
  let stages: Stage[];
  let companyId: string;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object, who: Session = owner) => api(app).patch(`${V}${path}`).set(bearer(who)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const tasks = async (q = '') => (await get(`/tasks?limit=100${q}`).expect(200)).body.items as Task[];

  beforeAll(async () => {
    app = await bootApp();
    db = await dbAs('owner');
    owner = await register(app, { org: 'Auto Co', name: 'Owner' });
    other = await register(app, { org: 'Other Co', name: 'Other' });
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    const p = (await get('/pipelines')).body[0] as { id: string; stages: Stage[] };
    pipelineId = p.id;
    stages = p.stages;
    companyId = (await post('/companies', { name: 'ТОВ Клієнт' }).expect(201)).body.id;
  });
  afterAll(async () => {
    await db.end();
    await app.close();
  });

  it('only administrators manage rules; input is validated', async () => {
    await get('/automation-rules', employee).expect(403);
    const bad = await post('/automation-rules', { name: 'X', event: 'deal.created', title: 'T', assignee: 'member' }).expect(400);
    expect(JSON.stringify(bad.body)).toContain('memberId');
    await post('/automation-rules', { name: 'X', event: 'task.created', title: 'T' }).expect(400);
  });

  it('a won deal over a threshold becomes a task for the deal owner, with placeholders filled', async () => {
    const won = stages.find((s) => s.kind === 'won')!;
    const rule = (await post('/automation-rules', {
      name: 'Велика угода виграна', event: 'deal.won', conditions: { minAmount: 10000 },
      title: 'Підготувати договір: {{name}} ({{client}}, {{amount}})', description: 'Етап: {{status}}', dueInHours: 24, priority: 1,
    }).expect(201)).body;
    expect(rule).toMatchObject({ isActive: true, runs: 0, assignee: 'owner', conditions: { minAmount: 10000 } });

    // employee's deal — the task goes to them (the deal owner)
    const big = (await post('/deals', { title: 'Обладнання', amount: 25000, companyId }, employee).expect(201)).body;
    await post(`/deals/${big.id}/move`, { stageId: won.id }, employee).expect(200);
    const small = (await post('/deals', { title: 'Дрібниця', amount: 500, companyId }).expect(201)).body;
    await post(`/deals/${small.id}/move`, { stageId: won.id }).expect(200);

    const list = await tasks(`&dealId=${big.id}`);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: 'Підготувати договір: Обладнання (ТОВ Клієнт, 25 000,00 UAH)', description: 'Етап: Успішно', priority: 1, assigneeId: employee.memberId });
    expect(new Date(list[0]!.dueAt!).getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    expect(await tasks(`&dealId=${small.id}`)).toHaveLength(0);
    expect((await get(`/automation-rules/${rule.id}`).expect(200)).body).toMatchObject({ runs: 1, lastError: null });
  });

  it('stage conditions, fixed employee, "who made the change"; disabled rules do nothing', async () => {
    const [, qual, proposal] = stages;
    const r1 = (await post('/automation-rules', {
      name: 'Кваліфікація', event: 'deal.moved', conditions: { pipelineId, stageId: qual!.id, shipmentStatus: 'delivered' },
      title: 'Зателефонувати {{client}}', assignee: 'member', memberId: employee.memberId,
    }).expect(201)).body;
    expect(r1.conditions).toEqual({ pipelineId, stageId: qual!.id }); // conditions of other events are dropped
    const r2 = (await post('/automation-rules', { name: 'Пропозиція', event: 'deal.moved', conditions: { pipelineId, stageId: proposal!.id }, title: 'КП для {{name}}', assignee: 'actor' }).expect(201)).body;
    const d = (await post('/deals', { title: 'Сервіс', companyId }, employee).expect(201)).body;
    await post(`/deals/${d.id}/move`, { stageId: qual!.id }).expect(200);
    await post(`/deals/${d.id}/move`, { stageId: proposal!.id }).expect(200);
    const list = await tasks(`&dealId=${d.id}`);
    expect(list.map((t) => [t.title, t.assigneeId === employee.memberId ? 'employee' : 'owner']).sort()).toEqual([['Зателефонувати ТОВ Клієнт', 'employee'], ['КП для Сервіс', 'owner']]);

    await patch(`/automation-rules/${r2.id}`, { isActive: false }).expect(200);
    await post(`/deals/${d.id}/move`, { stageId: qual!.id }).expect(200);
    await post(`/deals/${d.id}/move`, { stageId: proposal!.id }).expect(200);
    expect(await tasks(`&dealId=${d.id}`)).toHaveLength(3);
    await api(app).delete(`${V}/automation-rules/${r1.id}`).set(bearer(owner)).expect(204);
    await api(app).delete(`${V}/automation-rules/${r2.id}`).set(bearer(owner)).expect(204);
  });

  it('a broken rule is recorded on the rule and never fails the change', async () => {
    const rule = (await post('/automation-rules', { name: 'Новий клієнт', event: 'company.created', title: 'Привітати {{name}}' }).expect(201)).body;
    await db.query(`update app.automation_rules set params = jsonb_set(params, '{priority}', '9') where id = $1`, [rule.id]);
    const c = (await post('/companies', { name: 'ТОВ Новий' }).expect(201)).body;
    expect((await get(`/companies/${c.id}`).expect(200)).body.name).toBe('ТОВ Новий');
    const after = (await get(`/automation-rules/${rule.id}`)).body;
    expect(after.runs).toBe(0);
    expect(after.lastError).toMatch(/priority|check/i);
    await db.query(`update app.automation_rules set params = jsonb_set(params, '{priority}', '2') where id = $1`, [rule.id]);
    await patch(`/automation-rules/${rule.id}`, { isActive: true }).expect(200);
    const c2 = (await post('/companies', { name: 'ТОВ Другий' }).expect(201)).body;
    expect((await tasks()).find((t) => t.companyId === c2.id)?.title).toBe('Привітати ТОВ Другий');
    expect((await get(`/automation-rules/${rule.id}`)).body).toMatchObject({ runs: 1, lastError: null });
  });

  it('rules are private to the organization', async () => {
    const mine = (await get('/automation-rules').expect(200)).body as { id: string }[];
    expect(mine.length).toBeGreaterThan(0);
    expect((await get('/automation-rules', other).expect(200)).body).toEqual([]);
    await get(`/automation-rules/${mine[0]!.id}`, other).expect(404);
    await patch(`/automation-rules/${mine[0]!.id}`, { isActive: false }, other).expect(404);
  });
});
