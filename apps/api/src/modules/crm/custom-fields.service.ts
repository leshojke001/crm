import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { createCustomFieldSchema, updateCustomFieldSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { companies, contacts, customFieldDefinitions } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { AuditService } from '../audit/audit.service';

type Entity = 'company' | 'contact';
type Def = typeof customFieldDefinitions.$inferSelect;
interface Issue { path: string; code: 'custom'; message: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Checks one value against its definition; returns the normalized value or an error code. */
function normalize(def: Def, value: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  switch (def.dataType) {
    case 'text':
      return typeof value === 'string' && value.trim().length <= 1000 ? { ok: true, value: value.trim() } : { ok: false, message: 'field_text_invalid' };
    case 'number': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value.replace(',', '.')) : value;
      return typeof n === 'number' && Number.isFinite(n) ? { ok: true, value: n } : { ok: false, message: 'field_number_invalid' };
    }
    case 'date':
      return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(value)) ? { ok: true, value } : { ok: false, message: 'field_date_invalid' };
    case 'bool':
      return typeof value === 'boolean' ? { ok: true, value } : { ok: false, message: 'field_bool_invalid' };
    case 'select':
      return typeof value === 'string' && (def.options ?? []).includes(value) ? { ok: true, value } : { ok: false, message: 'field_option_invalid' };
    case 'url':
      return typeof value === 'string' && /^https?:\/\/[^\s/?#.]+\.\S+$/i.test(value.trim()) && value.length <= 500
        ? { ok: true, value: value.trim() } : { ok: false, message: 'field_url_invalid' };
  }
}

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

@Injectable()
export class CustomFieldsService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  list(entityType?: Entity) {
    return this.db.tx.select().from(customFieldDefinitions)
      .where(entityType ? eq(customFieldDefinitions.entityType, entityType) : undefined)
      .orderBy(customFieldDefinitions.entityType, customFieldDefinitions.sortOrder, customFieldDefinitions.label);
  }

  async create(input: z.output<typeof createCustomFieldSchema>) {
    const tx = this.db.tx;
    const [dup] = await tx.select({ id: customFieldDefinitions.id }).from(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.entityType, input.entityType), eq(customFieldDefinitions.key, input.key)));
    if (dup) throw Errors.conflict('field_key_taken');
    const [row] = await tx.insert(customFieldDefinitions).values({
      ...input, options: input.dataType === 'select' ? input.options ?? null : null, tenantId: currentMember().tenantId,
    }).returning();
    await this.audit.record({ action: 'custom_field.created', entityType: 'custom_field', entityId: row!.id, changes: { entityType: row!.entityType, key: row!.key, label: row!.label } });
    return row!;
  }

  async update(id: string, input: z.output<typeof updateCustomFieldSchema>) {
    const before = await this.get(id);
    if (input.options !== undefined && before.dataType !== 'select') throw Errors.badRequest('field_options_not_allowed');
    if (before.dataType === 'select' && input.options !== undefined && !input.options?.length) throw Errors.badRequest('field_options_required');
    const [row] = await this.db.tx.update(customFieldDefinitions).set(input).where(eq(customFieldDefinitions.id, id)).returning();
    return row!;
  }

  /** Deletes the definition and its stored values. */
  async remove(id: string) {
    const def = await this.get(id);
    const tx = this.db.tx;
    const table = def.entityType === 'company' ? companies : contacts;
    await tx.update(table).set({ customFields: sql`${table.customFields} - ${def.key}::text` }).where(sql`${table.customFields} ? ${def.key}::text`);
    await tx.delete(customFieldDefinitions).where(eq(customFieldDefinitions.id, id));
    await this.audit.record({ action: 'custom_field.deleted', entityType: 'custom_field', entityId: id, changes: { entityType: def.entityType, key: def.key, label: def.label } });
  }

  /**
   * Validates submitted values and merges them into the stored ones. Unknown keys are rejected;
   * an empty value removes the field. Required fields must be filled on creation and cannot be
   * cleared later (records created before a field became required are not blocked).
   */
  async apply(entityType: Entity, input: Record<string, unknown> | undefined, current: Record<string, unknown> | null): Promise<Record<string, unknown>> {
    const defs = await this.list(entityType);
    const out: Record<string, unknown> = { ...(current ?? {}) };
    const issues: Issue[] = [];
    const add = (key: string, message: string) => issues.push({ path: `customFields.${key}`, code: 'custom', message });
    for (const [key, value] of Object.entries(input ?? {})) {
      const def = defs.find((d) => d.key === key);
      if (!def) { add(key, 'field_unknown'); continue; }
      if (isEmpty(value)) {
        if (def.isRequired) add(key, 'field_required');
        delete out[key];
        continue;
      }
      const r = normalize(def, value);
      if (r.ok) out[key] = r.value; else add(key, r.message);
    }
    if (current === null) for (const d of defs) if (d.isRequired && isEmpty(out[d.key]) && !issues.some((i) => i.path === `customFields.${d.key}`)) add(d.key, 'field_required');
    if (issues.length) throw Errors.badRequest('validation_failed', issues);
    return out;
  }

  private async get(id: string) {
    const [row] = await this.db.tx.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.id, id));
    if (!row) throw Errors.notFound('field_not_found');
    return row;
  }
}
