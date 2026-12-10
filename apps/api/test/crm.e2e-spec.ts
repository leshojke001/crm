import { INestApplication } from '@nestjs/common';
import { addMember, api, bearer, bootApp, dbAs, register, Session } from './helpers';

interface Role { id: string; systemKey: string | null; permissions: string[]; scopes: Record<string, string> }

describe('CRM clients: companies, contacts, tags, custom fields, timeline, scopes', () => {
  let app: INestApplication;
  let owner: Session;
  let roles: Role[];
  const V = '/api/v1';
  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Clients Co', name: 'Owner' });
    roles = (await api(app).get(`${V}/roles`).set(bearer(owner))).body;
  });
  afterAll(async () => { await app.close(); });
  const roleId = (key: string) => roles.find((r) => r.systemKey === key)!.id;

  it('creates a company with validation, tags and custom fields', async () => {
    const vip = await api(app).post(`${V}/tags`).set(bearer(owner)).send({ name: 'VIP', color: 'amber' }).expect(201);
    expect((await api(app).post(`${V}/tags`).set(bearer(owner)).send({ name: 'vip' }).expect(409)).body.error.code).toBe('tag_name_taken');
    await api(app).post(`${V}/custom-fields`).set(bearer(owner)).send({ entityType: 'company', key: 'segment', label: 'Сегмент', dataType: 'select', options: ['Опт', 'Роздріб'], isRequired: true }).expect(201);
    await api(app).post(`${V}/custom-fields`).set(bearer(owner)).send({ entityType: 'company', key: 'employees', label: 'Працівників', dataType: 'number' }).expect(201);
    expect((await api(app).post(`${V}/custom-fields`).set(bearer(owner)).send({ entityType: 'company', key: 'x', label: 'X', dataType: 'select' }).expect(400)).body.error.details[0].message).toBe('field_options_required');

    const bad = await api(app).post(`${V}/companies`).set(bearer(owner)).send({ name: 'ТОВ Ромашка', taxId: '12345670', website: 'not a site' }).expect(400);
    expect(bad.body.error.details.map((d: { message: string }) => d.message).sort()).toEqual(['edrpou_invalid', 'url_invalid']);
    const noField = await api(app).post(`${V}/companies`).set(bearer(owner)).send({ name: 'ТОВ Ромашка' }).expect(400);
    expect(noField.body.error.details).toEqual([{ path: 'customFields.segment', code: 'custom', message: 'field_required' }]);
    const wrong = await api(app).post(`${V}/companies`).set(bearer(owner)).send({ name: 'ТОВ Ромашка', customFields: { segment: 'VIP', foo: 1, employees: 'багато' } }).expect(400);
    expect(wrong.body.error.details.map((d: { message: string }) => d.message).sort()).toEqual(['field_number_invalid', 'field_option_invalid', 'field_unknown']);

    const c = await api(app).post(`${V}/companies`).set(bearer(owner)).send({
      name: 'ТОВ Ромашка', taxId: '1436 0570', website: 'romashka.ua', email: 'Info@Romashka.UA', phone: '+380 44 123 45 67',
      tagIds: [vip.body.id], customFields: { segment: 'Опт', employees: '25' },
    }).expect(201);
    expect(c.body).toMatchObject({
      name: 'ТОВ Ромашка', taxId: '14360570', website: 'https://romashka.ua', email: 'info@romashka.ua', ownerName: 'Owner',
      customFields: { segment: 'Опт', employees: 25 }, tags: [{ name: 'VIP', color: 'amber' }], canEdit: true, canDelete: true, contacts: [],
    });
    const dup = await api(app).post(`${V}/companies`).set(bearer(owner)).send({ name: 'Дубль', taxId: '14360570', customFields: { segment: 'Опт' } }).expect(409);
    expect(dup.body.error.code).toBe('company_tax_id_taken');

    // partial update: only the sent fields change; clearing a required field is refused
    const upd = await api(app).patch(`${V}/companies/${c.body.id}`).set(bearer(owner)).send({ phone: '+380 67 000 00 00', customFields: { employees: null } }).expect(200);
    expect(upd.body).toMatchObject({ name: 'ТОВ Ромашка', isCustomer: true, customFields: { segment: 'Опт' }, tags: [{ name: 'VIP' }] });
    expect(upd.body.customFields).not.toHaveProperty('employees');
    await api(app).patch(`${V}/companies/${c.body.id}`).set(bearer(owner)).send({ customFields: { segment: '' } }).expect(400);
    const log = (await api(app).get(`${V}/audit-log?limit=10`).set(bearer(owner))).body.items;
    expect(log.find((i: { action: string }) => i.action === 'company.updated').changes).toMatchObject({ phone: { from: '+380 44 123 45 67', to: '+380 67 000 00 00' } });
  });

  it('lists with search, filters, sorting and pagination', async () => {
    for (const n of ['Альфа Трейд', 'Бета Логістик', 'Гама Агро']) {
      await api(app).post(`${V}/companies`).set(bearer(owner)).send({ name: n, isSupplier: n.startsWith('Б'), customFields: { segment: 'Роздріб' } }).expect(201);
    }
    const byName = (await api(app).get(`${V}/companies?q=трейд`).set(bearer(owner)).expect(200)).body;
    expect(byName.items.map((i: { name: string }) => i.name)).toEqual(['Альфа Трейд']);
    const byPhone = (await api(app).get(`${V}/companies?q=067 000`).set(bearer(owner))).body;
    expect(byPhone.items.map((i: { name: string }) => i.name)).toEqual(['ТОВ Ромашка']);
    expect((await api(app).get(`${V}/companies?q=100%25`).set(bearer(owner))).body.total).toBe(0); // LIKE wildcards are escaped
    const suppliers = (await api(app).get(`${V}/companies?kind=supplier`).set(bearer(owner))).body;
    expect(suppliers.items.map((i: { name: string }) => i.name)).toEqual(['Бета Логістик']);
    const page = (await api(app).get(`${V}/companies?sort=name&limit=2&page=2`).set(bearer(owner))).body;
    expect(page).toMatchObject({ total: 4, page: 2, limit: 2 });
    expect(page.items.map((i: { name: string }) => i.name)).toEqual(['Гама Агро', 'ТОВ Ромашка']);
    const [vip] = (await api(app).get(`${V}/tags`).set(bearer(owner))).body;
    expect(vip.usage).toBe(1);
    expect((await api(app).get(`${V}/companies?tagId=${vip.id}`).set(bearer(owner))).body.total).toBe(1);
  });

  it('links contact persons to companies', async () => {
    const [company] = (await api(app).get(`${V}/companies?q=Ромашка`).set(bearer(owner))).body.items;
    expect((await api(app).post(`${V}/contacts`).set(bearer(owner)).send({ position: 'Директор' }).expect(400)).body.error.details[0].message).toBe('contact_name_required');
    const ivan = await api(app).post(`${V}/contacts`).set(bearer(owner)).send({
      firstName: 'Іван', lastName: 'Петренко', phone: '+380501112233', email: 'ivan@romashka.ua', companyId: company.id, companyRole: 'Директор', consentMarketing: true,
    }).expect(201);
    expect(ivan.body.companies).toEqual([{ id: company.id, name: 'ТОВ Ромашка', role: 'Директор', isPrimary: true }]);
    expect(ivan.body.consentAt).not.toBeNull();
    const olga = await api(app).post(`${V}/contacts`).set(bearer(owner)).send({ firstName: 'Ольга', lastName: 'Коваль' }).expect(201);
    await api(app).post(`${V}/companies/${company.id}/contacts`).set(bearer(owner)).send({ contactId: olga.body.id, role: 'Бухгалтер', isPrimary: true }).expect(201);
    expect((await api(app).post(`${V}/companies/${company.id}/contacts`).set(bearer(owner)).send({ contactId: olga.body.id }).expect(409)).body.error.code).toBe('contact_already_linked');
    const card = (await api(app).get(`${V}/companies/${company.id}`).set(bearer(owner))).body;
    expect(card.contacts.map((c: { firstName: string; isPrimary: boolean }) => [c.firstName, c.isPrimary])).toEqual([['Ольга', true], ['Іван', false]]);
    expect((await api(app).get(`${V}/companies?q=Ромашка`).set(bearer(owner))).body.items[0].contactCount).toBe(2);
    expect((await api(app).get(`${V}/contacts?companyId=${company.id}&sort=name`).set(bearer(owner))).body.items.map((c: { lastName: string }) => c.lastName)).toEqual(['Коваль', 'Петренко']);
    expect((await api(app).get(`${V}/contacts?q=петренко іван`).set(bearer(owner))).body.total).toBe(1);
    await api(app).delete(`${V}/companies/${company.id}/contacts/${olga.body.id}`).set(bearer(owner)).expect(204);
    // a deleted contact disappears from lists and cards
    await api(app).delete(`${V}/contacts/${ivan.body.id}`).set(bearer(owner)).expect(204);
    await api(app).get(`${V}/contacts/${ivan.body.id}`).set(bearer(owner)).expect(404);
    expect((await api(app).get(`${V}/companies/${company.id}`).set(bearer(owner))).body.contacts).toEqual([]);
  });

  it('keeps notes and interaction history', async () => {
    const [company] = (await api(app).get(`${V}/companies?q=Альфа`).set(bearer(owner))).body.items;
    await api(app).post(`${V}/notes`).set(bearer(owner)).send({ body: 'x' }).expect(400);
    const n1 = await api(app).post(`${V}/notes`).set(bearer(owner)).send({ companyId: company.id, body: 'Цікавляться оптом' }).expect(201);
    await api(app).post(`${V}/notes`).set(bearer(owner)).send({ companyId: company.id, body: 'Реквізити в договорі', isPinned: true }).expect(201);
    await api(app).post(`${V}/activities`).set(bearer(owner)).send({ companyId: company.id, kind: 'call', direction: 'out', subject: 'Дзвінок', durationMin: 5, occurredAt: '2026-01-01T10:00:00+02:00' }).expect(201);
    const tl = (await api(app).get(`${V}/timeline?companyId=${company.id}`).set(bearer(owner)).expect(200)).body;
    expect(tl.pinned.map((x: { body: string }) => x.body)).toEqual(['Реквізити в договорі']);
    expect(tl.items.map((x: { type: string }) => x.type)).toEqual(['note', 'activity']);
    expect(tl.items[0]).toMatchObject({ authorName: 'Owner', canEdit: true, canDelete: true });
    await api(app).patch(`${V}/notes/${n1.body.id}`).set(bearer(owner)).send({ body: 'Цікавляться оптом від 100 шт.' }).expect(200);
    await api(app).delete(`${V}/notes/${n1.body.id}`).set(bearer(owner)).expect(204);
    await api(app).delete(`${V}/activities/${tl.items[1].id}`).set(bearer(owner)).expect(204);
    expect((await api(app).get(`${V}/timeline?companyId=${company.id}`).set(bearer(owner))).body.items).toEqual([]);
  });

  it('by default employees see all clients', async () => {
    const emp = await addMember(app, owner, [roleId('employee')]);
    const all = (await api(app).get(`${V}/companies`).set(bearer(emp))).body;
    expect(all.total).toBe(4);
    const [foreign] = all.items;
    const card = (await api(app).get(`${V}/companies/${foreign.id}`).set(bearer(emp)).expect(200)).body;
    expect(card).toMatchObject({ canEdit: true, canDelete: false });
  });

  it('a role limited to own clients sees and edits only them; scopes are configurable per role', async () => {
    const own = await api(app).post(`${V}/roles`).set(bearer(owner)).send({
      name: 'Менеджер (свої клієнти)', permissions: ['crm.client.read', 'crm.client.create', 'crm.client.update', 'team.member.read'],
      scopes: { 'crm.client.read': 'own', 'crm.client.update': 'own' },
    }).expect(201);
    const emp = await addMember(app, owner, [own.body.id]);
    const emp2 = await addMember(app, owner, [own.body.id]);
    // employees create clients that become theirs
    const mine = await api(app).post(`${V}/companies`).set(bearer(emp)).send({ name: 'Клієнт працівника', customFields: { segment: 'Опт' } }).expect(201);
    expect(mine.body.ownerId).toBe(emp.memberId);
    expect(mine.body.canDelete).toBe(false);
    const list = (await api(app).get(`${V}/companies`).set(bearer(emp))).body;
    expect(list.items.map((i: { name: string }) => i.name)).toEqual(['Клієнт працівника']);
    const [foreign] = (await api(app).get(`${V}/companies?q=Альфа`).set(bearer(owner))).body.items;
    await api(app).get(`${V}/companies/${foreign.id}`).set(bearer(emp)).expect(404);
    await api(app).patch(`${V}/companies/${foreign.id}`).set(bearer(emp)).send({ name: 'Hack' }).expect(404);
    await api(app).post(`${V}/notes`).set(bearer(emp)).send({ companyId: foreign.id, body: 'x' }).expect(404);
    await api(app).delete(`${V}/companies/${mine.body.id}`).set(bearer(emp)).expect(403);
    await api(app).get(`${V}/companies/${mine.body.id}`).set(bearer(emp2)).expect(404);
    await api(app).post(`${V}/tags`).set(bearer(emp)).send({ name: 'Mine' }).expect(403);

    // handing a client over to a colleague
    await api(app).patch(`${V}/companies/${mine.body.id}`).set(bearer(emp)).send({ ownerId: emp2.memberId }).expect(200);
    await api(app).get(`${V}/companies/${mine.body.id}`).set(bearer(emp)).expect(404);
    await api(app).get(`${V}/companies/${mine.body.id}`).set(bearer(emp2)).expect(200);

    // department scope: a "head of sales" sees clients of everyone in their department (and below)
    const sales = await api(app).post(`${V}/departments`).set(bearer(owner)).send({ name: 'Продажі' }).expect(201);
    const sub = await api(app).post(`${V}/departments`).set(bearer(owner)).send({ name: 'Опт', parentId: sales.body.id }).expect(201);
    const head = await api(app).post(`${V}/roles`).set(bearer(owner)).send({
      name: 'Керівник продажів', permissions: ['crm.client.read', 'crm.client.update'], scopes: { 'crm.client.read': 'department', 'crm.client.update': 'own' },
    }).expect(201);
    expect(head.body.scopes).toEqual({ 'crm.client.read': 'department', 'crm.client.update': 'own' });
    const boss = await addMember(app, owner, [head.body.id]);
    await api(app).patch(`${V}/members/${boss.memberId}`).set(bearer(owner)).send({ departmentId: sales.body.id }).expect(200);
    await api(app).patch(`${V}/members/${emp2.memberId}`).set(bearer(owner)).send({ departmentId: sub.body.id }).expect(200);
    const seen = (await api(app).get(`${V}/companies`).set(bearer(boss))).body;
    expect(seen.items.map((i: { name: string }) => i.name)).toEqual(['Клієнт працівника']);
    const card = (await api(app).get(`${V}/companies/${mine.body.id}`).set(bearer(boss)).expect(200)).body;
    expect(card.canEdit).toBe(false);
    await api(app).patch(`${V}/companies/${mine.body.id}`).set(bearer(boss)).send({ name: 'Hack' }).expect(403);

    // anti-escalation: a role manager with 'own' scope cannot grant 'all'
    const mgr = await api(app).post(`${V}/roles`).set(bearer(owner)).send({
      name: 'Менеджер ролей', permissions: ['team.role.manage', 'team.role.read', 'crm.client.read'], scopes: { 'crm.client.read': 'own' },
    }).expect(201);
    const rm = await addMember(app, owner, [mgr.body.id]);
    const esc = await api(app).post(`${V}/roles`).set(bearer(rm)).send({ name: 'Escalate', permissions: ['crm.client.read'] }).expect(403);
    expect(esc.body.error.code).toBe('cannot_grant_more_than_own');
    await api(app).post(`${V}/roles`).set(bearer(rm)).send({ name: 'Ok', permissions: ['crm.client.read'], scopes: { 'crm.client.read': 'own' } }).expect(201);
    // changing only the scopes keeps the permission list
    const widened = await api(app).patch(`${V}/roles/${head.body.id}`).set(bearer(owner)).send({ scopes: { 'crm.client.read': 'all' } }).expect(200);
    expect(widened.body).toMatchObject({ permissions: ['crm.client.read', 'crm.client.update'], scopes: { 'crm.client.read': 'all', 'crm.client.update': 'own' } });
    expect((await api(app).get(`${V}/companies`).set(bearer(boss))).body.total).toBe(5);
  });

  it('isolates clients between organizations, also at the database level', async () => {
    const other = await register(app, { org: 'Other Clients' });
    expect((await api(app).get(`${V}/companies`).set(bearer(other))).body.total).toBe(0);
    const [c] = (await api(app).get(`${V}/companies`).set(bearer(owner))).body.items;
    await api(app).get(`${V}/companies/${c.id}`).set(bearer(other)).expect(404);
    await api(app).get(`${V}/timeline?companyId=${c.id}`).set(bearer(other)).expect(404);
    const [tag] = (await api(app).get(`${V}/tags`).set(bearer(owner))).body;
    expect((await api(app).post(`${V}/companies`).set(bearer(other)).send({ name: 'X Co', tagIds: [tag.id] }).expect(400)).body.error.code).toBe('tag_not_found');

    const db = await dbAs('app');
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [other.tenantId]);
      for (const t of ['companies', 'contacts', 'tags', 'custom_field_definitions', 'notes', 'activities', 'company_contacts', 'company_tags']) {
        const { rows } = await db.query(`SELECT count(*)::int AS n FROM app.${t} WHERE tenant_id = $1`, [owner.tenantId]);
        expect(rows[0].n).toBe(0);
      }
      await expect(db.query(`INSERT INTO app.companies (tenant_id, name) VALUES ($1, 'Injected')`, [owner.tenantId])).rejects.toThrow(/row-level security/);
      await db.query('ROLLBACK');
      // without a tenant context nothing is visible at all
      const { rows } = await db.query('SELECT count(*)::int AS n FROM app.companies');
      expect(rows[0].n).toBe(0);
    } finally {
      await db.end();
    }
  });

  it('removing a custom field removes its values; removing a tag unlinks it', async () => {
    const fields = (await api(app).get(`${V}/custom-fields?entityType=company`).set(bearer(owner))).body;
    const seg = fields.find((f: { key: string }) => f.key === 'segment');
    await api(app).patch(`${V}/custom-fields/${seg.id}`).set(bearer(owner)).send({ options: ['Опт', 'Роздріб', 'Дистриб’ютор'] }).expect(200);
    await api(app).delete(`${V}/custom-fields/${seg.id}`).set(bearer(owner)).expect(204);
    const [c] = (await api(app).get(`${V}/companies?q=Ромашка`).set(bearer(owner))).body.items;
    const card = (await api(app).get(`${V}/companies/${c.id}`).set(bearer(owner))).body;
    expect(card.customFields).toEqual({});
    await api(app).delete(`${V}/tags/${card.tags[0].id}`).set(bearer(owner)).expect(204);
    expect((await api(app).get(`${V}/companies/${c.id}`).set(bearer(owner))).body.tags).toEqual([]);
  });
});
