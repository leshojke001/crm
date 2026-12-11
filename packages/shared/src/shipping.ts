import { z } from 'zod';
import { optText } from './schemas';

// ---------------------------------------------------------------------------
// Delivery services: delivery notes (ТТН) for orders through the organization's own carrier account.
// ---------------------------------------------------------------------------
export const CARRIERS = ['novaposhta', 'ukrposhta'] as const;
export type CarrierKind = (typeof CARRIERS)[number];
export const SHIPMENT_STATUSES = ['created', 'in_transit', 'arrived', 'delivered', 'returning', 'returned', 'canceled'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];
/** No further changes are expected: tracking stops. */
export const FINAL_SHIPMENT_STATUSES: readonly ShipmentStatus[] = ['delivered', 'returned', 'canceled'];

/** Ukrainian mobile number as carriers want it: 380XXXXXXXXX. Accepts +380…, 380…, 0XX…, with spaces and dashes. */
export function normalizeUaPhone(v: string): string | null {
  const d = v.replace(/[\s()+-]/g, '');
  if (!/^\d+$/.test(d)) return null;
  const full = d.length === 10 && d.startsWith('0') ? `38${d}` : d.length === 9 ? `380${d}` : d;
  return /^380\d{9}$/.test(full) ? full : null;
}
const uaPhone = z.string().trim().transform((v, ctx) => {
  const p = normalizeUaPhone(v);
  if (!p) ctx.addIssue({ code: 'custom', message: 'phone_invalid' });
  return p ?? v;
});
const ref = z.string().trim().min(1).max(64);
const place = z.object({ ref, name: z.string().trim().min(1).max(300) });

const defaults = {
  isActive: z.boolean().default(true),
  defaultPayer: z.enum(['sender', 'recipient']).default('recipient'),
  defaultDescription: optText(100),
  defaultWeight: z.coerce.number().positive().max(1000).optional(),
};
const secret = z.string().trim().max(500).optional();

/** Connection of a carrier business account. Blank secrets keep the stored ones (they are never sent back). */
export const carrierSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('novaposhta'),
    apiKey: secret,
    /** Sender (counterparty) and its contact person; the first ones of the account when not given. */
    senderRef: ref.optional(),
    contactRef: ref.optional(),
    senderPhone: uaPhone.optional(),
    /** Branch the parcels are handed in at. */
    city: place.optional(),
    warehouse: place.optional(),
    ...defaults,
  }),
  z.object({
    kind: z.literal('ukrposhta'),
    bearerEcom: secret,
    counterpartyToken: secret,
    bearerTracking: secret,
    /** UUID of the sender (a client of the counterparty, with its address). */
    senderUuid: z.string().trim().uuid().optional(),
    ...defaults,
  }),
]);

const postcode = z.string().trim().regex(/^\d{5}$/, 'postcode_invalid');

export const createShipmentSchema = z.object({
  carrier: z.enum(CARRIERS).default('novaposhta'),
  lastName: z.string().trim().min(1).max(60),
  firstName: z.string().trim().min(1).max(60),
  middleName: optText(60),
  phone: uaPhone,
  /** Nova Poshta: city and branch / parcel locker from the carrier's directory. */
  city: place.optional(),
  warehouse: place.extend({ postomat: z.boolean().default(false) }).optional(),
  /** Ukrposhta: the recipient's post office by its postcode. */
  postcode: postcode.optional(),
  cityName: optText(100),
  payer: z.enum(['sender', 'recipient']),
  weight: z.coerce.number().positive().max(1000),
  seats: z.coerce.number().int().min(1).max(100).default(1),
  /** Declared value; the order total when not given. */
  declaredValue: z.coerce.number().min(0).max(10_000_000).optional(),
  /** Cash on delivery (накладений платіж) the recipient pays for the goods. */
  codAmount: z.coerce.number().positive().max(10_000_000).optional(),
  description: z.string().trim().min(1).max(100),
  /** Parcel size in cm; required for a parcel locker (поштомат); Ukrposhta needs the longest side. */
  length: z.coerce.number().positive().max(1000).optional(),
  width: z.coerce.number().positive().max(1000).optional(),
  height: z.coerce.number().positive().max(1000).optional(),
}).superRefine((v, ctx) => {
  if (v.carrier === 'novaposhta') {
    if (!v.city) ctx.addIssue({ code: 'custom', message: 'field_required', path: ['city'] });
    if (!v.warehouse) ctx.addIssue({ code: 'custom', message: 'field_required', path: ['warehouse'] });
    if (v.warehouse?.postomat && !(v.length && v.width && v.height)) ctx.addIssue({ code: 'custom', message: 'parcel_size_required', path: ['length'] });
  } else {
    if (!v.postcode) ctx.addIssue({ code: 'custom', message: 'postcode_invalid', path: ['postcode'] });
    if (!v.length) ctx.addIssue({ code: 'custom', message: 'parcel_length_required', path: ['length'] });
  }
});

/** Public tracking page of the carrier. */
export function trackingUrl(carrier: CarrierKind, number: string): string {
  return carrier === 'novaposhta'
    ? `https://novaposhta.ua/tracking/?cargo_number=${encodeURIComponent(number)}`
    : `https://track.ukrposhta.ua/tracking_UA.html?barcode=${encodeURIComponent(number)}`;
}
