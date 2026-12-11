import { INestApplication } from '@nestjs/common';
import type { Client } from 'pg';
import { FEATURE_CODES } from '@crm/shared';
import { addMember, api, bearer, bootApp, dbAs, register, Session, uniq } from './helpers';
import { BalanceService } from '../src/modules/platform/balance.service';
import { DatabaseService } from '../src/db/database.service';

const V = '/api/v1';

describe('Platform admin: plans and subscriptions', () => {
  let app: INestApplication;
  let db: Client;
  let admin: Session;
  let customer: Session;
  let planId: string;
  const get = (path: string, who: Session) => api(app).get(`${V}${path}`).set(bearer(who));
  const post = (path: string, body: object, who: Session) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object, who: Session) => api(app).patch(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object, who: Session) => api(app).put(`${V}${path}`).set(bearer(who)).send(body);
  const del = (path: string, who: Session) => api(app).delete(`${V}${path}`).set(bearer(who));

  beforeAll(async () => {
    app = await bootApp();
    db = await dbAs('owner');
    admin = await register(app, { org: 'Platform Owner Co', name: 'Platform Owner' });
    customer = await register(app, { org: `Customer ${uniq()}`, name: 'Customer' });
  });
  afterAll(async () => {
    await db.query('UPDATE platform.plans SET is_default = false WHERE is_default');
    await db.end();
    await app.close();
  });

  it('only platform admins open the panel', async () => {
    expect((await get('/platform/plans', admin).expect(403)).body.error.code).toBe('platform_admin_required');
    expect((await get('/me', admin).expect(200)).body.user.platformAdmin).toBe(false);
    await db.query('UPDATE platform.users SET is_platform_admin = true WHERE email = $1', [admin.email]);
    expect((await get('/me', admin).expect(200)).body.user.platformAdmin).toBe(true);
    await get('/platform/plans', admin).expect(200);
    expect((await get('/platform/organizations', customer).expect(403)).body.error.code).toBe('platform_admin_required');
  });

  it('creates plans with prices set by the owner; codes are unique', async () => {
    const code = uniq('basic');
    await post('/platform/plans', { code: 'Bad code!', name: 'X', priceMonth: 1 }, admin).expect(400);
    await post('/platform/plans', { code, name: 'X', priceMonth: -5 }, admin).expect(400);
    const res = await post('/platform/plans', {
      code, name: 'Базовий', priceMonth: '499,50', priceYear: 4990, features: ['orders', 'finance', 'orders'], maxMembers: 2,
    }, admin).expect(201);
    planId = res.body.id;
    expect(res.body).toMatchObject({ name: 'Базовий', priceMonth: 499.5, priceYear: 4990, features: ['orders', 'finance'], maxMembers: 2, currency: 'UAH', isDefault: false });
    expect((await post('/platform/plans', { code, name: 'Dup', priceMonth: 0 }, admin).expect(409)).body.error.code).toBe('plan_code_taken');
    const upd = await patch(`/platform/plans/${planId}`, { description: 'Для малого бізнесу' }, admin).expect(200);
    expect(upd.body).toMatchObject({ description: 'Для малого бізнесу', priceMonth: 499.5, features: ['orders', 'finance'], maxMembers: 2 });
    // Organizations can read the price list, never change it.
    await post('/platform/plans', { code: uniq('x'), name: 'X', priceMonth: 1 }, customer).expect(403);
  });

  it('an organization without a plan keeps every feature', async () => {
    const b = (await get('/billing', customer).expect(200)).body;
    expect(b.subscription).toBeNull();
    expect(b.features).toEqual(FEATURE_CODES);
    expect(b.plans.some((p: { id: string }) => p.id === planId)).toBe(true);
    await get('/analytics/sales?from=2026-01-01&to=2026-01-31', customer).expect(200);
    await get('/warehouses', customer).expect(200);
  });

  it('a plan closes features outside it for everyone, the owner included', async () => {
    await put(`/platform/organizations/${customer.tenantId}/subscription`, { planId, status: 'active', period: 'month', paidUntil: '2030-01-31' }, admin).expect(200);
    const me = (await get('/me', customer).expect(200)).body;
    expect(me.current.features).toEqual(['finance', 'orders']);
    expect(me.current.permissions).not.toContain('inventory.stock.read');
    expect(me.current.permissions).toContain('crm.client.read');
    expect((await get('/warehouses', customer).expect(403)).body.error.code).toBe('feature_not_in_plan');
    expect((await get('/analytics/team', customer).expect(403)).body.error.code).toBe('feature_not_in_plan');
    expect((await get('/accounting/entities', customer).expect(403)).body.error.code).toBe('feature_not_in_plan');
    await get('/orders', customer).expect(200);
    await get('/invoices', customer).expect(200);
    await get('/companies', customer).expect(200);
    const b = (await get('/billing', customer).expect(200)).body;
    expect(b.subscription).toMatchObject({ status: 'active', period: 'month', paidUntil: '2030-01-31', plan: { id: planId, name: 'Базовий' } });
    expect(b.usage).toEqual({ members: 1, maxMembers: 2 });
  });

  it('enforces the employee limit of the plan', async () => {
    const roles = (await get('/roles', customer).expect(200)).body as { id: string; systemKey: string | null }[];
    const employeeRole = roles.find((r) => r.systemKey === 'employee')!.id;
    const m = await addMember(app, customer, [employeeRole]);
    const res = await post('/invitations', { email: `${uniq()}@example.com`, roleIds: [employeeRole] }, customer).expect(409);
    expect(res.body.error.code).toBe('plan_member_limit');
    // Deactivating an employee frees a seat.
    await patch(`/members/${m.memberId}`, { status: 'disabled' }, customer).expect(200);
    await post('/invitations', { email: `${uniq()}@example.com`, roleIds: [employeeRole] }, customer).expect(201);
  });

  it('lists organizations with their plan, owner and size; logs admin actions', async () => {
    const list = (await get(`/platform/organizations?search=${encodeURIComponent('Customer')}&limit=200`, admin).expect(200)).body;
    const row = list.items.find((o: { id: string }) => o.id === customer.tenantId);
    expect(row).toMatchObject({ ownerEmail: customer.email, members: 1, subscription: { planId, planName: 'Базовий', status: 'active', paidUntil: '2030-01-31' } });
    expect(list.total).toBeGreaterThanOrEqual(1);
    const log = (await get(`/platform/log?organizationId=${customer.tenantId}`, admin).expect(200)).body;
    expect(log[0]).toMatchObject({ action: 'subscription.set', admin: admin.email });
  });

  it('a plan in use cannot be deleted; removing the plan restores every feature', async () => {
    expect((await del(`/platform/plans/${planId}`, admin).expect(409)).body.error.code).toBe('plan_in_use');
    await del(`/platform/organizations/${customer.tenantId}/subscription`, admin).expect(204);
    await get('/warehouses', customer).expect(200);
    await del(`/platform/plans/${planId}`, admin).expect(204);
    expect((await get('/platform/plans', admin).expect(200)).body.some((p: { id: string }) => p.id === planId)).toBe(false);
  });

  it('new organizations start on the default plan with its trial', async () => {
    const res = await post('/platform/plans', { code: uniq('trial'), name: 'Пробний', priceMonth: 0, features: FEATURE_CODES, trialDays: 14, isDefault: true }, admin).expect(201);
    expect(res.body.isDefault).toBe(true);
    await post('/platform/plans', { code: uniq('x'), name: 'X', priceMonth: 0, isDefault: true, isActive: false }, admin).expect(400);
    const fresh = await register(app, { org: `Fresh ${uniq()}` });
    const b = (await get('/billing', fresh).expect(200)).body;
    const until = new Date(Date.now() + 13 * 86400_000).toISOString().slice(0, 10);
    expect(b.subscription).toMatchObject({ status: 'trial', paidUntil: until, plan: { id: res.body.id } });
    // Only one default plan at a time.
    const second = await post('/platform/plans', { code: uniq('def2'), name: 'Другий', priceMonth: 0, features: FEATURE_CODES, isDefault: true }, admin).expect(201);
    const plans = (await get('/platform/plans', admin).expect(200)).body as { id: string; isDefault: boolean }[];
    expect(plans.filter((p) => p.isDefault).map((p) => p.id)).toEqual([second.body.id]);
    await patch(`/platform/plans/${second.body.id}`, { isDefault: false }, admin).expect(200);
  });

  it('the database keeps subscriptions and the admin log private to the platform', async () => {
    const appDb = await dbAs('app');
    try {
      await appDb.query('BEGIN');
      await appDb.query(`SELECT set_config('app.tenant_id', $1, true)`, [admin.tenantId]);
      const subs = await appDb.query('SELECT tenant_id FROM platform.subscriptions');
      expect(subs.rows.every((r) => r.tenant_id === admin.tenantId)).toBe(true);
      expect((await appDb.query('SELECT count(*)::int AS n FROM platform.admin_log')).rows[0].n).toBe(0);
      expect((await appDb.query('SELECT count(*)::int AS n FROM platform.tenants')).rows[0].n).toBe(1);
      await expect(appDb.query(`UPDATE platform.plans SET price_month = 0`)).resolves.toMatchObject({ rowCount: 0 });
      await appDb.query('ROLLBACK');
    } finally {
      await appDb.end();
    }
  });
});

describe('Manual subscription invoices, overdue and read-only mode', () => {
  let app: INestApplication;
  let db: Client;
  let admin: Session;
  let org: Session;
  let other: Session;
  let planId: string;
  const get = (path: string, who: Session) => api(app).get(`${V}${path}`).set(bearer(who));
  const post = (path: string, body: object, who: Session) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object, who: Session) => api(app).put(`${V}${path}`).set(bearer(who)).send(body);
  const patch = (path: string, body: object, who: Session) => api(app).patch(`${V}${path}`).set(bearer(who)).send(body);
  const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    app = await bootApp();
    db = await dbAs('owner');
    admin = await register(app, { org: 'Billing Owner Co' });
    await db.query('UPDATE platform.users SET is_platform_admin = true WHERE email = $1', [admin.email]);
    org = await register(app, { org: `Payer ${uniq()}` });
    other = await register(app, { org: `Other ${uniq()}` });
    planId = (await post('/platform/plans', { code: uniq('pro'), name: 'Про', priceMonth: 900, priceYear: null, features: FEATURE_CODES }, admin).expect(201)).body.id;
    await put('/platform/settings', { seller: { name: 'ФОП Власник', code: '1234567890', iban: 'UA213223130000026007233566001', bank: 'АТ Банк', address: 'Київ', details: 'Без ПДВ' }, invoiceDueDays: 3, graceDays: null }, admin).expect(200);
  });
  afterAll(async () => {
    await db.query(`UPDATE platform.settings SET data = jsonb_set(data, '{graceDays}', 'null')`);
    await db.end();
    await app.close();
  });

  it('an organization issues an invoice for a plan; the newest unpaid one replaces the previous', async () => {
    expect((await post('/billing/invoices', { planId, period: 'year' }, org).expect(400)).body.error.code).toBe('plan_no_yearly_price');
    const first = (await post('/billing/invoices', { planId, period: 'month' }, org).expect(201)).body;
    const inv = (await post('/billing/invoices', { planId, period: 'month' }, org).expect(201)).body;
    expect(inv).toMatchObject({ status: 'issued', amount: 900, currency: 'UAH', planName: 'Про', periodFrom: day(0), dueOn: day(3), seller: { name: 'ФОП Власник', details: 'Без ПДВ' } });
    expect(inv.number).toMatch(/^AQ-\d{4}-\d{5}$/);
    expect((await get(`/billing/invoices/${first.id}`, org).expect(200)).body.status).toBe('canceled');
    await get(`/billing/invoices/${inv.id}`, other).expect(404);
    const b = (await get('/billing', org).expect(200)).body;
    expect(b.invoices.map((i: { id: string }) => i.id)).toEqual([inv.id, first.id]);
    await post('/platform/invoices/' + inv.id + '/pay', { paidOn: day(0) }, org).expect(403);
  });

  it('the platform owner marks it paid: the subscription runs to the end of the invoiced period', async () => {
    const [inv] = (await get(`/platform/invoices?organizationId=${org.tenantId}&status=issued`, admin).expect(200)).body;
    const paid = (await post(`/platform/invoices/${inv.id}/pay`, { paidOn: day(0), note: 'п/д 15' }, admin).expect(200)).body;
    expect(paid).toMatchObject({ status: 'paid', paidOn: day(0), note: 'п/д 15' });
    expect((await post(`/platform/invoices/${inv.id}/cancel`, {}, admin).expect(409)).body.error.code).toBe('invoice_not_open');
    const b = (await get('/billing', org).expect(200)).body;
    expect(b.subscription).toMatchObject({ status: 'active', paidUntil: inv.periodTo, plan: { id: planId } });
    expect(b.status).toBe('active');
    // The next invoice continues right after the paid period.
    const next = (await post('/billing/invoices', { planId, period: 'month' }, org).expect(201)).body;
    const after = new Date(Date.parse(`${inv.periodTo}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
    expect(next.periodFrom).toBe(after);
    await post(`/billing/invoices/${next.id}/cancel`, {}, org).expect(200);
  });

  it('an unpaid period makes the subscription past due, then read-only after the grace period; paying restores it', async () => {
    await put(`/platform/organizations/${org.tenantId}/subscription`, { planId, status: 'active', period: 'month', paidUntil: day(-2) }, admin).expect(200);
    const r1 = (await post('/platform/billing/check', {}, admin).expect(200)).body;
    expect(r1.pastDue).toBeGreaterThanOrEqual(1);
    expect((await get('/billing', org).expect(200)).body).toMatchObject({ status: 'past_due', subscription: { status: 'past_due' } });
    await post('/companies', { name: 'Ще можна' }, org).expect(201);

    await put('/platform/settings', { seller: { name: 'ФОП Власник' }, invoiceDueDays: 3, graceDays: 1 }, admin).expect(200);
    const r2 = (await post('/platform/billing/check', {}, admin).expect(200)).body;
    expect(r2.suspended).toBeGreaterThanOrEqual(1);
    expect((await get('/me', org).expect(200)).body.current.organization.status).toBe('suspended');
    expect((await post('/companies', { name: 'Не можна' }, org).expect(403)).body.error.code).toBe('organization_suspended');
    await get('/companies', org).expect(200);

    const inv = (await post('/billing/invoices', { planId, period: 'month' }, org).expect(201)).body;
    expect(inv.periodFrom).toBe(day(0));
    await post(`/platform/invoices/${inv.id}/pay`, { paidOn: day(0) }, admin).expect(200);
    expect((await get('/billing', org).expect(200)).body).toMatchObject({ status: 'active', subscription: { status: 'active', paidUntil: inv.periodTo } });
    await post('/companies', { name: 'Знову можна' }, org).expect(201);
  });

  it('the platform owner can suspend and resume an organization by hand', async () => {
    await patch(`/platform/organizations/${other.tenantId}`, { status: 'suspended' }, admin).expect(200);
    expect((await post('/companies', { name: 'ТОВ Інша' }, other).expect(403)).body.error.code).toBe('organization_suspended');
    await patch(`/platform/organizations/${other.tenantId}`, { status: 'active' }, admin).expect(200);
    await post('/companies', { name: 'ТОВ Інша' }, other).expect(201);
    const log = (await get(`/platform/log?organizationId=${other.tenantId}`, admin).expect(200)).body;
    expect(log.map((l: { action: string }) => l.action)).toEqual(['organization.resumed', 'organization.suspended']);
  });
});

describe('Organization balance for paid services', () => {
  let app: INestApplication;
  let db: Client;
  let admin: Session;
  let org: Session;
  const get = (path: string, who: Session) => api(app).get(`${V}${path}`).set(bearer(who));
  const post = (path: string, body: object, who: Session) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object, who: Session) => api(app).put(`${V}${path}`).set(bearer(who)).send(body);
  const day = () => new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    app = await bootApp();
    db = await dbAs('owner');
    admin = await register(app, { org: 'Balance Owner Co' });
    await db.query('UPDATE platform.users SET is_platform_admin = true WHERE email = $1', [admin.email]);
    org = await register(app, { org: `Balance ${uniq()}` });
    await put('/platform/settings', { seller: { name: 'ФОП Власник' }, invoiceDueDays: 5, graceDays: null, balanceCurrency: 'UAH', minTopup: 200, usagePrices: { sms: 1.5 } }, admin).expect(200);
  });
  afterAll(async () => {
    await db.query(`UPDATE platform.settings SET data = data - 'usagePrices' - 'minTopup'`);
    await db.end();
    await app.close();
  });

  it('starts at zero; a top-up is an invoice credited when the platform owner marks it paid', async () => {
    expect((await get('/billing/balance', org).expect(200)).body).toMatchObject({ balance: 0, overdraftLimit: 0, currency: 'UAH', minTopup: 200, prices: { sms: 1.5 }, transactions: [] });
    expect((await post('/billing/topups', { amount: 50 }, org).expect(400)).body.error.code).toBe('topup_too_small');
    const inv = (await post('/billing/topups', { amount: '500,00' }, org).expect(201)).body;
    expect(inv).toMatchObject({ kind: 'topup', amount: 500, status: 'issued', planId: null });
    await post(`/platform/invoices/${inv.id}/pay`, { paidOn: day() }, admin).expect(200);
    const b = (await get('/billing/balance', org).expect(200)).body;
    expect(b.balance).toBe(500);
    expect(b.transactions[0]).toMatchObject({ kind: 'topup', amount: 500, description: inv.number });
    // A top-up does not touch the subscription.
    expect((await get('/billing', org).expect(200)).body.subscription).toBeNull();
  });

  it('usage charges are append-only, idempotent and never go below the overdraft', async () => {
    const svc = app.get(BalanceService);
    const dbs = app.get(DatabaseService);
    const run = <T>(fn: () => Promise<T>) => dbs.transaction({ tenantId: org.tenantId }, fn);
    expect(await run(() => svc.charge({ tenantId: org.tenantId!, metric: 'sms', quantity: 2, description: 'SMS', idempotencyKey: 'm1' }))).toEqual({ charged: 3 });
    expect(await run(() => svc.charge({ tenantId: org.tenantId!, metric: 'sms', quantity: 2, description: 'SMS', idempotencyKey: 'm1' }))).toEqual({ charged: 0 });
    await expect(run(() => svc.charge({ tenantId: org.tenantId!, metric: 'sms', quantity: 1000, description: 'SMS' }))).rejects.toMatchObject({ code: 'balance_insufficient' });
    expect((await get('/billing/balance', org).expect(200)).body.balance).toBe(497);
    // The organization cannot credit itself or rewrite the ledger.
    const appDb = await dbAs('app');
    try {
      await appDb.query('BEGIN');
      await appDb.query(`SELECT set_config('app.tenant_id', $1, true)`, [org.tenantId]);
      await expect(appDb.query(`INSERT INTO platform.balance_transactions (tenant_id, kind, amount, description) VALUES ($1, 'topup', 1000, 'x')`, [org.tenantId])).rejects.toThrow();
      await appDb.query('ROLLBACK');
      await appDb.query('BEGIN');
      await appDb.query(`SELECT set_config('app.tenant_id', $1, true)`, [org.tenantId]);
      await expect(appDb.query(`UPDATE platform.tenant_balances SET balance = 1000000`)).rejects.toThrow();
      await appDb.query('ROLLBACK');
    } finally {
      await appDb.end();
    }
  });

  it('the platform owner adjusts the balance and allows an overdraft', async () => {
    expect((await post(`/platform/organizations/${org.tenantId}/balance/adjustments`, { amount: -1000, description: 'Помилка' }, admin).expect(409)).body.error.code).toBe('balance_insufficient');
    await put(`/platform/organizations/${org.tenantId}/balance/overdraft`, { overdraftLimit: 600 }, admin).expect(200);
    const b = (await post(`/platform/organizations/${org.tenantId}/balance/adjustments`, { amount: '-1000', description: 'Корекція' }, admin).expect(201)).body;
    expect(b).toMatchObject({ balance: -503, overdraftLimit: 600 });
    expect(b.transactions[0]).toMatchObject({ kind: 'adjustment', amount: -1000, description: 'Корекція' });
    await post(`/platform/organizations/${org.tenantId}/balance/adjustments`, { amount: 0, description: 'x' }, admin).expect(400);
    await post(`/platform/organizations/${org.tenantId}/balance/adjustments`, { amount: 10, description: 'x' }, org).expect(403);
    const list = (await get(`/platform/organizations?search=${encodeURIComponent('Balance')}&limit=200`, admin).expect(200)).body;
    expect(list.items.find((o: { id: string }) => o.id === org.tenantId).balance).toBe(-503);
  });
});
