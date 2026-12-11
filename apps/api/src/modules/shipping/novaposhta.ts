import type { ShipmentStatus } from '@crm/shared';

/**
 * Nova Poshta API 2.0 (https://developers.novaposhta.ua): every call is POST {apiKey, modelName, calledMethod,
 * methodProperties} to one JSON endpoint; the answer is {success, data[], errors[], errorCodes[], …}.
 */
export class NovaPoshtaError extends Error {
  constructor(readonly code: 'carrier_key_invalid' | 'carrier_unreachable' | 'carrier_rejected', readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

interface Envelope<T> { success: boolean; data: T[]; errors?: string[] | Record<string, string>; errorCodes?: string[] }
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v && typeof v === 'object' ? Object.values(v).map(String) : []);

export interface NpCreateDocument {
  payer: 'sender' | 'recipient';
  date: Date;
  weight: number;
  seats: number;
  declaredValue: number;
  description: string;
  sender: { ref: string; contactRef: string; phone: string; cityRef: string; warehouseRef: string };
  recipient: { ref: string; contactRef: string; phone: string; cityRef: string; warehouseRef: string; postomat: boolean };
  codAmount?: number;
  size?: { length: number; width: number; height: number };
  /** Our order number, shown in the carrier's cabinet. */
  orderNumber?: string;
}

export class NovaPoshtaClient {
  constructor(private readonly url: string, private readonly apiKey: string) {}

  async cities(q: string) {
    const rows = await this.call<{ Ref: string; Description: string; AreaDescription?: string; SettlementTypeDescription?: string }>('Address', 'getCities', { FindByString: q, Limit: '20', Page: '1' });
    return rows.map((c) => ({ ref: c.Ref, name: c.Description, hint: [c.SettlementTypeDescription, c.AreaDescription && `${c.AreaDescription} обл.`].filter(Boolean).join(', ') }));
  }

  async warehouses(cityRef: string, q: string) {
    const rows = await this.call<{ Ref: string; Description: string; Number: string; CategoryOfWarehouse?: string; TotalMaxWeightAllowed?: string }>(
      'Address', 'getWarehouses', { CityRef: cityRef, FindByString: q, Limit: '50', Page: '1' });
    return rows.map((w) => ({ ref: w.Ref, name: w.Description, number: w.Number, postomat: w.CategoryOfWarehouse === 'Postomat' }));
  }

  /** Senders of the account (usually one) with their contact persons. */
  async senders() {
    const senders = await this.call<{ Ref: string; Description: string }>('Counterparty', 'getCounterparties', { CounterpartyProperty: 'Sender', Page: '1' });
    return Promise.all(senders.map(async (s) => {
      const contacts = await this.call<{ Ref: string; Description: string; Phones?: string }>('Counterparty', 'getCounterpartyContactPersons', { Ref: s.Ref, Page: '1' });
      return { ref: s.Ref, name: s.Description, contacts: contacts.map((c) => ({ ref: c.Ref, name: c.Description, phone: c.Phones ?? '' })) };
    }));
  }

  /** A private person recipient; Nova Poshta returns the existing one for the same name and phone. */
  async recipient(p: { lastName: string; firstName: string; middleName?: string | null; phone: string }) {
    const [r] = await this.call<{ Ref: string; ContactPerson?: { data?: { Ref: string }[] } }>('Counterparty', 'save', {
      CounterpartyType: 'PrivatePerson', CounterpartyProperty: 'Recipient', LastName: p.lastName, FirstName: p.firstName, MiddleName: p.middleName ?? '', Phone: p.phone,
    });
    const contactRef = r?.ContactPerson?.data?.[0]?.Ref;
    if (!r?.Ref || !contactRef) throw new NovaPoshtaError('carrier_rejected', 'recipient not created');
    return { ref: r.Ref, contactRef };
  }

  async createDocument(d: NpCreateDocument) {
    const [doc] = await this.call<{ Ref: string; IntDocNumber: string; CostOnSite?: number | string; EstimatedDeliveryDate?: string }>('InternetDocument', 'save', {
      PayerType: d.payer === 'sender' ? 'Sender' : 'Recipient',
      PaymentMethod: 'Cash',
      DateTime: npDate(d.date),
      CargoType: 'Parcel',
      Weight: String(d.weight),
      ServiceType: d.recipient.postomat ? 'WarehousePostomat' : 'WarehouseWarehouse',
      SeatsAmount: String(d.seats),
      Description: d.description,
      Cost: String(Math.max(1, Math.round(d.declaredValue))),
      CitySender: d.sender.cityRef, Sender: d.sender.ref, SenderAddress: d.sender.warehouseRef, ContactSender: d.sender.contactRef, SendersPhone: d.sender.phone,
      CityRecipient: d.recipient.cityRef, Recipient: d.recipient.ref, RecipientAddress: d.recipient.warehouseRef, ContactRecipient: d.recipient.contactRef,
      RecipientsPhone: d.recipient.phone,
      ...(d.orderNumber && { InfoRegClientBarcodes: d.orderNumber }),
      ...(d.codAmount && { BackwardDeliveryData: [{ PayerType: 'Recipient', CargoType: 'Money', RedeliveryString: String(d.codAmount) }] }),
      ...(d.size && {
        OptionsSeat: [{ weight: String(d.weight), volumetricLength: String(d.size.length), volumetricWidth: String(d.size.width), volumetricHeight: String(d.size.height) }],
      }),
    });
    if (!doc?.IntDocNumber) throw new NovaPoshtaError('carrier_rejected', 'no document number');
    return { ref: doc.Ref, number: doc.IntDocNumber, cost: doc.CostOnSite != null ? Number(doc.CostOnSite) : null, estimated: isoDate(doc.EstimatedDeliveryDate) };
  }

  async deleteDocument(ref: string) {
    await this.call('InternetDocument', 'delete', { DocumentRefs: ref });
  }

  /** Statuses of up to 100 documents. */
  async track(docs: { number: string; phone?: string }[]) {
    const rows = await this.call<{ Number: string; StatusCode: string | number; Status: string; ScheduledDeliveryDate?: string; RecipientDateTime?: string; DocumentCost?: string | number }>(
      'TrackingDocument', 'getStatusDocuments', { Documents: docs.map((d) => ({ DocumentNumber: d.number, Phone: d.phone ?? '' })) });
    return rows.map((r) => ({
      number: r.Number, code: String(r.StatusCode), text: r.Status, status: npStatus(r.StatusCode),
      estimated: isoDate(r.ScheduledDeliveryDate), receivedAt: npDateTime(r.RecipientDateTime),
      cost: r.DocumentCost != null && r.DocumentCost !== '' ? Number(r.DocumentCost) : null, raw: r as unknown as Record<string, unknown>,
    }));
  }

  private async call<T>(modelName: string, calledMethod: string, methodProperties: Record<string, unknown>): Promise<T[]> {
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: this.apiKey, modelName, calledMethod, methodProperties }), signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new NovaPoshtaError('carrier_unreachable', (e as Error).message);
    }
    let body: Envelope<T>;
    try {
      body = (await res.json()) as Envelope<T>;
    } catch {
      throw new NovaPoshtaError('carrier_unreachable', `HTTP ${res.status}`);
    }
    if (!body.success) {
      const errors = list(body.errors);
      const detail = errors.join('; ').slice(0, 300) || `HTTP ${res.status}`;
      throw new NovaPoshtaError(errors.some((e) => /api ?key/i.test(e)) ? 'carrier_key_invalid' : 'carrier_rejected', detail);
    }
    return Array.isArray(body.data) ? body.data : [];
  }
}

/** Nova Poshta status codes → our status. Unknown codes keep the parcel in transit. */
export function npStatus(code: string | number): ShipmentStatus | null {
  const c = Number(code);
  if (c === 1) return 'created';
  if (c === 2) return 'canceled';
  if (c === 3) return null; // number not found (yet)
  if (c === 7 || c === 8) return 'arrived';
  if (c === 9 || c === 10 || c === 11 || c === 106) return 'delivered';
  if (c === 102 || c === 103 || c === 105) return 'returning';
  return 'in_transit';
}

/** dd.mm.yyyy in Kyiv. */
export function npDate(d: Date): string {
  const p = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${g('day')}.${g('month')}.${g('year')}`;
}

/** "dd.mm.yyyy" or "yyyy-mm-dd hh:mm:ss" → "yyyy-mm-dd". */
export function isoDate(v: string | undefined | null): string | null {
  if (!v) return null;
  const a = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(v);
  if (a) return `${a[3]}-${a[2]}-${a[1]}`;
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return b ? `${b[1]}-${b[2]}-${b[3]}` : null;
}

/** "dd.mm.yyyy hh:mm:ss" or "yyyy-mm-dd hh:mm:ss" (Kyiv time) → Date. */
function npDateTime(v: string | undefined): Date | null {
  const d = isoDate(v);
  if (!d || !v) return null;
  const t = /(\d{2}):(\d{2})(?::(\d{2}))?/.exec(v.slice(10));
  // Kyiv is UTC+2 / +3; an hour off does not matter for "delivered at"
  const at = new Date(`${d}T${t ? `${t[1]}:${t[2]}:${t[3] ?? '00'}` : '12:00:00'}+02:00`);
  return Number.isNaN(at.getTime()) ? null : at;
}
