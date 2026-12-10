import { INestApplication } from '@nestjs/common';
import { api, bearer, bootApp, register, Session, uniq } from './helpers';

describe('Company structure: legal entities, branches, departments', () => {
  let app: INestApplication;
  let owner: Session;
  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Structure Co' });
  });
  afterAll(async () => { await app.close(); });

  it('validates Ukrainian requisites and makes the first legal entity the default', async () => {
    const bad = await api(app).post('/api/v1/legal-entities').set(bearer(owner)).send({ name: 'ТОВ Тест', taxId: '12345670' }).expect(400);
    expect(bad.body.error.details[0]).toMatchObject({ path: 'taxId', message: 'edrpou_invalid' });
    const noVat = await api(app).post('/api/v1/legal-entities').set(bearer(owner)).send({ name: 'ТОВ Тест', taxId: '14360570', vatPayer: true }).expect(400);
    expect(noVat.body.error.details[0].message).toBe('vat_number_required');
    const badIban = await api(app).post('/api/v1/legal-entities').set(bearer(owner)).send({ name: 'ТОВ Тест', iban: 'UA00 0000' }).expect(400);
    expect(badIban.body.error.details[0].message).toBe('iban_invalid');

    const le = await api(app).post('/api/v1/legal-entities').set(bearer(owner)).send({
      name: 'ТОВ «Тест»', taxId: '1436 0570', vatPayer: true, vatNumber: '143605704658', iban: 'UA21 3223 1300 0002 6007 2335 6600 1', bankName: 'Банк',
    }).expect(201);
    expect(le.body).toMatchObject({ taxId: '14360570', iban: 'UA213223130000026007233566001', isDefault: true, currency: 'UAH', countryCode: 'UA', kind: 'company' });
    const dup = await api(app).post('/api/v1/legal-entities').set(bearer(owner)).send({ name: 'Інша', taxId: '14360570' }).expect(409);
    expect(dup.body.error.code).toBe('tax_id_taken');

    const fop = await api(app).post('/api/v1/legal-entities').set(bearer(owner)).send({ kind: 'fop', name: 'ФОП Іваненко', taxId: '12345' }).expect(400);
    expect(fop.body.error.details[0].message).toBe('rnokpp_invalid');
    const second = await api(app).post('/api/v1/legal-entities').set(bearer(owner)).send({ name: 'ТОВ Друга', isDefault: true }).expect(201);
    const list = (await api(app).get('/api/v1/legal-entities').set(bearer(owner)).expect(200)).body;
    expect(list.filter((x: { isDefault: boolean }) => x.isDefault).map((x: { id: string }) => x.id)).toEqual([second.body.id]);
    // archiving the default promotes another one
    await api(app).delete(`/api/v1/legal-entities/${second.body.id}`).set(bearer(owner)).expect(204);
    const after = (await api(app).get('/api/v1/legal-entities').set(bearer(owner))).body;
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: le.body.id, isDefault: true });
  });

  it('manages branches with one main branch and unique names', async () => {
    const [le] = (await api(app).get('/api/v1/legal-entities').set(bearer(owner))).body;
    const main = await api(app).post('/api/v1/branches').set(bearer(owner)).send({ name: 'Головний офіс', legalEntityId: le.id, address: 'Київ' }).expect(201);
    expect(main.body.isMain).toBe(true);
    const lviv = await api(app).post('/api/v1/branches').set(bearer(owner)).send({ name: 'Львів', phone: '+380 32 000 00 00' }).expect(201);
    expect(lviv.body.isMain).toBe(false);
    expect((await api(app).post('/api/v1/branches').set(bearer(owner)).send({ name: 'львів' }).expect(409)).body.error.code).toBe('branch_name_taken');
    await api(app).patch(`/api/v1/branches/${lviv.body.id}`).set(bearer(owner)).send({ isMain: true }).expect(200);
    const branches = (await api(app).get('/api/v1/branches').set(bearer(owner))).body;
    expect(branches.filter((b: { isMain: boolean }) => b.isMain).map((b: { id: string }) => b.id)).toEqual([lviv.body.id]);
    expect((await api(app).patch(`/api/v1/branches/${lviv.body.id}`).set(bearer(owner)).send({ isMain: false }).expect(400)).body.error.code).toBe('main_branch_required');
    // a legal entity with branches cannot be archived
    expect((await api(app).delete(`/api/v1/legal-entities/${le.id}`).set(bearer(owner)).expect(409)).body.error.code).toBe('legal_entity_in_use');
  });

  it('builds a department tree, prevents cycles and assigns members', async () => {
    const [branch] = (await api(app).get('/api/v1/branches').set(bearer(owner))).body;
    const me = (await api(app).get('/api/v1/me').set(bearer(owner))).body.current.memberId;
    const sales = await api(app).post('/api/v1/departments').set(bearer(owner)).send({ name: 'Продажі', branchId: branch.id, headMemberId: me }).expect(201);
    const b2b = await api(app).post('/api/v1/departments').set(bearer(owner)).send({ name: 'B2B', parentId: sales.body.id }).expect(201);
    const cycle = await api(app).patch(`/api/v1/departments/${sales.body.id}`).set(bearer(owner)).send({ parentId: b2b.body.id }).expect(400);
    expect(cycle.body.error.code).toBe('department_cycle');

    const upd = await api(app).patch(`/api/v1/members/${me}`).set(bearer(owner)).send({ branchId: branch.id, departmentId: sales.body.id }).expect(200);
    expect(upd.body).toMatchObject({ branchId: branch.id, departmentId: sales.body.id });
    const filtered = (await api(app).get(`/api/v1/members?departmentId=${sales.body.id}`).set(bearer(owner)).expect(200)).body;
    expect(filtered.map((m: { id: string }) => m.id)).toEqual([me]);
    const deps = (await api(app).get('/api/v1/departments').set(bearer(owner))).body;
    expect(deps.find((d: { id: string }) => d.id === sales.body.id).memberCount).toBe(1);

    // in use: cannot archive; mismatch between branch and department is rejected
    expect((await api(app).delete(`/api/v1/departments/${sales.body.id}`).set(bearer(owner)).expect(409)).body.error.code).toBe('department_in_use');
    expect((await api(app).delete(`/api/v1/branches/${branch.id}`).set(bearer(owner)).expect(409)).body.error.code).toBe('branch_in_use');
    const other = await api(app).post('/api/v1/branches').set(bearer(owner)).send({ name: uniq('Офіс') }).expect(201);
    const mm = await api(app).patch(`/api/v1/members/${me}`).set(bearer(owner)).send({ branchId: other.body.id }).expect(400);
    expect(mm.body.error.code).toBe('department_branch_mismatch');
    await api(app).delete(`/api/v1/departments/${b2b.body.id}`).set(bearer(owner)).expect(204);
    const log = (await api(app).get('/api/v1/audit-log?limit=100').set(bearer(owner))).body.items.map((i: { action: string }) => i.action);
    for (const a of ['legal_entity.created', 'branch.created', 'department.created', 'department.archived', 'member.updated']) expect(log).toContain(a);
  });

  it('structure is isolated per organization and management needs a permission', async () => {
    const other = await register(app, { org: 'Other Structure' });
    expect((await api(app).get('/api/v1/branches').set(bearer(other)).expect(200)).body).toEqual([]);
    const [branch] = (await api(app).get('/api/v1/branches').set(bearer(owner))).body;
    await api(app).patch(`/api/v1/branches/${branch.id}`).set(bearer(other)).send({ name: 'Hijack' }).expect(404);
    // referencing another organization's branch is impossible
    const otherMe = (await api(app).get('/api/v1/me').set(bearer(other))).body.current.memberId;
    await api(app).patch(`/api/v1/members/${otherMe}`).set(bearer(other)).send({ branchId: branch.id }).expect(404);

    const roles = (await api(app).get('/api/v1/roles').set(bearer(owner))).body;
    const employee = roles.find((r: { systemKey: string }) => r.systemKey === 'employee');
    expect(employee.permissions).not.toContain('org.structure.manage');
    const admin = roles.find((r: { systemKey: string }) => r.systemKey === 'admin');
    expect(admin.permissions).toContain('org.structure.manage');
  });

  it('a partial update changes only the fields that were sent', async () => {
    const co = await register(app, { org: 'Partial Co' });
    await api(app).patch('/api/v1/organization').set(bearer(co)).send({ baseCurrency: 'EUR', defaultLocale: 'en' }).expect(200);
    const org = await api(app).patch('/api/v1/organization').set(bearer(co)).send({ name: 'Partial Co 2' }).expect(200);
    expect(org.body).toMatchObject({ name: 'Partial Co 2', baseCurrency: 'EUR', defaultLocale: 'en' });

    const fop = await api(app).post('/api/v1/legal-entities').set(bearer(co)).send({ kind: 'fop', name: 'ФОП Петренко', currency: 'USD', vatPayer: true, vatNumber: '143605704658' }).expect(201);
    const renamed = await api(app).patch(`/api/v1/legal-entities/${fop.body.id}`).set(bearer(co)).send({ name: 'ФОП Петренко П.' }).expect(200);
    expect(renamed.body).toMatchObject({ kind: 'fop', currency: 'USD', vatPayer: true, isDefault: true });
    // the tax id of a ФОП is checked as РНОКПП even when the kind is not part of the update
    const bad = await api(app).patch(`/api/v1/legal-entities/${fop.body.id}`).set(bearer(co)).send({ taxId: '14360570' }).expect(400);
    expect(bad.body.error.details[0].message).toBe('rnokpp_invalid');
    expect((await api(app).patch(`/api/v1/legal-entities/${fop.body.id}`).set(bearer(co)).send({ vatPayer: false, vatNumber: null }).expect(200)).body.vatPayer).toBe(false);

    const main = await api(app).post('/api/v1/branches').set(bearer(co)).send({ name: 'Головний' }).expect(201);
    expect((await api(app).patch(`/api/v1/branches/${main.body.id}`).set(bearer(co)).send({ name: 'Центральний' }).expect(200)).body.isMain).toBe(true);

    const role = await api(app).post('/api/v1/roles').set(bearer(co)).send({ name: 'Бухгалтер', permissions: ['org.settings.read', 'audit.log.read'] }).expect(201);
    const r2 = await api(app).patch(`/api/v1/roles/${role.body.id}`).set(bearer(co)).send({ name: 'Головний бухгалтер' }).expect(200);
    expect(r2.body.permissions).toEqual(['audit.log.read', 'org.settings.read']);
  });
});
