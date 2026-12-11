import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { and, count, desc, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { phoneTail, type callsQuerySchema, type clickToCallSchema, type phoneExtensionsSchema, type telephonyProviderSchema, type TelephonyProvider } from '@crm/shared';
import { SecretBox } from '../../common/crypto';
import { AppError, Errors, pgCode } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { hashToken } from '../../common/tokens';
import { ENV, type Env } from '../../config/env';
import { DatabaseService } from '../../db/database.service';
import { activities, calls, companies, contacts, members, phoneExtensions, tasks, telephonyHooks, telephonyProviders, users } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { memberNames } from '../crm/access';
import { BinotelClient, binotelEvent, callStatus, PbxError, RingostatClient, ringostatEvent, type CallEvent } from './pbx';

type Provider = typeof telephonyProviders.$inferSelect;
type Call = typeof calls.$inferSelect;
interface Keys { key?: string; secret?: string; authKey?: string }
/** An incoming call shows as "ringing" in the app for this long at most (the PBX may never send the end). */
const RINGING_SEC = 120;

const kyivTime = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' });
const fmtDuration = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * Calls through the organization's own PBX (Binotel, Ringostat): a call log fed by the PBX webhooks, calls in the
 * client's history, "call back" tasks for missed calls, click-to-call from andQ.
 */
@Injectable()
export class TelephonyService {
  private readonly logger = new Logger('Telephony');
  private readonly box: SecretBox;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {
    this.box = new SecretBox(env);
  }

  private get apiBase() {
    return `${(this.env.PUBLIC_API_URL ?? this.env.APP_URL).replace(/\/+$/, '')}/api/v1`;
  }

  // ---------------------------------------------------------------- providers
  async providers() {
    const rows = await this.db.tx.select({ p: telephonyProviders, memberName: users.fullName }).from(telephonyProviders)
      .innerJoin(members, eq(members.id, telephonyProviders.memberId)).innerJoin(users, eq(users.id, members.userId));
    return rows.map(({ p, memberName }) => ({
      kind: p.kind, isActive: p.isActive, missedTasks: p.missedTasks, projectId: p.settings.projectId ?? null, member: { id: p.memberId, name: memberName },
      webhookUrl: `${this.apiBase}/telephony/webhook/${this.box.open(p.hookEnc)}`, updatedAt: p.updatedAt,
    }));
  }

  async saveProvider(input: z.output<typeof telephonyProviderSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const [existing] = await tx.select().from(telephonyProviders).where(eq(telephonyProviders.kind, input.kind));
    const prev: Keys = existing ? (JSON.parse(this.box.open(existing.secretEnc)) as Keys) : {};
    const keys: Keys = input.kind === 'binotel'
      ? { key: input.key || prev.key, secret: input.secret || prev.secret }
      : { authKey: input.authKey || prev.authKey };
    const changed = input.kind === 'binotel' ? Boolean(input.key || input.secret) : Boolean(input.authKey);
    const projectId = input.kind === 'ringostat' ? input.projectId ?? existing?.settings.projectId : undefined;
    if (input.kind === 'binotel' ? !keys.key || !keys.secret : !keys.authKey) throw Errors.badRequest('pbx_key_required');
    if (input.kind === 'ringostat' && !projectId) throw Errors.badRequest('project_id_invalid');
    if (input.kind === 'binotel' && changed) await this.binotel(keys).check().catch((e: unknown) => { throw this.pbxError(e); });

    const values = {
      isActive: input.isActive, missedTasks: input.missedTasks, settings: projectId ? { projectId } : {}, ...(changed && { secretEnc: this.box.seal(JSON.stringify(keys)) }),
    };
    if (existing) await tx.update(telephonyProviders).set(values).where(eq(telephonyProviders.id, existing.id));
    else {
      const token = randomBytes(24).toString('base64url');
      const [p] = await tx.insert(telephonyProviders).values({
        ...values, secretEnc: this.box.seal(JSON.stringify(keys)), hookEnc: this.box.seal(token), tenantId: me.tenantId, kind: input.kind, memberId: me.id, createdBy: me.id,
      }).returning();
      await tx.insert(telephonyHooks).values({ tokenHash: hashToken(token), tenantId: me.tenantId, providerId: p!.id });
    }
    await this.audit.record({ action: 'telephony.saved', entityType: 'telephony_provider', changes: { kind: input.kind, isActive: input.isActive, ...(changed && { keys: 'changed' }) } });
    return (await this.providers()).find((p) => p.kind === input.kind)!;
  }

  async removeProvider(kind: TelephonyProvider) {
    const [p] = await this.db.tx.delete(telephonyProviders).where(eq(telephonyProviders.kind, kind)).returning();
    if (!p) throw Errors.notFound('pbx_not_found');
    await this.audit.record({ action: 'telephony.deleted', entityType: 'telephony_provider', changes: { kind } });
  }

  /** Active employees and their PBX lines. */
  async extensions() {
    return this.db.tx.select({ memberId: members.id, name: users.fullName, email: users.email, extension: phoneExtensions.extension })
      .from(members).innerJoin(users, eq(users.id, members.userId)).leftJoin(phoneExtensions, eq(phoneExtensions.memberId, members.id))
      .where(eq(members.status, 'active')).orderBy(users.fullName);
  }

  async saveExtensions(input: z.output<typeof phoneExtensionsSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const lines = input.items.filter((i) => i.extension).map((i) => i.extension!.toLowerCase());
    if (new Set(lines).size !== lines.length) throw Errors.badRequest('extension_duplicate');
    for (const i of input.items) {
      if (!i.extension) await tx.delete(phoneExtensions).where(eq(phoneExtensions.memberId, i.memberId));
    }
    const set = input.items.filter((i) => i.extension);
    // free the lines first, so that two employees can swap them
    if (set.length) await tx.delete(phoneExtensions).where(inArray(phoneExtensions.memberId, set.map((i) => i.memberId)));
    for (const i of set) {
      await tx.insert(phoneExtensions).values({ tenantId: me.tenantId, memberId: i.memberId, extension: i.extension! }).catch((e: unknown) => {
        throw pgCode(e) === '23505' ? Errors.badRequest('extension_duplicate') : pgCode(e) === '23503' ? Errors.badRequest('member_not_found') : e;
      });
    }
    await this.audit.record({ action: 'telephony.extensions', entityType: 'telephony_provider', changes: { count: set.length } });
    return this.extensions();
  }

  /** For the app: whether calls can be made, and the current employee's line. */
  async available() {
    const me = currentMember();
    const rows = await this.db.tx.select({ kind: telephonyProviders.kind }).from(telephonyProviders).where(eq(telephonyProviders.isActive, true));
    const [ext] = await this.db.tx.select({ extension: phoneExtensions.extension }).from(phoneExtensions).where(eq(phoneExtensions.memberId, me.id));
    return { providers: rows.map((r) => r.kind), extension: ext?.extension ?? null };
  }

  // ---------------------------------------------------------------- calls
  async clickToCall(input: z.output<typeof clickToCallSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const [p] = await tx.select().from(telephonyProviders).where(eq(telephonyProviders.isActive, true)).orderBy(telephonyProviders.createdAt).limit(1);
    if (!p) throw Errors.badRequest('pbx_not_connected');
    const [ext] = await tx.select().from(phoneExtensions).where(eq(phoneExtensions.memberId, me.id));
    if (!ext) throw Errors.badRequest('extension_not_set');
    if (!phoneTail(input.phone)) throw Errors.badRequest('phone_invalid');
    const keys = JSON.parse(this.box.open(p.secretEnc)) as Keys;
    const r = await (p.kind === 'binotel'
      ? this.binotel(keys).call(ext.extension, input.phone)
      : new RingostatClient(this.env.RINGOSTAT_API_URL, keys.authKey ?? '', p.settings.projectId ?? '').call(ext.extension, input.phone)
    ).catch((e: unknown) => { throw this.pbxError(e); });
    // the PBX reports the call later; keep the client it was made for
    if (r.externalId) {
      const client = input.contactId || input.companyId ? { contactId: input.contactId ?? null, companyId: input.companyId ?? null } : await this.findClient(input.phone);
      await tx.insert(calls).values({
        tenantId: me.tenantId, provider: p.kind, externalId: r.externalId, direction: 'out', status: 'ringing', phone: input.phone, extension: ext.extension,
        memberId: me.id, ...client, startedAt: new Date(),
      }).onConflictDoNothing();
    }
    await this.audit.record({ action: 'call.started', entityType: 'call', changes: { phone: input.phone, provider: p.kind } });
    return { ok: true, provider: p.kind };
  }

  async list(q: z.output<typeof callsQuerySchema>) {
    const tx = this.db.tx;
    const tail = q.q ? phoneTail(q.q) : null;
    const conds: (SQL | undefined)[] = [
      q.status ? eq(calls.status, q.status) : undefined, q.direction ? eq(calls.direction, q.direction) : undefined, q.memberId ? eq(calls.memberId, q.memberId) : undefined,
      tail ? sql`right(regexp_replace(${calls.phone}, '\\D', '', 'g'), 9) = ${tail}` : q.q ? sql`${calls.phone} ILIKE ${`%${q.q.replace(/[%_\\]/g, '')}%`}` : undefined,
    ];
    const where = and(...conds);
    const [rows, [total]] = await Promise.all([
      tx.select().from(calls).where(where).orderBy(desc(calls.startedAt)).limit(q.limit).offset((q.page - 1) * q.limit),
      tx.select({ n: count() }).from(calls).where(where),
    ]);
    return { items: await this.decorate(rows), total: total?.n ?? 0, page: q.page, limit: q.limit };
  }

  /** Incoming calls ringing now, for the employee's line or nobody's (the pop-up with the client's card). */
  async ringing() {
    const me = currentMember();
    const rows = await this.db.tx.select().from(calls).where(and(
      eq(calls.status, 'ringing'), eq(calls.direction, 'in'), gt(calls.startedAt, new Date(Date.now() - RINGING_SEC * 1000)),
      or(eq(calls.memberId, me.id), isNull(calls.memberId)),
    )).orderBy(desc(calls.startedAt)).limit(5);
    return this.decorate(rows);
  }

  async get(id: string) {
    const [c] = await this.db.tx.select().from(calls).where(eq(calls.id, id));
    if (!c) throw Errors.notFound('call_not_found');
    return (await this.decorate([c]))[0]!;
  }

  /** A link to the recording: kept from the webhook (Ringostat) or asked from the PBX now (Binotel, short-lived). */
  async recording(id: string) {
    const [c] = await this.db.tx.select().from(calls).where(eq(calls.id, id));
    if (!c) throw Errors.notFound('call_not_found');
    if (c.recordingUrl) return { url: c.recordingUrl };
    if (c.provider !== 'binotel' || c.status !== 'answered') throw Errors.notFound('recording_not_found');
    const [p] = await this.db.tx.select().from(telephonyProviders).where(eq(telephonyProviders.kind, 'binotel'));
    if (!p) throw Errors.badRequest('pbx_not_connected');
    const url = await this.binotel(JSON.parse(this.box.open(p.secretEnc)) as Keys).recording(c.externalId).catch((e: unknown) => { throw this.pbxError(e); });
    if (!url) throw Errors.notFound('recording_not_found');
    return { url };
  }

  // ---------------------------------------------------------------- PBX webhooks (public, secret address)
  async webhook(token: string, body: Record<string, unknown>) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw Errors.notFound('not_found');
    const hook = await this.db.transaction({ tenantId: null }, async (tx) => (await tx.select().from(telephonyHooks).where(eq(telephonyHooks.tokenHash, hashToken(token))))[0]);
    if (!hook) throw Errors.notFound('not_found');
    await this.db.transaction({ tenantId: hook.tenantId }, async (tx) => {
      const [p] = await tx.select().from(telephonyProviders).where(eq(telephonyProviders.id, hook.providerId));
      if (!p || !p.isActive) return;
      const e = p.kind === 'binotel' ? binotelEvent(body) : ringostatEvent(body);
      if (e) await this.record(p, e);
    });
    return {};
  }

  /** Creates or updates the call; a finished call goes to the client's history, a missed one becomes a task. */
  private async record(p: Provider, e: CallEvent) {
    const tx = this.db.tx;
    const status = callStatus(e);
    // concurrent events of one call (start and end) run one after another
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`call:${p.tenantId}:${p.kind}:${e.externalId}`}))`);
    const [before] = await tx.select().from(calls).where(and(eq(calls.provider, p.kind), eq(calls.externalId, e.externalId)));
    if (before && before.status !== 'ringing' && status === 'ringing') return; // a late "start" after the end
    const ext = e.extension ? (await tx.select().from(phoneExtensions).where(sql`lower(${phoneExtensions.extension}) = ${e.extension.toLowerCase()}`))[0] : undefined;
    const client = before?.contactId || before?.companyId ? { contactId: before.contactId, companyId: before.companyId } : await this.findClient(e.phone);
    const values = {
      direction: e.direction, status, phone: (e.phone || before?.phone || '—').slice(0, 40), extension: e.extension?.slice(0, 60) ?? before?.extension ?? null,
      memberId: ext?.memberId ?? before?.memberId ?? null, ...client, startedAt: before?.startedAt ?? e.startedAt,
      waitSec: e.waitSec ?? before?.waitSec ?? null, talkSec: e.talkSec ?? before?.talkSec ?? null, recordingUrl: e.recordingUrl ?? before?.recordingUrl ?? null, lastEvent: e.raw,
    };
    const [c] = before
      ? await tx.update(calls).set(values).where(eq(calls.id, before.id)).returning()
      : await tx.insert(calls).values({ ...values, tenantId: p.tenantId, provider: p.kind, externalId: e.externalId }).returning();
    if (status === 'ringing' || (before && before.status !== 'ringing')) return;
    const call = c!;
    const set: Partial<Call> = {};
    if (call.contactId || call.companyId) {
      const subject = `${call.direction === 'in' ? 'Вхідний' : 'Вихідний'} дзвінок${status === 'answered' ? ` · ${fmtDuration(call.talkSec ?? 0)}` : status === 'missed' ? ' · пропущений' : ' · без відповіді'}`;
      const [a] = await tx.insert(activities).values({
        tenantId: p.tenantId, kind: 'call', direction: call.direction, subject, occurredAt: call.startedAt, memberId: call.memberId,
        durationMin: call.talkSec ? Math.min(1440, Math.ceil(call.talkSec / 60)) : null,
        ...(call.contactId ? { contactId: call.contactId } : { companyId: call.companyId }),
        meta: { callId: call.id, provider: p.kind, phone: call.phone, status },
      }).returning();
      set.activityId = a!.id;
    }
    if (status === 'missed' && p.missedTasks) {
      const name = await this.clientName(call);
      const [tk] = await tx.insert(tasks).values({
        tenantId: p.tenantId, title: `Передзвонити: ${name ? `${name}, ` : ''}${call.phone}`.slice(0, 300), priority: 1, dueAt: new Date(Date.now() + 3_600_000),
        assigneeId: call.memberId ?? p.memberId, contactId: call.contactId, companyId: call.contactId ? null : call.companyId,
        description: `Пропущений дзвінок ${kyivTime.format(call.startedAt)}`,
      }).returning();
      set.taskId = tk!.id;
    }
    if (Object.keys(set).length) await tx.update(calls).set(set).where(eq(calls.id, call.id));
    await this.audit.record({
      action: status === 'missed' ? 'call.missed' : 'call.completed', entityType: 'call', entityId: call.id, tenantId: p.tenantId, actorId: null,
      changes: { phone: call.phone, direction: call.direction, status, talkSec: call.talkSec },
    });
  }

  // ---------------------------------------------------------------- helpers
  /** The contact (or else the company) with this phone number, if exactly one is found. */
  private async findClient(phone: string): Promise<{ contactId: string | null; companyId: string | null }> {
    const tail = phoneTail(phone);
    if (!tail) return { contactId: null, companyId: null };
    const tx = this.db.tx;
    const cs = await tx.select({ id: contacts.id }).from(contacts)
      .where(and(isNull(contacts.deletedAt), sql`right(regexp_replace(${contacts.phone}, '\\D', '', 'g'), 9) = ${tail}`)).limit(2);
    if (cs.length === 1) return { contactId: cs[0]!.id, companyId: null };
    if (cs.length > 1) return { contactId: null, companyId: null };
    const co = await tx.select({ id: companies.id }).from(companies)
      .where(and(isNull(companies.deletedAt), sql`right(regexp_replace(${companies.phone}, '\\D', '', 'g'), 9) = ${tail}`)).limit(2);
    return { contactId: null, companyId: co.length === 1 ? co[0]!.id : null };
  }

  private async clientName(c: Pick<Call, 'contactId' | 'companyId'>) {
    if (c.contactId) {
      const [x] = await this.db.tx.select({ f: contacts.firstName, l: contacts.lastName }).from(contacts).where(eq(contacts.id, c.contactId));
      return x ? [x.l, x.f].filter(Boolean).join(' ') || null : null;
    }
    if (c.companyId) return (await this.db.tx.select({ n: companies.name }).from(companies).where(eq(companies.id, c.companyId)))[0]?.n ?? null;
    return null;
  }

  private async decorate(rows: Call[]) {
    const tx = this.db.tx;
    const names = await memberNames(this.db, rows.map((r) => r.memberId));
    const cIds = [...new Set(rows.map((r) => r.contactId).filter((x): x is string => !!x))];
    const coIds = [...new Set(rows.map((r) => r.companyId).filter((x): x is string => !!x))];
    const [cs, cos] = await Promise.all([
      cIds.length ? tx.select({ id: contacts.id, f: contacts.firstName, l: contacts.lastName }).from(contacts).where(inArray(contacts.id, cIds)) : [],
      coIds.length ? tx.select({ id: companies.id, n: companies.name }).from(companies).where(inArray(companies.id, coIds)) : [],
    ]);
    return rows.map((r) => {
      const ct = cs.find((x) => x.id === r.contactId);
      const co = cos.find((x) => x.id === r.companyId);
      return {
        id: r.id, provider: r.provider, direction: r.direction, status: r.status, phone: r.phone, extension: r.extension,
        member: r.memberId ? { id: r.memberId, name: names.get(r.memberId) ?? null } : null,
        contact: ct ? { id: ct.id, name: [ct.l, ct.f].filter(Boolean).join(' ') || null } : null, company: co ? { id: co.id, name: co.n } : null,
        startedAt: r.startedAt, waitSec: r.waitSec, talkSec: r.talkSec, hasRecording: Boolean(r.recordingUrl) || (r.provider === 'binotel' && r.status === 'answered'),
        taskId: r.taskId,
      };
    });
  }

  private binotel(k: Keys) {
    return new BinotelClient(this.env.BINOTEL_API_URL, k.key ?? '', k.secret ?? '');
  }

  private pbxError(e: unknown) {
    if (!(e instanceof PbxError)) return e;
    return new AppError(e.code === 'pbx_unreachable' ? 502 : 400, e.code, { detail: e.detail });
  }
}
