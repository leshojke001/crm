import type { ShipmentStatus } from '@crm/shared';

/**
 * Ukrposhta APIs (https://dev.ukrposhta.ua): eCom (addresses, clients, shipments) with the eCom bearer token and the
 * counterparty token in `?token=` (except POST /addresses), and StatusTracking with its own bearer token.
 * Errors come back as HTTP 4xx/5xx with {code: 'UPE…', message}.
 */
export class UkrposhtaError extends Error {
  constructor(readonly code: 'carrier_key_invalid' | 'carrier_unreachable' | 'carrier_rejected', readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

export interface UkrposhtaKeys { bearerEcom: string; counterpartyToken: string; bearerTracking: string }

export interface UpCreateShipment {
  senderUuid: string;
  recipient: { lastName: string; firstName: string; middleName?: string | null; phone: string; postcode: string; city?: string | null };
  payer: 'sender' | 'recipient';
  weightKg: number;
  lengthCm: number;
  declaredValue: number;
  codAmount?: number;
  description: string;
  /** Our order number, kept as the shipment's external id. */
  orderNumber?: string;
}

export class UkrposhtaClient {
  constructor(private readonly base: string, private readonly keys: UkrposhtaKeys) {}

  /** The sender (a client of the counterparty) — checks both eCom tokens. */
  async client(uuid: string) {
    const c = await this.ecom<{ uuid: string; name?: string; firstName?: string; lastName?: string; addressId?: number; postcode?: string }>('GET', `/clients/${encodeURIComponent(uuid)}`);
    return { uuid: c.uuid, name: c.name || [c.lastName, c.firstName].filter(Boolean).join(' ') || c.uuid, postcode: c.postcode ?? null };
  }

  async createShipment(s: UpCreateShipment) {
    const address = await this.ecom<{ id: number }>('POST', '/addresses', { postcode: s.recipient.postcode, country: 'UA', ...(s.recipient.city && { city: s.recipient.city }) }, false);
    const client = await this.ecom<{ uuid: string }>('POST', '/clients', {
      type: 'INDIVIDUAL', firstName: s.recipient.firstName, lastName: s.recipient.lastName, ...(s.recipient.middleName && { middleName: s.recipient.middleName }),
      phoneNumber: s.recipient.phone, addressId: address.id,
    });
    const sh = await this.ecom<{ uuid: string; barcode: string; deliveryPrice?: number; deliveryDate?: string }>('POST', '/shipments', {
      sender: { uuid: s.senderUuid }, recipient: { uuid: client.uuid }, recipientPhone: s.recipient.phone, recipientAddressId: address.id,
      deliveryType: 'W2W', type: 'STANDARD', paidByRecipient: s.payer === 'recipient', description: s.description.slice(0, 40),
      ...(s.orderNumber && { externalId: s.orderNumber }),
      ...(s.codAmount && { postPay: s.codAmount, postPayPaidByRecipient: true }),
      parcels: [{ weight: Math.max(1, Math.round(s.weightKg * 1000)), length: Math.max(1, Math.round(s.lengthCm)), declaredPrice: Math.max(0, Math.round(s.declaredValue)) }],
    });
    if (!sh?.barcode) throw new UkrposhtaError('carrier_rejected', 'no barcode');
    return { ref: sh.uuid, number: sh.barcode, cost: sh.deliveryPrice ?? null, estimated: sh.deliveryDate ? sh.deliveryDate.slice(0, 10) : null };
  }

  async deleteShipment(uuid: string) {
    await this.ecom('DELETE', `/shipments/${encodeURIComponent(uuid)}`);
  }

  /** Last status of up to 100 barcodes. */
  async track(barcodes: string[]) {
    const body = await this.call<{ found?: Record<string, UpStatus[] | UpStatus>; notFound?: string[] }>(
      `${this.root}/status-tracking/0.0.1/statuses/last/with-not-found`, 'POST', this.keys.bearerTracking, barcodes);
    return Object.entries(body.found ?? {}).map(([barcode, v]) => {
      const list = Array.isArray(v) ? v : [v];
      const last = list.at(-1) ?? {};
      return {
        number: barcode, code: String(last.event ?? ''), text: last.eventName ?? null, status: upStatus(last.event, last.eventReason_id),
        estimated: null as string | null, receivedAt: upStatus(last.event, last.eventReason_id) === 'delivered' && last.date ? new Date(last.date) : null,
        cost: null as number | null, raw: last as Record<string, unknown>,
      };
    });
  }

  private get root() {
    return this.base.replace(/\/+$/, '');
  }

  private ecom<T>(method: string, path: string, body?: unknown, token = true) {
    return this.call<T>(`${this.root}/ecom/0.0.1${path}${token ? `?token=${encodeURIComponent(this.keys.counterpartyToken)}` : ''}`, method, this.keys.bearerEcom, body);
  }

  private async call<T>(url: string, method: string, bearer: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, {
        method, headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new UkrposhtaError('carrier_unreachable', (e as Error).message);
    }
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (res.ok) return json as T;
    const err = (json ?? {}) as { code?: string; message?: string };
    const detail = (err.message ?? text).slice(0, 300) || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403 || err.code?.startsWith('UPE05')) throw new UkrposhtaError('carrier_key_invalid', detail);
    if (res.status >= 500) throw new UkrposhtaError('carrier_unreachable', detail);
    throw new UkrposhtaError('carrier_rejected', detail);
  }
}

interface UpStatus { barcode?: string; date?: string; event?: number; eventName?: string; eventReason_id?: number | null }

/** Ukrposhta tracking event codes → our status. 41000 with reason 10 is a return delivered to the sender. */
export function upStatus(event: number | undefined, reason?: number | null): ShipmentStatus | null {
  if (event == null) return null;
  if (event === 41000 && reason === 10) return 'returned';
  if (event === 41000 || event === 48000) return 'delivered';
  if (event === 10600 || event === 10602 || event === 10603) return 'canceled';
  if (event === 10100 || event === 10601) return 'created';
  if (event === 21700 || event === 21400) return 'arrived';
  if (event === 31200) return 'returning';
  return 'in_transit';
}
