import { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.factory';
import { MailService } from '../src/modules/mail/mail.service';
import { TEST_APP_URL, TEST_MIGRATOR_URL } from './test-env';

let seq = 0;
export const uniq = (p = 'u') => `${p}${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const PASSWORD = 'Str0ngPassw0rd';

export async function bootApp(): Promise<INestApplication> {
  const app = await createApp();
  await app.init();
  return app;
}

export function api(app: INestApplication) {
  return request(app.getHttpServer());
}

export interface Session { token: string; cookie: string; tenantId: string | null; email: string }

export async function register(app: INestApplication, opts: { org?: string; email?: string; name?: string } = {}): Promise<Session> {
  const email = opts.email ?? `${uniq()}@example.com`;
  const res = await api(app).post('/api/v1/auth/register').send({
    email, password: PASSWORD, fullName: opts.name ?? 'Test User', ...(opts.org !== undefined && { organization: { name: opts.org } }),
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.accessToken, cookie: refreshCookie(res), tenantId: res.body.tenantId, email };
}

export async function login(app: INestApplication, email: string, password = PASSWORD, tenantId?: string): Promise<Session> {
  const res = await api(app).post('/api/v1/auth/login').send({ email, password, tenantId });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.accessToken, cookie: refreshCookie(res), tenantId: res.body.tenantId, email };
}

export function refreshCookie(res: request.Response): string {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('crm_rt='));
  return raw ? raw.split(';')[0]! : '';
}

export const bearer = (s: Session | string) => ({ Authorization: `Bearer ${typeof s === 'string' ? s : s.token}` });

export function mails(app: INestApplication) {
  return app.get(MailService).sent;
}

export function lastLink(app: INestApplication, to: string, path: string): string {
  const m = [...mails(app)].reverse().find((x) => x.to === to && x.text.includes(path));
  if (!m) throw new Error(`no mail to ${to} with ${path}`);
  return m.text.match(new RegExp(`https?://\\S+${path}\\S*`))![0];
}

export const tokenFrom = (link: string) => new URL(link).searchParams.get('token')!;

/** Raw database connections for isolation tests. */
export async function dbAs(kind: 'app' | 'owner'): Promise<Client> {
  const c = new Client({ connectionString: kind === 'app' ? TEST_APP_URL : TEST_MIGRATOR_URL });
  await c.connect();
  return c;
}

/** Invites a new person into the owner's organization; returns their session there and member id. */
export async function addMember(app: INestApplication, owner: Session, roleIds: string[]): Promise<Session & { memberId: string }> {
  const email = `${uniq('m')}@example.com`;
  await api(app).post('/api/v1/invitations').set(bearer(owner)).send({ email, roleIds }).expect(201);
  const link = lastLink(app, email, '/invite');
  const s = await register(app, { email, name: `Member ${email.slice(0, 6)}` });
  const acc = await api(app).post('/api/v1/invitations/accept').set(bearer(s)).send({ tenantId: owner.tenantId, token: tokenFrom(link) }).expect(200);
  const sw = await api(app).post('/api/v1/auth/switch-organization').set(bearer(s)).send({ tenantId: owner.tenantId }).expect(200);
  return { ...s, token: sw.body.accessToken, tenantId: owner.tenantId, memberId: acc.body.memberId };
}
