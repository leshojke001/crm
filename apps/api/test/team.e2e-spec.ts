import { INestApplication } from '@nestjs/common';
import { SYSTEM_ROLES } from '@crm/shared';
import { api, bearer, bootApp, lastLink, login, register, Session, tokenFrom, uniq } from './helpers';

interface Role { id: string; name: string; systemKey: string | null; permissions: string[] }

describe('Team: invitations, members, roles', () => {
  let app: INestApplication;
  let owner: Session;
  let roles: Role[];
  const roleId = (key: string) => roles.find((r) => r.systemKey === key)!.id;

  beforeAll(async () => {
    app = await bootApp();
    owner = await register(app, { org: 'Team Co', name: 'Owner Person' });
    roles = (await api(app).get('/api/v1/roles').set(bearer(owner)).expect(200)).body;
  });
  afterAll(async () => { await app.close(); });

  /** Invites an e-mail, registers that person and accepts; returns their session inside Team Co. */
  async function invite(roleIds: string[], by: Session = owner): Promise<Session & { memberId: string }> {
    const email = `${uniq('inv')}@example.com`;
    const created = await api(app).post('/api/v1/invitations').set(bearer(by)).send({ email, roleIds, position: 'Manager' }).expect(201);
    expect(created.body.emailSent).toBe(true);
    const link = lastLink(app, email, '/invite');
    expect(created.body.inviteUrl).toBe(link);
    const url = new URL(link);
    const preview = await api(app).get('/api/v1/invitations/preview').query({ org: url.searchParams.get('org'), token: tokenFrom(link) }).expect(200);
    expect(preview.body).toMatchObject({ organizationName: 'Team Co', email, status: 'valid', accountExists: false });
    const s = await register(app, { email });
    const acc = await api(app).post('/api/v1/invitations/accept').set(bearer(s)).send({ tenantId: owner.tenantId, token: tokenFrom(link) }).expect(200);
    const sw = await api(app).post('/api/v1/auth/switch-organization').set(bearer(s)).send({ tenantId: owner.tenantId }).expect(200);
    return { ...s, token: sw.body.accessToken, tenantId: owner.tenantId, memberId: acc.body.memberId };
  }

  it('invites an employee who registers, accepts and gets limited rights', async () => {
    const emp = await invite([roleId('employee')]);
    const me = (await api(app).get('/api/v1/me').set(bearer(emp)).expect(200)).body;
    expect(me.user.emailVerified).toBe(true); // proven by the invitation link
    expect(me.current.permissions).toEqual([...SYSTEM_ROLES.employee.permissions].sort());
    expect(Object.values(me.current.scopes).every((v) => v === 'all')).toBe(true);
    expect(me.current.permissions).not.toContain('crm.client.delete');
    const members = (await api(app).get('/api/v1/members').set(bearer(emp)).expect(200)).body;
    expect(members.find((m: { id: string }) => m.id === emp.memberId)).toMatchObject({ position: 'Manager', status: 'active' });
    // no rights to invite, change members, roles or settings, or read the audit log
    expect((await api(app).post('/api/v1/invitations').set(bearer(emp)).send({ email: 'x@y.com', roleIds: [roleId('employee')] }).expect(403)).body.error.code).toBe('permission_denied');
    await api(app).patch(`/api/v1/members/${emp.memberId}`).set(bearer(emp)).send({ position: 'Boss' }).expect(403);
    await api(app).post('/api/v1/roles').set(bearer(emp)).send({ name: 'Mine', permissions: [] }).expect(403);
    await api(app).patch('/api/v1/organization').set(bearer(emp)).send({ name: 'Hacked' }).expect(403);
    await api(app).get('/api/v1/audit-log').set(bearer(emp)).expect(403);
  });

  it('an invitation can only be accepted by the invited e-mail, once', async () => {
    const email = `${uniq('inv')}@example.com`;
    const created = await api(app).post('/api/v1/invitations').set(bearer(owner)).send({ email, roleIds: [roleId('employee')] }).expect(201);
    const token = tokenFrom(created.body.inviteUrl);
    const stranger = await register(app);
    expect((await api(app).post('/api/v1/invitations/accept').set(bearer(stranger)).send({ tenantId: owner.tenantId, token }).expect(403)).body.error.code).toBe('invitation_email_mismatch');
    const dup = await api(app).post('/api/v1/invitations').set(bearer(owner)).send({ email, roleIds: [roleId('employee')] }).expect(409);
    expect(dup.body.error.code).toBe('invitation_pending');
    const invited = await register(app, { email });
    await api(app).post('/api/v1/invitations/accept').set(bearer(invited)).send({ tenantId: owner.tenantId, token }).expect(200);
    await api(app).post('/api/v1/invitations/accept').set(bearer(invited)).send({ tenantId: owner.tenantId, token }).expect(400);
    const again = await api(app).post('/api/v1/invitations').set(bearer(owner)).send({ email, roleIds: [roleId('employee')] }).expect(409);
    expect(again.body.error.code).toBe('already_member');
  });

  it('revoked invitations stop working; resend issues a new link', async () => {
    const email = `${uniq('inv')}@example.com`;
    const created = await api(app).post('/api/v1/invitations').set(bearer(owner)).send({ email, roleIds: [roleId('employee')] }).expect(201);
    const pending = (await api(app).get('/api/v1/invitations').set(bearer(owner)).expect(200)).body;
    expect(pending.some((i: { id: string }) => i.id === created.body.invitation.id)).toBe(true);
    const resent = await api(app).post(`/api/v1/invitations/${created.body.invitation.id}/resend`).set(bearer(owner)).expect(200);
    expect(resent.body.inviteUrl).not.toBe(created.body.inviteUrl);
    const user = await register(app, { email });
    await api(app).post('/api/v1/invitations/accept').set(bearer(user)).send({ tenantId: owner.tenantId, token: tokenFrom(created.body.inviteUrl) }).expect(400);
    await api(app).delete(`/api/v1/invitations/${created.body.invitation.id}`).set(bearer(owner)).expect(204);
    await api(app).post('/api/v1/invitations/accept').set(bearer(user)).send({ tenantId: owner.tenantId, token: tokenFrom(resent.body.inviteUrl) }).expect(400);
  });

  it('custom roles grant exactly their permissions', async () => {
    const created = await api(app).post('/api/v1/roles').set(bearer(owner))
      .send({ name: uniq('HR'), description: 'People team', permissions: ['team.member.read', 'team.member.invite', 'team.role.read'] }).expect(201);
    expect(created.body.permissions).toEqual(['team.member.invite', 'team.member.read', 'team.role.read']);
    const hr = await invite([created.body.id]);
    // HR lacks org.settings.read, which the employee role grants, so HR cannot hand that role out…
    await api(app).post('/api/v1/invitations').set(bearer(hr)).send({ email: `${uniq()}@example.com`, roleIds: [roleId('employee')] }).expect(403);
    // …but a role within HR's own rights works
    const sub = await api(app).post('/api/v1/roles').set(bearer(owner)).send({ name: uniq('Viewer'), permissions: ['team.member.read'] }).expect(201);
    await api(app).post('/api/v1/invitations').set(bearer(hr)).send({ email: `${uniq()}@example.com`, roleIds: [sub.body.id] }).expect(201);
    // …and may never invite an administrator
    const esc = await api(app).post('/api/v1/invitations').set(bearer(hr)).send({ email: `${uniq()}@example.com`, roleIds: [roleId('admin')] }).expect(403);
    expect(esc.body.error.code).toBe('cannot_grant_more_than_own');
  });

  it('prevents privilege escalation through role management', async () => {
    const mgr = await api(app).post('/api/v1/roles').set(bearer(owner))
      .send({ name: uniq('RoleMgr'), permissions: ['team.role.read', 'team.role.manage', 'team.member.read', 'team.member.update'] }).expect(201);
    const m = await invite([mgr.body.id]);
    const esc = await api(app).post('/api/v1/roles').set(bearer(m)).send({ name: uniq('Esc'), permissions: ['audit.log.read'] }).expect(403);
    expect(esc.body.error.code).toBe('cannot_grant_more_than_own');
    await api(app).patch(`/api/v1/roles/${mgr.body.id}`).set(bearer(m)).send({ permissions: [...mgr.body.permissions, 'org.settings.update'] }).expect(403);
    await api(app).patch(`/api/v1/members/${m.memberId}`).set(bearer(m)).send({ roleIds: [roleId('admin')] }).expect(403);
    // cannot touch the owner
    const ownerMember = (await api(app).get('/api/v1/me').set(bearer(owner))).body.current.memberId;
    expect((await api(app).patch(`/api/v1/members/${ownerMember}`).set(bearer(m)).send({ status: 'disabled' }).expect(403)).body.error.code).toBe('owner_locked');
  });

  it('system roles are protected; roles in use cannot be deleted', async () => {
    await api(app).patch(`/api/v1/roles/${roleId('admin')}`).set(bearer(owner)).send({ permissions: [] }).expect(403);
    await api(app).delete(`/api/v1/roles/${roleId('employee')}`).set(bearer(owner)).expect(403);
    await api(app).patch(`/api/v1/roles/${roleId('employee')}`).set(bearer(owner)).send({ name: 'Renamed' }).expect(403);
    const r = await api(app).post('/api/v1/roles').set(bearer(owner)).send({ name: uniq('Temp'), permissions: ['team.member.read'] }).expect(201);
    await invite([r.body.id]);
    expect((await api(app).delete(`/api/v1/roles/${r.body.id}`).set(bearer(owner)).expect(409)).body.error.code).toBe('role_in_use');
    const free = await api(app).post('/api/v1/roles').set(bearer(owner)).send({ name: uniq('Free'), permissions: [] }).expect(201);
    await api(app).delete(`/api/v1/roles/${free.body.id}`).set(bearer(owner)).expect(204);
    await api(app).get(`/api/v1/roles/${free.body.id}`).set(bearer(owner)).expect(404);
  });

  it('disabling a member cuts access immediately; re-enabling restores it', async () => {
    const emp = await invite([roleId('employee')]);
    await api(app).get('/api/v1/members').set(bearer(emp)).expect(200);
    await api(app).patch(`/api/v1/members/${emp.memberId}`).set(bearer(owner)).send({ status: 'disabled' }).expect(200);
    expect((await api(app).get('/api/v1/members').set(bearer(emp)).expect(403)).body.error.code).toBe('membership_inactive');
    const relog = await login(app, emp.email);
    expect(relog.tenantId).toBeNull(); // the disabled organization is no longer offered
    await api(app).patch(`/api/v1/members/${emp.memberId}`).set(bearer(owner)).send({ status: 'active' }).expect(200);
    await api(app).get('/api/v1/members').set(bearer(emp)).expect(200);
  });

  it('members cannot change their own access', async () => {
    const ownerMember = (await api(app).get('/api/v1/me').set(bearer(owner))).body.current.memberId;
    await api(app).patch(`/api/v1/members/${ownerMember}`).set(bearer(owner)).send({ status: 'disabled' }).expect(403);
    await api(app).patch(`/api/v1/members/${ownerMember}`).set(bearer(owner)).send({ position: 'CEO' }).expect(200);
  });

  it('records team changes in the audit log with the actor', async () => {
    const log = (await api(app).get('/api/v1/audit-log?limit=100').set(bearer(owner)).expect(200)).body;
    const actions = new Set(log.items.map((i: { action: string }) => i.action));
    for (const a of ['organization.created', 'invitation.created', 'invitation.accepted', 'role.created', 'role.deleted', 'member.updated']) expect(actions).toContain(a);
    const created = log.items.find((i: { action: string }) => i.action === 'role.created');
    expect(created.actorName).toBe('Owner Person');
    const page1 = (await api(app).get('/api/v1/audit-log?limit=2').set(bearer(owner))).body;
    const page2 = (await api(app).get(`/api/v1/audit-log?limit=2&cursor=${page1.nextCursor}`).set(bearer(owner))).body;
    expect(page2.items[0].id).not.toBe(page1.items[0].id);
    expect(page2.items[0].occurredAt <= page1.items[1].occurredAt).toBe(true);
  });

  it('rejects malformed ids and unknown roles cleanly', async () => {
    expect((await api(app).get('/api/v1/roles/not-a-uuid').set(bearer(owner)).expect(400)).body.error.code).toBe('validation_failed');
    const r = await api(app).post('/api/v1/invitations').set(bearer(owner)).send({ email: `${uniq()}@x.com`, roleIds: ['00000000-0000-4000-8000-000000000000'] }).expect(400);
    expect(r.body.error.code).toBe('role_not_found');
  });
});
