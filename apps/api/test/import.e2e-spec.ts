import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, register, Session } from './helpers';

const V = '/api/v1';
type R = { n: number; status: string; id?: string; errors?: Record<string, string>; duplicateOf?: string };
const row = (n: number, values: Record<string, string | null>) => ({ n, values });

describe('Import of clients from CSV / Excel', () => {
  let app: INestApplication;
  let owner: Session;
  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Import Co', name: 'Олена Коваль' });
    await api(app).post(`${V}/custom-fields`).set(bearer(owner)).send({ entityType: 'company', key: 'segment', label: 'Сегмент', dataType: 'select', options: ['Опт', 'Роздріб'] }).expect(201);
    await api(app).post(`${V}/tags`).set(bearer(owner)).send({ name: 'VIP' }).expect(201);
    await api(app).post(`${V}/companies`).set(bearer(owner)).send({ name: 'Існуюча', taxId: '14360570', phone: '+380 44 111 22 33' }).expect(201);
  });
  afterAll(async () => { await app.close(); });

  const companyRows = [
    row(2, { name: 'ТОВ Нова', taxId: '1234504', kind: 'постачальник', phone: '044 555 66 77', tags: 'VIP, Новий тег', owner: 'Олена Коваль', 'cf.segment': 'Опт' }), // leading zero restored → 01234504
    row(3, { name: 'Існуюча (дубль)', taxId: '14360570', email: 'new@ex.com' }),                // duplicate by code
    row(4, { name: 'Дубль за телефоном', phone: '0441112233' }),                                // duplicate by last 9 digits
    row(5, { name: 'Помилки', taxId: '12345670', email: 'not-an-email', 'cf.segment': 'VIP' }), // bad ЄДРПОУ, e-mail and option
    row(6, { name: 'Чужий менеджер', owner: 'nobody@example.com' }),
  ];

  it('previews rows without writing anything', async () => {
    const res = await api(app).post(`${V}/imports/preview`).set(bearer(owner)).send({ entity: 'company', duplicates: 'skip', rows: companyRows }).expect(200);
    const r: R[] = res.body.results;
    expect(r.map((x) => x.status)).toEqual(['created', 'skipped', 'skipped', 'failed', 'failed']);
    expect(r[3]!.errors).toEqual({ taxId: 'edrpou_invalid', email: 'email_invalid', 'cf.segment': 'field_option_invalid' });
    expect(r[4]!.errors).toEqual({ owner: 'owner_not_found' });
    expect((await api(app).get(`${V}/companies`).set(bearer(owner))).body.total).toBe(1);
    expect((await api(app).get(`${V}/tags`).set(bearer(owner))).body).toHaveLength(1);
  });

  let jobId: string;
  it('imports in batches, updates duplicates, reports errors and keeps the totals', async () => {
    const job = await api(app).post(`${V}/imports`).set(bearer(owner))
      .send({ entity: 'company', duplicates: 'update', fileName: 'clients.xlsx', totalRows: 5, mapping: { 'Назва': 'name' } }).expect(201);
    jobId = job.body.id;
    expect(job.body).toMatchObject({ status: 'running', entity: 'company', duplicates: 'update' });
    const b1: R[] = (await api(app).post(`${V}/imports/${jobId}/rows`).set(bearer(owner)).send({ rows: companyRows.slice(0, 3) }).expect(200)).body.results;
    const b2: R[] = (await api(app).post(`${V}/imports/${jobId}/rows`).set(bearer(owner)).send({ rows: companyRows.slice(3) }).expect(200)).body.results;
    expect([...b1, ...b2].map((x) => x.status)).toEqual(['created', 'updated', 'updated', 'failed', 'failed']);

    const nova = (await api(app).get(`${V}/companies/${b1[0]!.id}`).set(bearer(owner)).expect(200)).body;
    expect(nova).toMatchObject({ taxId: '01234504', isSupplier: true, isCustomer: false, ownerName: 'Олена Коваль', customFields: { segment: 'Опт' } });
    expect(nova.tags.map((t: { name: string }) => t.name).sort()).toEqual(['VIP', 'Новий тег']);
    // update fills only the given cells
    const existing = (await api(app).get(`${V}/companies/${b1[1]!.id}`).set(bearer(owner))).body;
    expect(existing).toMatchObject({ name: 'Дубль за телефоном', email: 'new@ex.com', taxId: '14360570', phone: '0441112233' });

    const done = (await api(app).post(`${V}/imports/${jobId}/finish`).set(bearer(owner)).expect(200)).body;
    expect(done).toMatchObject({ status: 'completed', created: 1, updated: 2, skipped: 0, failed: 2 });
    expect(done.errors.map((e: { n: number }) => e.n)).toEqual([5, 6]);
    await api(app).post(`${V}/imports/${jobId}/rows`).set(bearer(owner)).send({ rows: companyRows.slice(0, 1) }).expect(409);
    const list = (await api(app).get(`${V}/imports`).set(bearer(owner)).expect(200)).body;
    expect(list[0]).toMatchObject({ id: jobId, fileName: 'clients.xlsx', createdByName: 'Олена Коваль' });
  });

  it('imports contacts, links or creates their companies and splits full names', async () => {
    const job = (await api(app).post(`${V}/imports`).set(bearer(owner)).send({ entity: 'contact', duplicates: 'skip', fileName: 'people.csv', totalRows: 4 }).expect(201)).body;
    const res: R[] = (await api(app).post(`${V}/imports/${job.id}/rows`).set(bearer(owner)).send({ rows: [
      row(2, { fullName: 'Шевченко Ірина Петрівна', email: 'iryna@ex.com', company: '01234504', companyRole: 'Директор', birthday: '05.03.1990', consentMarketing: 'так' }),
      row(3, { firstName: 'Петро', phone: '+380 67 000 11 22', company: 'Зовсім нова компанія' }),
      row(4, { fullName: 'Дубль', email: 'IRYNA@ex.com' }),
      row(5, { position: 'Без імені' }),
    ] }).expect(200)).body.results;
    expect(res.map((x) => x.status)).toEqual(['created', 'created', 'skipped', 'failed']);
    expect(res[3]!.errors).toEqual({ firstName: 'contact_name_required' });
    const iryna = (await api(app).get(`${V}/contacts/${res[0]!.id}`).set(bearer(owner))).body;
    expect(iryna).toMatchObject({ lastName: 'Шевченко', firstName: 'Ірина', middleName: 'Петрівна', birthday: '1990-03-05', consentMarketing: true });
    expect(iryna.companies).toMatchObject([{ name: 'ТОВ Нова', role: 'Директор' }]);
    const petro = (await api(app).get(`${V}/contacts/${res[1]!.id}`).set(bearer(owner))).body;
    expect(petro.companies).toMatchObject([{ name: 'Зовсім нова компанія' }]);
    await api(app).post(`${V}/imports/${job.id}/finish`).set(bearer(owner)).expect(200);

    // undo removes the contacts and the company created for them, not the companies that existed
    const undone = (await api(app).post(`${V}/imports/${job.id}/undo`).set(bearer(owner)).expect(200)).body;
    expect(undone.status).toBe('undone');
    await api(app).get(`${V}/contacts/${res[0]!.id}`).set(bearer(owner)).expect(404);
    expect((await api(app).get(`${V}/companies?q=Зовсім`).set(bearer(owner))).body.total).toBe(0);
    expect((await api(app).get(`${V}/companies?q=ТОВ Нова`).set(bearer(owner))).body.total).toBe(1);
    await api(app).post(`${V}/imports/${job.id}/undo`).set(bearer(owner)).expect(409);
  });

  it('is only for members allowed to import; unknown tags need the right to manage tags', async () => {
    const roles = (await api(app).get(`${V}/roles`).set(bearer(owner))).body as { id: string; systemKey: string | null }[];
    const emp = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    await api(app).post(`${V}/imports/preview`).set(bearer(emp)).send({ entity: 'company', rows: companyRows.slice(0, 1) }).expect(403);
    const role = await api(app).post(`${V}/roles`).set(bearer(owner))
      .send({ name: 'Імпорт', permissions: ['crm.client.read', 'crm.client.create', 'crm.client.update', 'crm.client.import'] }).expect(201);
    const imp = await addMember(app, owner, [role.body.id]);
    const r: R[] = (await api(app).post(`${V}/imports/preview`).set(bearer(imp)).send({ entity: 'company', rows: [row(2, { name: 'Тег', tags: 'Невідомий' }), row(3, { name: 'Ок', tags: 'vip' })] }).expect(200)).body.results;
    expect(r.map((x) => [x.status, x.errors])).toEqual([['failed', { tags: 'import_tag_unknown' }], ['created', undefined]]);
    // someone else's job cannot be continued
    await api(app).post(`${V}/imports/${jobId}/rows`).set(bearer(imp)).send({ rows: companyRows.slice(0, 1) }).expect(403);
  });
});
