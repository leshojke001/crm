import { INestApplication } from '@nestjs/common';
import { PERMISSION_CODES } from '@crm/shared';
import { api, bearer, bootApp, dbAs, register, uniq } from './helpers';

describe('Organizations and tenant isolation', () => {
  let app: INestApplication;
  beforeAll(async () => { app = await bootApp(); });
  afterAll(async () => { await app.close(); });

  it('a user can own several organizations and switch between them', async () => {
    const s = await register(app, { org: 'First Org' });
    const created = await api(app).post('/api/v1/organizations').set(bearer(s)).send({ name: 'Second Org', baseCurrency: 'EUR', defaultLocale: 'en' }).expect(201);
    expect(created.body).toMatchObject({ name: 'Second Org', baseCurrency: 'EUR', defaultLocale: 'en', slug: expect.stringMatching(/^second-org/) });
    const list = await api(app).get('/api/v1/organizations').set(bearer(s)).expect(200);
    expect(list.body.map((o: { name: string }) => o.name).sort()).toEqual(['First Org', 'Second Org']);

    const sw = await api(app).post('/api/v1/auth/switch-organization').set(bearer(s)).send({ tenantId: created.body.id }).expect(200);
    const org = await api(app).get('/api/v1/organization').set(bearer(sw.body.accessToken)).expect(200);
    expect(org.body.id).toBe(created.body.id);
    // the refresh token remembers the organization
    const r = await api(app).post('/api/v1/auth/refresh').set('Cookie', s.cookie).expect(200);
    expect(r.body.tenantId).toBe(created.body.id);
  });

  it('generates unique slugs and rejects a taken explicit slug', async () => {
    const a = await register(app, { org: 'Same Name' });
    const b = await register(app, { org: 'Same Name' });
    const sa = (await api(app).get('/api/v1/organization').set(bearer(a))).body.slug;
    const sb = (await api(app).get('/api/v1/organization').set(bearer(b))).body.slug;
    expect(sa).not.toBe(sb);
    const slug = uniq('slug').toLowerCase();
    await api(app).post('/api/v1/organizations').set(bearer(a)).send({ name: 'X1', slug }).expect(201);
    const dup = await api(app).post('/api/v1/organizations').set(bearer(b)).send({ name: 'X2', slug }).expect(409);
    expect(dup.body.error.code).toBe('slug_taken');
  });

  it('cannot switch into or read an organization the user does not belong to', async () => {
    const a = await register(app, { org: 'Alpha' });
    const b = await register(app, { org: 'Beta' });
    const res = await api(app).post('/api/v1/auth/switch-organization').set(bearer(b)).send({ tenantId: a.tenantId }).expect(403);
    expect(res.body.error.code).toBe('membership_inactive');
    const members = await api(app).get('/api/v1/members').set(bearer(b)).expect(200);
    expect(members.body).toHaveLength(1);
    expect(members.body[0].email).toBe(b.email);
  });

  it('requires a selected organization for tenant endpoints', async () => {
    const s = await register(app); // no organization
    const res = await api(app).get('/api/v1/members').set(bearer(s)).expect(403);
    expect(res.body.error.code).toBe('organization_required');
    expect((await api(app).get('/api/v1/me').set(bearer(s)).expect(200)).body.current).toBeNull();
  });

  it('updates organization settings with validation and audit', async () => {
    const s = await register(app, { org: 'Settings Co' });
    const res = await api(app).patch('/api/v1/organization').set(bearer(s)).send({ name: 'Settings Co LLC', baseCurrency: 'USD', timezone: 'Europe/Warsaw' }).expect(200);
    expect(res.body).toMatchObject({ name: 'Settings Co LLC', baseCurrency: 'USD', timezone: 'Europe/Warsaw' });
    await api(app).patch('/api/v1/organization').set(bearer(s)).send({ timezone: 'Mars/Base' }).expect(400);
    await api(app).patch('/api/v1/organization').set(bearer(s)).send({ baseCurrency: 'RUB' }).expect(400);
    const log = await api(app).get('/api/v1/audit-log').set(bearer(s)).expect(200);
    const upd = log.body.items.find((i: { action: string }) => i.action === 'organization.updated');
    expect(upd.changes.baseCurrency).toEqual({ from: 'UAH', to: 'USD' });
  });

  describe('database-level isolation (RLS) for the application role', () => {
    it('sees nothing without a tenant context and only its own tenant with one', async () => {
      const a = await register(app, { org: 'RLS A' });
      const b = await register(app, { org: 'RLS B' });
      const db = await dbAs('app');
      try {
        await db.query('begin');
        expect((await db.query('select * from app.members')).rowCount).toBe(0);
        expect((await db.query('select * from app.roles')).rowCount).toBe(0);
        expect((await db.query('select * from platform.tenants')).rowCount).toBe(0);
        await db.query("select set_config('app.tenant_id', $1, true)", [a.tenantId]);
        const tenants = (await db.query('select distinct tenant_id from app.members')).rows.map((r) => r.tenant_id);
        expect(tenants).toEqual([a.tenantId]);
        expect((await db.query('select id from platform.tenants')).rows).toEqual([{ id: a.tenantId }]);
        // writing into another tenant is rejected by the policy
        await expect(db.query("insert into app.roles (tenant_id, name) values ($1, 'Hack')", [b.tenantId])).rejects.toThrow(/row-level security/);
      } finally {
        await db.query('rollback');
        await db.end();
      }
    });

    it('cannot change or delete the audit log', async () => {
      const a = await register(app, { org: 'Audit RLS' });
      const db = await dbAs('app');
      try {
        await db.query('begin');
        await db.query("select set_config('app.tenant_id', $1, true)", [a.tenantId]);
        await expect(db.query('delete from app.audit_log')).rejects.toThrow(/permission denied/);
      } finally {
        await db.query('rollback');
        await db.end();
      }
    });

    it('every table with tenant_id has forced RLS', async () => {
      const db = await dbAs('owner');
      const { rows } = await db.query(`
        select c.relnamespace::regnamespace::text || '.' || c.relname as tbl, c.relrowsecurity, c.relforcerowsecurity
          from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
         where c.relnamespace in ('app'::regnamespace, 'platform'::regnamespace)
           and c.relkind in ('r','p') and not c.relispartition and c.relname <> 'refresh_tokens'`);
      await db.end();
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect({ tbl: r.tbl, rls: r.relrowsecurity && r.relforcerowsecurity }).toEqual({ tbl: r.tbl, rls: true });
    });

    it('the API role cannot bypass RLS', async () => {
      const db = await dbAs('app');
      const { rows } = await db.query('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');
      await db.end();
      expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    });

    it('the permission catalog in code matches the database', async () => {
      const db = await dbAs('owner');
      const { rows } = await db.query('select code from platform.permissions order by code');
      await db.end();
      expect(rows.map((r) => r.code)).toEqual([...PERMISSION_CODES].sort());
    });
  });
});
