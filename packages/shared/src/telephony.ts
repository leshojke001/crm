import { z } from 'zod';

// ---------------------------------------------------------------------------
// IP telephony through the organization's own PBX account (Binotel, Ringostat).
// ---------------------------------------------------------------------------
export const TELEPHONY_PROVIDERS = ['binotel', 'ringostat'] as const;
export type TelephonyProvider = (typeof TELEPHONY_PROVIDERS)[number];
export const CALL_STATUSES = ['ringing', 'answered', 'missed', 'no_answer'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

const secret = z.string().trim().max(200).optional();
const common = { isActive: z.boolean().default(true), missedTasks: z.boolean().default(true) };

/** Blank secrets keep the stored ones (they are never sent back). */
export const telephonyProviderSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('binotel'), key: secret, secret, ...common }),
  z.object({ kind: z.literal('ringostat'), authKey: secret, projectId: z.string().trim().regex(/^\d{1,20}$/, 'project_id_invalid').optional(), ...common }),
]);

/** Employee ↔ PBX line (Binotel internal number; Ringostat SIP login, employee id or phone). null removes it. */
export const phoneExtensionsSchema = z.object({
  items: z.array(z.object({ memberId: z.string().uuid(), extension: z.string().trim().max(60).nullable() })).max(500),
});

export const clickToCallSchema = z.object({
  phone: z.string().trim().min(3).max(40),
  contactId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
});

export const callsQuerySchema = z.object({
  status: z.enum(CALL_STATUSES).optional(),
  direction: z.enum(['in', 'out']).optional(),
  memberId: z.string().uuid().optional(),
  q: z.string().trim().max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Last 9 digits: the part of a Ukrainian number that is the same in 0XX…, 380XX… and +38 (0XX) … forms. */
export function phoneTail(v: string | null | undefined): string | null {
  const d = (v ?? '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : null;
}
