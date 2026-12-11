import type { CallStatus } from '@crm/shared';

/** What a PBX told us about a call, in one shape for every provider. */
export interface CallEvent {
  externalId: string;
  direction: 'in' | 'out';
  /** The client's number. */
  phone: string;
  extension: string | null;
  startedAt: Date;
  /** null: still ringing / in progress. */
  finished: boolean;
  answered: boolean;
  waitSec: number | null;
  talkSec: number | null;
  recordingUrl: string | null;
  raw: Record<string, unknown>;
}

export class PbxError extends Error {
  constructor(readonly code: 'pbx_key_invalid' | 'pbx_unreachable' | 'pbx_rejected', readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

export function callStatus(e: CallEvent): CallStatus {
  if (!e.finished) return 'ringing';
  if (e.answered) return 'answered';
  return e.direction === 'in' ? 'missed' : 'no_answer';
}

const str = (v: unknown) => (v == null ? '' : String(v)).trim();
const int = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};
const ANSWERED = new Set(['ANSWER', 'ANSWERED', 'TRANSFER', 'SUCCESS', 'PROPER']);

// ---------------------------------------------------------------- Binotel
/**
 * Binotel API 4.0 (https://developers.binotel.ua): POST {url}/{model}/{method}.json with {key, secret, …};
 * answers {status: 'success' | 'error', …}. Call events come as POST (form) with `requestType`.
 */
export class BinotelClient {
  constructor(private readonly url: string, private readonly key: string, private readonly secret: string) {}

  /** Employee's line rings first, then the client's number. */
  async call(internalNumber: string, phone: string) {
    const r = await this.post<{ generalCallID?: number | string }>('calls/internal-number-to-external-number', { internalNumber, externalNumber: binotelPhone(phone) });
    return { externalId: r.generalCallID != null ? String(r.generalCallID) : null };
  }

  /** A temporary link to the recording. */
  async recording(generalCallID: string) {
    const r = await this.post<{ url?: string }>('stats/call-record', { generalCallID });
    return r.url ?? null;
  }

  /** Checks the key: the list of employees is cheap and needs no parameters. */
  async check() {
    await this.post('settings/list-of-employees', {});
  }

  private async post<T>(method: string, params: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.url.replace(/\/+$/, '')}/${method}.json`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...params, key: this.key, secret: this.secret }), signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new PbxError('pbx_unreachable', (e as Error).message);
    }
    let body: { status?: string; code?: number | string; message?: string } & T;
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new PbxError('pbx_unreachable', `HTTP ${res.status}`);
    }
    if (body.status === 'success') return body;
    const detail = String(body.message ?? `HTTP ${res.status}`).slice(0, 300);
    throw new PbxError(res.status === 401 || res.status === 403 || /key|secret|auth/i.test(detail) ? 'pbx_key_invalid' : 'pbx_rejected', detail);
  }
}

/** Binotel wants 0XXXXXXXXX for Ukrainian numbers. */
export function binotelPhone(v: string) {
  const d = v.replace(/\D/g, '');
  return d.length === 12 && d.startsWith('380') ? d.slice(2) : d;
}

/**
 * Binotel webhooks: `receivedTheCall` / `answeredTheCall` (call start) and `apiCallCompleted` with `callDetails`.
 * callType 0 = incoming, 1 = outgoing; times are Unix seconds.
 */
export function binotelEvent(form: Record<string, unknown>): CallEvent | null {
  const body = unflatten(form);
  const type = str(body.requestType);
  if (type === 'apiCallCompleted') {
    const d = (body.callDetails ?? {}) as Record<string, unknown>;
    const id = str(d.generalCallID);
    if (!id) return null;
    const start = Number(d.startTime);
    const employee = (d.employeeData ?? {}) as Record<string, unknown>;
    return {
      externalId: id, direction: str(d.callType) === '1' ? 'out' : 'in', phone: str(d.externalNumber), extension: str(d.internalNumber) || str(employee.extNumber) || null,
      startedAt: Number.isFinite(start) && start > 0 ? new Date(start * 1000) : new Date(), finished: true,
      answered: ANSWERED.has(str(d.disposition).toUpperCase()) && (int(d.billsec) ?? 0) > 0,
      waitSec: int(d.waitsec), talkSec: int(d.billsec), recordingUrl: null, raw: body,
    };
  }
  if (type === 'receivedTheCall' || type === 'answeredTheCall') {
    const id = str(body.generalCallID);
    if (!id) return null;
    return {
      externalId: id, direction: str(body.callType) === '1' ? 'out' : 'in', phone: str(body.externalNumber), extension: str(body.internalNumber) || null,
      startedAt: new Date(), finished: false, answered: false, waitSec: null, talkSec: null, recordingUrl: null, raw: body,
    };
  }
  return null;
}

// ---------------------------------------------------------------- Ringostat
/**
 * Ringostat API (https://help.ringostat.com): JSON-RPC POST {url}/a/v2 with the `Auth-key` header.
 * Webhooks are configured in Ringostat with a JSON body whose keys we document (see TELEPHONY in docs/API.md).
 */
export class RingostatClient {
  constructor(private readonly url: string, private readonly authKey: string, private readonly projectId: string) {}

  /** The employee's line (`callee`) rings first, then the client (`caller`). */
  async call(employee: string, phone: string) {
    const r = await this.rpc<{ result?: unknown }>('Api\\V2\\Callback.external', {
      callee_type: 'default', caller: phone.replace(/\D/g, ''), callee: employee, manager_dst: 1, direction: 'out', projectId: this.projectId,
    });
    return { externalId: null as string | null, result: r.result };
  }

  private async rpc<T>(method: string, params: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.url.replace(/\/+$/, '')}/a/v2`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Auth-key': this.authKey },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }), signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new PbxError('pbx_unreachable', (e as Error).message);
    }
    let body: { error?: { message?: string; code?: number } } & T;
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new PbxError(res.status === 401 || res.status === 403 ? 'pbx_key_invalid' : 'pbx_unreachable', `HTTP ${res.status}`);
    }
    if (res.status === 401 || res.status === 403) throw new PbxError('pbx_key_invalid', body.error?.message ?? `HTTP ${res.status}`);
    if (!res.ok || body.error) throw new PbxError('pbx_rejected', String(body.error?.message ?? `HTTP ${res.status}`).slice(0, 300));
    return body;
  }
}

/**
 * A Ringostat webhook with the JSON body we ask to configure:
 * {event: "start"|"end", call_id: $cdr_id, type: $call_type, caller: $caller, callee: $dst, status: $disposition,
 *  duration: $billsec, record: $recording_wav, employee: $staffid / SIP, date: $calldate} (see TelephonyPanel).
 */
export function ringostatEvent(body: Record<string, unknown>): CallEvent | null {
  const id = str(body.call_id ?? body.uniqueid ?? body.cdr_id);
  if (!id) return null;
  const type = str(body.type ?? body.call_type).toLowerCase();
  const out = type.startsWith('out') || type === 'callback' || type === 'исходящий' || type === 'вихідний';
  const caller = str(body.caller);
  const callee = str(body.callee ?? body.dst);
  const event = str(body.event).toLowerCase();
  const finished = event ? event !== 'start' : Boolean(body.status ?? body.disposition);
  const date = str(body.date ?? body.calldate);
  const at = date ? new Date(date.includes('T') || date.includes('Z') ? date : `${date.replace(' ', 'T')}+02:00`) : new Date();
  const talk = int(body.duration ?? body.billsec);
  const record = str(body.record ?? body.recording);
  return {
    externalId: id, direction: out ? 'out' : 'in', phone: out ? callee : caller, extension: str(body.employee ?? body.manager_id) || (out ? caller : callee) || null,
    startedAt: Number.isNaN(at.getTime()) ? new Date() : at, finished,
    answered: ANSWERED.has(str(body.status ?? body.disposition).toUpperCase().replace(/\s+/g, '')) || (finished && (talk ?? 0) > 0 && !str(body.status)),
    waitSec: int(body.waiting), talkSec: talk, recordingUrl: /^https:\/\//i.test(record) ? record.slice(0, 2000) : null, raw: body,
  };
}

/** Form fields like `callDetails[employeeData][name]` → nested objects (the form parser keeps them flat). */
export function unflatten(form: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(form)) {
    const parts = /^([A-Za-z0-9_]+)((?:\[[A-Za-z0-9_]*\])+)$/.exec(k);
    if (!parts) { out[k] = v; continue; }
    const path = [parts[1]!, ...[...parts[2]!.matchAll(/\[([A-Za-z0-9_]*)\]/g)].map((m) => m[1]!)];
    let node = out;
    path.forEach((p, i) => {
      if (p === '__proto__' || p === 'constructor' || p === 'prototype') return;
      if (i === path.length - 1) node[p] = v;
      else node = (node[p] && typeof node[p] === 'object' ? node[p] : (node[p] = {})) as Record<string, unknown>;
    });
  }
  return out;
}
