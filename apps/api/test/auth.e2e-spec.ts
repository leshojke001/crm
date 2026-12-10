import { INestApplication } from '@nestjs/common';
import { api, bearer, bootApp, dbAs, lastLink, login, PASSWORD, register, tokenFrom, uniq } from './helpers';

describe('Auth', () => {
  let app: INestApplication;
  beforeAll(async () => { app = await bootApp(); });
  afterAll(async () => { await app.close(); });

  it('health check reports the database', async () => {
    const res = await api(app).get('/api/v1/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'ok' });
  });

  it('registers a user with an organization and makes them its owner', async () => {
    const s = await register(app, { org: 'Тестова Компанія' });
    expect(s.tenantId).toBeTruthy();
    expect(s.cookie).toMatch(/^crm_rt=/);
    const me = await api(app).get('/api/v1/me').set(bearer(s)).expect(200);
    expect(me.body.user.email).toBe(s.email);
    expect(me.body.user.emailVerified).toBe(false);
    expect(me.body.organizations).toHaveLength(1);
    expect(me.body.organizations[0]).toMatchObject({ name: 'Тестова Компанія', slug: expect.stringMatching(/^testova-kompaniia/), baseCurrency: 'UAH', defaultLocale: 'uk' });
    expect(me.body.current.isOwner).toBe(true);
    expect(me.body.current.permissions).toContain('team.role.manage');
  });

  it('normalizes e-mail and rejects duplicates and weak passwords', async () => {
    const email = `${uniq()}@Example.com`;
    await api(app).post('/api/v1/auth/register').send({ email, password: PASSWORD, fullName: 'A B' }).expect(201);
    const dup = await api(app).post('/api/v1/auth/register').send({ email: email.toUpperCase(), password: PASSWORD, fullName: 'A B' }).expect(409);
    expect(dup.body.error.code).toBe('email_taken');
    const weak = await api(app).post('/api/v1/auth/register').send({ email: `${uniq()}@x.com`, password: 'short', fullName: 'A B' }).expect(400);
    expect(weak.body.error.code).toBe('validation_failed');
    await login(app, email.toLowerCase());
  });

  it('stores only an argon2id hash of the password', async () => {
    const s = await register(app);
    const db = await dbAs('owner');
    const { rows } = await db.query('select password_hash from platform.users where email = $1', [s.email]);
    await db.end();
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    expect(rows[0].password_hash).not.toContain(PASSWORD);
  });

  it('gives the same error for a wrong password and an unknown e-mail', async () => {
    const s = await register(app);
    const a = await api(app).post('/api/v1/auth/login').send({ email: s.email, password: 'Wrong-pass-1' }).expect(401);
    const b = await api(app).post('/api/v1/auth/login').send({ email: `${uniq()}@nobody.com`, password: 'Wrong-pass-1' }).expect(401);
    expect(a.body.error.code).toBe('invalid_credentials');
    expect(b.body.error.code).toBe('invalid_credentials');
  });

  it('locks the account after too many failed attempts', async () => {
    const s = await register(app);
    for (let i = 0; i < 5; i++) await api(app).post('/api/v1/auth/login').send({ email: s.email, password: 'Wrong-pass-1' }).expect(401);
    const locked = await api(app).post('/api/v1/auth/login').send({ email: s.email, password: PASSWORD }).expect(429);
    expect(locked.body.error.code).toBe('account_locked');
  });

  it('rejects missing, malformed and forged access tokens', async () => {
    expect((await api(app).get('/api/v1/me').expect(401)).body.error.code).toBe('token_missing');
    expect((await api(app).get('/api/v1/me').set(bearer('abc')).expect(401)).body.error.code).toBe('token_invalid');
    const s = await register(app);
    const [h, p] = s.token.split('.');
    const forged = `${h}.${p}.${Buffer.from('x'.repeat(32)).toString('base64url')}`;
    await api(app).get('/api/v1/me').set(bearer(forged)).expect(401);
  });

  it('rotates refresh tokens and revokes the session when an old one is reused', async () => {
    const s = await register(app, { org: 'Rotation' });
    const r1 = await api(app).post('/api/v1/auth/refresh').set('Cookie', s.cookie).expect(200);
    expect(r1.body.tenantId).toBe(s.tenantId);
    const newCookie = r1.headers['set-cookie']![0]!.split(';')[0]!;
    expect(newCookie).not.toBe(s.cookie);
    // replaying the first token = theft: the whole family is revoked
    const replay = await api(app).post('/api/v1/auth/refresh').set('Cookie', s.cookie).expect(401);
    expect(replay.body.error.code).toBe('session_reused');
    await api(app).post('/api/v1/auth/refresh').set('Cookie', newCookie).expect(401);
  });

  it('refuses refresh from a foreign origin', async () => {
    const s = await register(app);
    const res = await api(app).post('/api/v1/auth/refresh').set('Cookie', s.cookie).set('Origin', 'https://evil.example').expect(403);
    expect(res.body.error.code).toBe('origin_not_allowed');
    await api(app).post('/api/v1/auth/refresh').set('Cookie', s.cookie).set('Origin', 'http://app.test').expect(200);
  });

  it('logout revokes the refresh token', async () => {
    const s = await register(app);
    await api(app).post('/api/v1/auth/logout').set('Cookie', s.cookie).expect(204);
    await api(app).post('/api/v1/auth/refresh').set('Cookie', s.cookie).expect(401);
  });

  it('verifies e-mail with a one-time link', async () => {
    const s = await register(app);
    const token = tokenFrom(lastLink(app, s.email, '/verify-email'));
    await api(app).post('/api/v1/auth/verify-email').send({ token }).expect(204);
    expect((await api(app).get('/api/v1/me').set(bearer(s))).body.user.emailVerified).toBe(true);
    const again = await api(app).post('/api/v1/auth/verify-email').send({ token }).expect(400);
    expect(again.body.error.code).toBe('token_invalid_or_expired');
  });

  it('resets the password and signs out all sessions', async () => {
    const s = await register(app);
    await api(app).post('/api/v1/auth/forgot-password').send({ email: `${uniq()}@unknown.com` }).expect(204);
    await api(app).post('/api/v1/auth/forgot-password').send({ email: s.email }).expect(204);
    const token = tokenFrom(lastLink(app, s.email, '/reset-password'));
    await api(app).post('/api/v1/auth/reset-password').send({ token, password: 'NewPassw0rd!!' }).expect(204);
    await api(app).post('/api/v1/auth/refresh').set('Cookie', s.cookie).expect(401);
    await api(app).post('/api/v1/auth/login').send({ email: s.email, password: PASSWORD }).expect(401);
    await login(app, s.email, 'NewPassw0rd!!');
    await api(app).post('/api/v1/auth/reset-password').send({ token, password: 'OtherPassw0rd' }).expect(400);
  });

  it('changes the password after checking the current one, keeping this session', async () => {
    const s = await register(app);
    const other = await login(app, s.email);
    const bad = await api(app).post('/api/v1/auth/change-password').set(bearer(s)).send({ currentPassword: 'nope', newPassword: 'Another1pass' }).expect(400);
    expect(bad.body.error.code).toBe('current_password_invalid');
    await api(app).post('/api/v1/auth/change-password').set(bearer(s)).send({ currentPassword: PASSWORD, newPassword: 'Another1pass' }).expect(204);
    await api(app).post('/api/v1/auth/refresh').set('Cookie', s.cookie).expect(200);
    await api(app).post('/api/v1/auth/refresh').set('Cookie', other.cookie).expect(401);
  });

  it('updates the profile', async () => {
    const s = await register(app);
    const res = await api(app).patch('/api/v1/me').set(bearer(s)).send({ fullName: 'Нове Імʼя', locale: 'en', phone: '+380 44 000 00 00' }).expect(200);
    expect(res.body).toMatchObject({ fullName: 'Нове Імʼя', locale: 'en', phone: '+380 44 000 00 00' });
    await api(app).patch('/api/v1/me').set(bearer(s)).send({ locale: 'xx' }).expect(400);
  });
});
