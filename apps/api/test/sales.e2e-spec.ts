import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, dbAs, register, Session } from './helpers';

interface Stage { id: string; name: string; kind: string; dealCount: number }
interface Pipeline { id: string; name: string; isDefault: boolean; stages: Stage[] }

describe('Sales: pipelines, deals, tasks and reminders', () => {
  let app: INestApplication;
  let owner: Session;
  let pipeline: Pipeline;
  let companyId: string;
  const V = '/api/v1';
  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Sales Co', name: 'Owner' });
    companyId = (await api(app).post(`${V}/companies`).set(bearer(owner)).send({ name: 'Клієнт Альфа' }).expect(201)).body.id;
  });
  afterAll(async () => { await app.close(); });

  it('a new organization gets a default pipeline in its language', async () => {
    const list: Pipeline[] = (await api(app).get(`${V}/pipelines`).set(bearer(owner)).expect(200)).body;
    expect(list).toHaveLength(1);
    pipeline = list[0]!;
    expect(pipeline).toMatchObject({ name: 'Продажі', isDefault: true });
    expect(pipeline.stages.map((s) => [s.name, s.kind])).toEqual([
      ['Новий', 'open'], ['Кваліфікація', 'open'], ['Пропозиція', 'open'], ['Переговори', 'open'], ['Успішно', 'won'], ['Програно', 'lost'],
    ]);
  });

  it('creates deals, moves them through stages and keeps the history', async () => {
    const d = await api(app).post(`${V}/deals`).set(bearer(owner)).send({ title: 'Поставка обладнання', amount: '125000,50', companyId }).expect(201);
    expect(d.body).toMatchObject({
      status: 'open', amount: 125000.5, currency: 'UAH', companyName: 'Клієнт Альфа', ownerName: 'Owner', stage: { name: 'Новий' }, canEdit: true,
    });
    const [, qual, , , won, lost] = pipeline.stages;
    const moved = await api(app).post(`${V}/deals/${d.body.id}/move`).set(bearer(owner)).send({ stageId: qual!.id }).expect(200);
    expect(moved.body.stage.name).toBe('Кваліфікація');
    const w = await api(app).post(`${V}/deals/${d.body.id}/move`).set(bearer(owner)).send({ stageId: won!.id }).expect(200);
    expect(w.body.status).toBe('won');
    expect(w.body.closedAt).not.toBeNull();
    expect(w.body.history.map((h: { to: string }) => h.to)).toEqual(['Успішно', 'Кваліфікація', 'Новий']);

    const d2 = await api(app).post(`${V}/deals`).set(bearer(owner)).send({ title: 'Сервісний контракт', amount: 1000, currency: 'USD' }).expect(201);
    const l = await api(app).post(`${V}/deals/${d2.body.id}/move`).set(bearer(owner)).send({ stageId: lost!.id, lostReason: 'Дорого' }).expect(200);
    expect(l.body).toMatchObject({ status: 'lost', lostReason: 'Дорого' });
    // reopening clears the close date and the reason
    const re = await api(app).post(`${V}/deals/${d2.body.id}/move`).set(bearer(owner)).send({ stageId: pipeline.stages[2]!.id }).expect(200);
    expect(re.body).toMatchObject({ status: 'open', closedAt: null, lostReason: null });

    expect((await api(app).post(`${V}/deals`).set(bearer(owner)).send({ title: 'X', amount: -1 }).expect(400)).body.error.code).toBe('validation_failed');
    const upd = await api(app).patch(`${V}/deals/${d2.body.id}`).set(bearer(owner)).send({ amount: 1500 }).expect(200);
    expect(upd.body).toMatchObject({ amount: 1500, currency: 'USD', title: 'Сервісний контракт' });

    const board = (await api(app).get(`${V}/deals/board`).set(bearer(owner)).expect(200)).body;
    expect(board.pipeline.id).toBe(pipeline.id);
    const byName = Object.fromEntries(board.stages.map((s: { name: string; count: number; sums: unknown[] }) => [s.name, s]));
    expect(byName['Успішно']).toMatchObject({ count: 1, sums: [{ currency: 'UAH', amount: 125000.5 }] });
    expect(byName['Пропозиція']).toMatchObject({ count: 1, sums: [{ currency: 'USD', amount: 1500 }] });
    expect((await api(app).get(`${V}/deals?companyId=${companyId}`).set(bearer(owner))).body.total).toBe(1);
    expect((await api(app).get(`${V}/deals?q=альфа`).set(bearer(owner))).body.total).toBe(1); // by company name
    expect((await api(app).get(`${V}/deals?status=won`).set(bearer(owner))).body.items[0].title).toBe('Поставка обладнання');

    // notes on a deal
    await api(app).post(`${V}/notes`).set(bearer(owner)).send({ dealId: d.body.id, body: 'Підписали договір' }).expect(201);
    expect((await api(app).get(`${V}/timeline?dealId=${d.body.id}`).set(bearer(owner))).body.items[0].body).toBe('Підписали договір');
  });

  it('manages pipelines and protects stages that have deals', async () => {
    const bad = await api(app).post(`${V}/pipelines`).set(bearer(owner)).send({ name: 'Опт', stages: [{ name: 'A' }, { name: 'B' }, { name: 'C', kind: 'won' }] }).expect(400);
    expect(bad.body.error.details[0].message).toBe('stages_won_lost_required');
    const p = await api(app).post(`${V}/pipelines`).set(bearer(owner)).send({
      name: 'Опт', currency: 'EUR', stages: [{ name: 'Заявка' }, { name: 'Рахунок' }, { name: 'Оплачено', kind: 'won' }, { name: 'Відмова', kind: 'lost' }],
    }).expect(201);
    expect(p.body.isDefault).toBe(false);
    const d = await api(app).post(`${V}/deals`).set(bearer(owner)).send({ title: 'Опт 1', pipelineId: p.body.id, amount: 10 }).expect(201);
    expect(d.body).toMatchObject({ currency: 'EUR', stage: { name: 'Заявка' } });
    const stages = p.body.stages.map((s: Stage) => ({ id: s.id, name: s.name, kind: s.kind }));
    // removing a stage with deals is refused; renaming and reordering works
    const rm = await api(app).patch(`${V}/pipelines/${p.body.id}`).set(bearer(owner)).send({ stages: stages.slice(1) }).expect(409);
    expect(rm.body.error.code).toBe('stage_in_use');
    const reordered = [stages[1], { ...stages[0], name: 'Нова заявка' }, stages[2], stages[3], { name: 'Доставка' }];
    const up = await api(app).patch(`${V}/pipelines/${p.body.id}`).set(bearer(owner)).send({ stages: reordered }).expect(200);
    expect(up.body.stages.map((s: Stage) => s.name)).toEqual(['Рахунок', 'Нова заявка', 'Оплачено', 'Відмова', 'Доставка']);
    expect((await api(app).delete(`${V}/pipelines/${p.body.id}`).set(bearer(owner)).expect(409)).body.error.code).toBe('pipeline_in_use');
    expect((await api(app).delete(`${V}/pipelines/${pipeline.id}`).set(bearer(owner)).expect(400)).body.error.code).toBe('default_pipeline_required');
    // a deal can move to another pipeline
    const moved = await api(app).post(`${V}/deals/${d.body.id}/move`).set(bearer(owner)).send({ stageId: pipeline.stages[0]!.id }).expect(200);
    expect(moved.body.pipelineId).toBe(pipeline.id);
    await api(app).delete(`${V}/pipelines/${p.body.id}`).set(bearer(owner)).expect(204);
  });

  it('tasks: create, filter, complete, reminders, links and scopes', async () => {
    const emp = await addMember(app, owner, [(await api(app).get(`${V}/roles`).set(bearer(owner))).body.find((r: { systemKey: string }) => r.systemKey === 'employee').id]);
    const [deal] = (await api(app).get(`${V}/deals`).set(bearer(owner))).body.items;
    const past = new Date(Date.now() - 3600_000).toISOString();
    const t1 = await api(app).post(`${V}/tasks`).set(bearer(owner)).send({ title: 'Подзвонити клієнту', dueAt: past, remindAt: past, dealId: deal.id, priority: 1 }).expect(201);
    expect(t1.body).toMatchObject({ assigneeName: 'Owner', overdue: true, deal: { id: deal.id }, canEdit: true });
    const t2 = await api(app).post(`${V}/tasks`).set(bearer(owner)).send({ title: 'Надіслати КП', assigneeId: emp.memberId, companyId }).expect(201);
    expect(t2.body.company).toMatchObject({ id: companyId, name: 'Клієнт Альфа' });

    const rem = (await api(app).get(`${V}/tasks/reminders`).set(bearer(owner)).expect(200)).body;
    expect(rem.reminders.map((r: { title: string }) => r.title)).toEqual(['Подзвонити клієнту']);
    expect(rem.overdue).toBe(1);
    await api(app).post(`${V}/tasks/${t1.body.id}/dismiss-reminder`).set(bearer(owner)).expect(204);
    expect((await api(app).get(`${V}/tasks/reminders`).set(bearer(owner))).body.reminders).toEqual([]);
    // someone else cannot dismiss my reminder
    await api(app).post(`${V}/tasks/${t1.body.id}/dismiss-reminder`).set(bearer(emp)).expect(404);

    expect((await api(app).get(`${V}/tasks?assigneeId=me`).set(bearer(emp))).body.items.map((t: { title: string }) => t.title)).toEqual(['Надіслати КП']);
    expect((await api(app).get(`${V}/tasks?due=overdue`).set(bearer(owner))).body.total).toBe(1);
    expect((await api(app).get(`${V}/tasks?dealId=${deal.id}`).set(bearer(owner))).body.total).toBe(1);
    const done = await api(app).patch(`${V}/tasks/${t2.body.id}`).set(bearer(emp)).send({ status: 'done' }).expect(200);
    expect(done.body.completedAt).not.toBeNull();
    expect((await api(app).get(`${V}/tasks?status=done`).set(bearer(owner))).body.total).toBe(1);
    await api(app).delete(`${V}/tasks/${t2.body.id}`).set(bearer(emp)).expect(403); // employees cannot delete
    await api(app).post(`${V}/tasks`).set(bearer(owner)).send({ title: 'x', dealId: '00000000-0000-4000-8000-000000000000' }).expect(400);

    // a role limited to own tasks sees tasks assigned to or created by the member only
    const role = await api(app).post(`${V}/roles`).set(bearer(owner)).send({
      name: 'Свої задачі', permissions: ['task.task.read', 'task.task.create', 'task.task.update'], scopes: { 'task.task.read': 'own', 'task.task.update': 'own' },
    }).expect(201);
    const lim = await addMember(app, owner, [role.body.id]);
    const mine = await api(app).post(`${V}/tasks`).set(bearer(lim)).send({ title: 'Моя задача', assigneeId: emp.memberId }).expect(201);
    expect(mine.body.title).toBe('Моя задача'); // created for someone else, still visible to the creator
    const seen = (await api(app).get(`${V}/tasks?status=active`).set(bearer(lim))).body.items.map((t: { title: string }) => t.title);
    expect(seen).toEqual(['Моя задача']);
    await api(app).get(`${V}/tasks/${t1.body.id}`).set(bearer(lim)).expect(404);
  });

  it('isolates deals and tasks between organizations', async () => {
    const other = await register(app, { org: 'Other Sales' });
    expect((await api(app).get(`${V}/deals`).set(bearer(other))).body.total).toBe(0);
    const [deal] = (await api(app).get(`${V}/deals`).set(bearer(owner))).body.items;
    await api(app).get(`${V}/deals/${deal.id}`).set(bearer(other)).expect(404);
    await api(app).post(`${V}/deals/${deal.id}/move`).set(bearer(other)).send({ stageId: deal.stageId }).expect(404);
    await api(app).post(`${V}/deals`).set(bearer(other)).send({ title: 'Hijack', stageId: deal.stageId }).expect(400);
    const db = await dbAs('app');
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [other.tenantId]);
      for (const t of ['deals', 'pipelines', 'pipeline_stages', 'deal_stage_history', 'tasks']) {
        const { rows } = await db.query(`SELECT count(*)::int AS n FROM app.${t} WHERE tenant_id = $1`, [owner.tenantId]);
        expect(rows[0].n).toBe(0);
      }
      await db.query('ROLLBACK');
    } finally {
      await db.end();
    }
  });
});
