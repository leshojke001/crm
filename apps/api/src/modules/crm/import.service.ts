import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  createCompanySchema, createContactSchema, CUSTOM_FIELD_PREFIX, type createImportSchema, type importBatchSchema,
  type ImportEntity, type importPreviewSchema, type importRowSchema, updateCompanySchema, updateContactSchema,
} from '@crm/shared';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import { companies, companyContacts, contacts, importJobs, members, tags, users } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { can, memberNames } from './access';
import { CompaniesService } from './companies.service';
import { ContactsService } from './contacts.service';
import { CustomFieldsService } from './custom-fields.service';
import { TagsService } from './tags.service';

type Row = z.output<typeof importRowSchema>;
type Options = { entity: ImportEntity; duplicates: 'skip' | 'update' | 'create'; tagIds: string[]; ownerId?: string | null; createCompanies: boolean };
type FieldErrors = Record<string, string>;
export type RowResult = { n: number; status: 'created' | 'updated' | 'skipped' | 'failed'; id?: string; errors?: FieldErrors; duplicateOf?: string };

const MAX_STORED_ERRORS = 500;
const TRUE = new Set(['1', 'так', 'да', 'yes', 'y', 'true', '+', 'є', 'x', 'v', '✓']);
const FALSE = new Set(['0', 'ні', 'нет', 'no', 'n', 'false', '-', '']);

/** Raised for a row that cannot be imported; the field → code map goes to the report. */
class RowError extends Error {
  constructor(readonly errors: FieldErrors) { super('row'); }
}

/** "31.12.1990", "31/12/1990", "1990-12-31" → "1990-12-31". */
export function parseDate(v: string): string | null {
  const s = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  let [y, mo, d] = m ? [m[1], m[2], m[3]] : [];
  if (!m && (m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s))) [d, mo, y] = [m[1], m[2], m[3]];
  if (!y) return null;
  const iso = `${y}-${mo!.padStart(2, '0')}-${d!.padStart(2, '0')}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().startsWith(iso) ? iso : null;
}

export function parseBool(v: string): boolean | null {
  const s = v.trim().toLowerCase();
  return TRUE.has(s) ? true : FALSE.has(s) ? false : null;
}

/** "Шевченко Ірина Петрівна" → last, first, middle (the usual order in Ukrainian lists); one word is a first name. */
export function splitFullName(v: string) {
  const parts = v.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return { firstName: parts[0]! };
  if (parts.length === 2) return { lastName: parts[0]!, firstName: parts[1]! };
  return { lastName: parts[0]!, firstName: parts[1]!, middleName: parts.slice(2).join(' ') };
}

/** Restores leading zeros of an ЄДРПОУ that a spreadsheet turned into a number (1234567 → 01234567). */
export function normalizeTaxId(v: string) {
  const s = v.replace(/\s/g, '');
  return /^\d{5,7}$/.test(s) ? s.padStart(8, '0') : s;
}

const phone9 = (v: string) => v.replace(/[^0-9]/g, '').slice(-9);

function errorsOf(err: unknown): FieldErrors {
  if (err instanceof RowError) return err.errors;
  if (err instanceof AppError) {
    if (err.code === 'validation_failed' && Array.isArray(err.details)) {
      const out: FieldErrors = {};
      for (const d of err.details as { path: string; message: string }[]) {
        const key = d.path.startsWith('customFields.') ? `${CUSTOM_FIELD_PREFIX}${d.path.slice(13)}` : d.path || '_';
        out[key] ??= d.message;
      }
      return out;
    }
    return { _: err.code };
  }
  throw err; // unexpected failures are not hidden in the report
}

/** Per-request caches so that a batch does not look up the same tag / owner / company again. */
class Lookups {
  tags = new Map<string, string>();       // lower(name) → id
  owners = new Map<string, string | null>();
  companies = new Map<string, string | null>();
}

@Injectable()
export class ImportService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly fields: CustomFieldsService,
    private readonly tagsService: TagsService,
    private readonly companiesService: CompaniesService,
    private readonly contactsService: ContactsService,
  ) {}

  // ------------------------------------------------------------------ jobs
  async list() {
    const rows = await this.db.tx.select().from(importJobs).orderBy(desc(importJobs.createdAt)).limit(50);
    const names = await memberNames(this.db, rows.map((r) => r.createdBy));
    return rows.map(({ errors: _e, options: _o, ...r }) => ({ ...r, createdByName: r.createdBy ? names.get(r.createdBy) ?? null : null }));
  }

  async get(id: string) {
    const [row] = await this.db.tx.select().from(importJobs).where(eq(importJobs.id, id));
    if (!row) throw Errors.notFound('import_not_found');
    const names = await memberNames(this.db, [row.createdBy, row.undoneBy]);
    return { ...row, createdByName: row.createdBy ? names.get(row.createdBy) ?? null : null, undoneByName: row.undoneBy ? names.get(row.undoneBy) ?? null : null };
  }

  async create(input: z.output<typeof createImportSchema>) {
    const me = currentMember();
    await this.tagsService.assertExist(input.tagIds);
    const { entity, fileName, totalRows, duplicates, mapping, ...options } = input;
    const [row] = await this.db.tx.insert(importJobs).values({
      tenantId: me.tenantId, entity, fileName, totalRows, duplicates, options: { ...options, mapping }, createdBy: me.id,
    }).returning();
    return this.get(row!.id);
  }

  /** Imports one batch of rows; every row runs in its own savepoint, so a bad row does not stop the others. */
  async batch(id: string, input: z.output<typeof importBatchSchema>) {
    const job = await this.get(id);
    if (job.createdBy !== currentMember().id) throw Errors.forbidden('import_not_owner');
    if (job.status !== 'running') throw Errors.conflict('import_finished');
    const o = job.options as Partial<Options>;
    const opts: Options = { entity: job.entity, duplicates: job.duplicates, tagIds: o.tagIds ?? [], ownerId: o.ownerId, createCompanies: o.createCompanies ?? true };
    const results = await this.run(opts, input.rows, false, job.id);
    const tx = this.db.tx;
    const count = (s: RowResult['status']) => results.filter((r) => r.status === s).length;
    const failed = results.filter((r) => r.status === 'failed').map((r) => ({ n: r.n, errors: r.errors ?? {} }));
    await tx.update(importJobs).set({
      created: sql`${importJobs.created} + ${count('created')}`, updated: sql`${importJobs.updated} + ${count('updated')}`,
      skipped: sql`${importJobs.skipped} + ${count('skipped')}`, failed: sql`${importJobs.failed} + ${failed.length}`,
      errors: failed.length
        ? sql`(SELECT coalesce(jsonb_agg(e), '[]') FROM (SELECT e FROM jsonb_array_elements(${importJobs.errors} || ${JSON.stringify(failed)}::jsonb) e LIMIT ${MAX_STORED_ERRORS}) x)`
        : importJobs.errors,
    }).where(eq(importJobs.id, id));
    return { results };
  }

  async finish(id: string) {
    const job = await this.get(id);
    if (job.createdBy !== currentMember().id) throw Errors.forbidden('import_not_owner');
    if (job.status !== 'running') throw Errors.conflict('import_finished');
    await this.db.tx.update(importJobs).set({ status: 'completed', finishedAt: new Date() }).where(eq(importJobs.id, id));
    const done = await this.get(id);
    await this.audit.record({
      action: 'import.completed', entityType: 'import', entityId: id,
      changes: { entity: done.entity, fileName: done.fileName, created: done.created, updated: done.updated, skipped: done.skipped, failed: done.failed },
    });
    return done;
  }

  /** Deletes (softly) the records that the import created and that still exist. Updated records stay as they are. */
  async undo(id: string) {
    const job = await this.get(id);
    if (job.status === 'undone') throw Errors.conflict('import_already_undone');
    const tx = this.db.tx;
    const me = currentMember();
    const table = job.entity === 'company' ? companies : contacts;
    const removed = await tx.update(table).set({ deletedAt: new Date() })
      .where(and(eq(table.importId, id), isNull(table.deletedAt))).returning({ id: table.id });
    if (job.entity === 'contact') {
      // companies that this import created for its contacts
      const extra = await tx.update(companies).set({ deletedAt: new Date() })
        .where(and(eq(companies.importId, id), isNull(companies.deletedAt))).returning({ id: companies.id });
      removed.push(...extra);
    }
    await tx.update(importJobs).set({ status: 'undone', undoneAt: new Date(), undoneBy: me.id, finishedAt: job.finishedAt ?? new Date() }).where(eq(importJobs.id, id));
    await this.audit.record({ action: 'import.undone', entityType: 'import', entityId: id, changes: { fileName: job.fileName, removed: removed.length } });
    return this.get(id);
  }

  /** Checks rows without writing anything: what would be created, updated, skipped and which rows have errors. */
  async preview(input: z.output<typeof importPreviewSchema>) {
    const { rows, ...opts } = input;
    if (opts.tagIds.length) await this.tagsService.assertExist(opts.tagIds);
    const results = await this.run(opts, rows, true);
    return { results };
  }

  // ------------------------------------------------------------------ rows
  private async run(opts: Options, rows: Row[], dryRun: boolean, jobId?: string) {
    const tx = this.db.tx;
    const out: RowResult[] = [];
    let lookups = new Lookups();
    for (const row of rows) {
      if (!dryRun) await tx.execute(sql`SAVEPOINT import_row`);
      try {
        const r = await this.importRow(opts, row, dryRun, lookups, jobId);
        if (!dryRun) await tx.execute(sql`RELEASE SAVEPOINT import_row`);
        out.push(r);
      } catch (err) {
        if (!dryRun) {
          await tx.execute(sql`ROLLBACK TO SAVEPOINT import_row`);
          await tx.execute(sql`RELEASE SAVEPOINT import_row`);
          lookups = new Lookups(); // tags / companies created by the failed row are gone
        }
        out.push({ n: row.n, status: 'failed', errors: errorsOf(err) });
      }
    }
    return out;
  }

  private async importRow(opts: Options, row: Row, dryRun: boolean, lk: Lookups, jobId?: string): Promise<RowResult> {
    const v = Object.fromEntries(Object.entries(row.values).map(([k, x]) => [k, x?.trim() ? x.trim() : null])) as Record<string, string | null>;
    const errors: FieldErrors = {};
    const isCompany = opts.entity === 'company';

    // plain fields → typed input
    const input: Record<string, unknown> = {};
    const custom: Record<string, unknown> = {};
    const defs = await this.fields.list(opts.entity);
    for (const [key, raw] of Object.entries(v)) {
      if (raw === null) continue;
      if (key.startsWith(CUSTOM_FIELD_PREFIX)) {
        const def = defs.find((d) => d.key === key.slice(CUSTOM_FIELD_PREFIX.length));
        if (!def) { errors[key] = 'field_unknown'; continue; }
        if (def.dataType === 'bool') { const b = parseBool(raw); if (b === null) errors[key] = 'field_bool_invalid'; else custom[def.key] = b; }
        else if (def.dataType === 'date') { const d = parseDate(raw); if (!d) errors[key] = 'field_date_invalid'; else custom[def.key] = d; }
        else custom[def.key] = raw;
        continue;
      }
      switch (key) {
        case 'tags': case 'owner': case 'company': case 'fullName': break;
        case 'kind': {
          const s = raw.toLowerCase();
          const sup = /постач|поставщ|supplier|vendor/.test(s), cus = /клієнт|клиент|покуп|customer|client|buyer/.test(s), both = /обидв|оба|both/.test(s);
          if (!sup && !cus && !both) errors.kind = 'import_kind_invalid';
          input.isCustomer = cus || both || !sup;
          input.isSupplier = sup || both;
          break;
        }
        case 'taxId': input.taxId = normalizeTaxId(raw); break;
        case 'currency': input.currency = raw.toUpperCase(); break;
        case 'paymentTermsDays': { const n = Number(raw.replace(',', '.')); if (!Number.isInteger(n)) errors.paymentTermsDays = 'import_number_invalid'; else input.paymentTermsDays = n; break; }
        case 'birthday': { const d = parseDate(raw); if (!d) errors.birthday = 'field_date_invalid'; else input.birthday = d; break; }
        case 'consentMarketing': { const b = parseBool(raw); if (b === null) errors.consentMarketing = 'field_bool_invalid'; else input.consentMarketing = b; break; }
        case 'companyRole': if (!isCompany) input.companyRole = raw; break;
        default: input[key] = raw;
      }
    }
    if (!isCompany && v.fullName && !v.firstName && !v.lastName) Object.assign(input, splitFullName(v.fullName));

    // validate with the same schema as the forms
    const schema = isCompany ? createCompanySchema : createContactSchema;
    const parsed = schema.safeParse({ ...input, customFields: undefined });
    if (!parsed.success) {
      for (const i of parsed.error.issues) {
        const field = String(i.path[0] ?? '_');
        errors[field] ??= i.message && !i.message.includes(' ') ? i.message
          : field === 'email' ? 'email_invalid' : i.code === 'too_big' ? 'import_value_too_long' : 'import_value_invalid';
      }
    }
    // custom field values are checked together with the others, so the report lists all problems of a row
    if (Object.keys(custom).length) {
      try { await this.fields.apply(opts.entity, custom, {}); } catch (err) { Object.assign(errors, errorsOf(err)); }
    }
    if (Object.keys(errors).length) throw new RowError(errors);
    const data = parsed.data as Record<string, unknown>;

    // references
    const ownerId = v.owner ? await this.owner(v.owner, lk) : opts.ownerId;
    const tagIds = [...new Set([...opts.tagIds, ...(v.tags ? await this.tagIdsOf(v.tags, lk, dryRun) : [])])];
    const duplicate = opts.duplicates === 'create' ? null : await this.findDuplicate(opts.entity, data);

    if (duplicate) {
      if (opts.duplicates === 'skip') return { n: row.n, status: 'skipped', duplicateOf: duplicate };
      if (!(await can(this.db, opts.entity, duplicate, 'update'))) return { n: row.n, status: 'skipped', duplicateOf: duplicate, errors: { _: 'import_no_access' } };
      // update: only filled cells change; tags are added
      const patch: Record<string, unknown> = {};
      for (const k of Object.keys(input)) if (k !== 'companyRole') patch[k] = data[k];
      if (ownerId !== undefined && v.owner) patch.ownerId = ownerId;
      if (Object.keys(custom).length) patch.customFields = custom;
      if (tagIds.length) patch.tagIds = [...new Set([...(await this.currentTags(opts.entity, duplicate)), ...tagIds])];
      const companyId = !isCompany && v.company ? await this.company(v.company, opts.createCompanies, lk, dryRun, jobId) : null;
      if (dryRun) {
        if (Object.keys(custom).length) await this.fields.apply(opts.entity, custom, {});
        return { n: row.n, status: 'updated', id: duplicate };
      }
      if (Object.keys(patch).length) {
        const upd = isCompany ? updateCompanySchema.parse(patch) : updateContactSchema.parse(patch);
        if (isCompany) await this.companiesService.update(duplicate, upd as never); else await this.contactsService.update(duplicate, upd as never);
      }
      if (companyId) await this.linkContact(companyId, duplicate, (input.companyRole as string | undefined) ?? null);
      return { n: row.n, status: 'updated', id: duplicate };
    }

    const companyId = !isCompany && v.company ? await this.company(v.company, opts.createCompanies, lk, dryRun, jobId) : null;
    if (dryRun) {
      await this.fields.apply(opts.entity, custom, null); // required custom fields and value checks
      return { n: row.n, status: 'created' };
    }
    const create = { ...data, ...(ownerId !== undefined && { ownerId }), tagIds, customFields: custom, ...(companyId && { companyId }) };
    const created = isCompany ? await this.companiesService.create(create as never) : await this.contactsService.create(create as never);
    const table = isCompany ? companies : contacts;
    await this.db.tx.update(table).set({ importId: jobId! }).where(eq(table.id, created.id));
    return { n: row.n, status: 'created', id: created.id };
  }

  /** Existing record that the row repeats: companies by code, e-mail, phone or exact name; contacts by e-mail or phone. */
  private async findDuplicate(entity: ImportEntity, d: Record<string, unknown>): Promise<string | null> {
    const tx = this.db.tx;
    const table = entity === 'company' ? companies : contacts;
    const probes = [];
    if (entity === 'company' && d.taxId) probes.push(eq(companies.taxId, d.taxId as string));
    if (d.email) probes.push(eq(table.email, d.email as string));
    if (d.phone && phone9(d.phone as string).length === 9) probes.push(sql`right(regexp_replace(${table.phone}, '[^0-9]', '', 'g'), 9) = ${phone9(d.phone as string)} AND ${table.phone} IS NOT NULL`);
    if (entity === 'company' && d.name) probes.push(sql`lower(${companies.name}) = ${(d.name as string).toLowerCase()}`);
    for (const p of probes) {
      const [hit] = await tx.select({ id: table.id }).from(table).where(and(p, isNull(table.deletedAt))).limit(1);
      if (hit) return hit.id;
    }
    return null;
  }

  /** Responsible employee by e-mail or full name. */
  private async owner(value: string, lk: Lookups) {
    const key = value.toLowerCase();
    if (!lk.owners.has(key)) {
      const [m] = await this.db.tx.select({ id: members.id }).from(members).innerJoin(users, eq(users.id, members.userId))
        .where(and(eq(members.status, 'active'), sql`(${users.email} = ${value} OR lower(${users.fullName}) = ${key})`)).limit(1);
      lk.owners.set(key, m?.id ?? null);
    }
    const id = lk.owners.get(key);
    if (!id) throw new RowError({ owner: 'owner_not_found' });
    return id;
  }

  /** Tag names separated by "," or ";". Unknown tags are created when the member may manage tags. */
  private async tagIdsOf(value: string, lk: Lookups, dryRun: boolean) {
    const names = [...new Set(value.split(/[,;]/).map((s) => s.trim()).filter(Boolean))].slice(0, 30);
    const missing = names.filter((n) => !lk.tags.has(n.toLowerCase()));
    if (missing.length) {
      const found = await this.db.tx.select({ id: tags.id, name: tags.name }).from(tags)
        .where(inArray(sql`lower(${tags.name})`, missing.map((n) => n.toLowerCase())));
      for (const f of found) lk.tags.set(f.name.toLowerCase(), f.id);
    }
    const ids: string[] = [];
    for (const name of names) {
      let id = lk.tags.get(name.toLowerCase());
      if (!id) {
        if (!currentMember().permissions.has('crm.settings.manage')) throw new RowError({ tags: 'import_tag_unknown' });
        if (name.length > 40) throw new RowError({ tags: 'import_value_invalid' });
        if (dryRun) continue;
        id = (await this.tagsService.create({ name, color: 'slate' })).id;
        lk.tags.set(name.toLowerCase(), id);
      }
      ids.push(id);
    }
    return ids;
  }

  /** Company of a contact by its code (8 or 10 digits) or exact name; created when allowed and not found. */
  private async company(value: string, createMissing: boolean, lk: Lookups, dryRun: boolean, jobId?: string) {
    const key = value.toLowerCase();
    if (!lk.companies.has(key)) {
      const code = normalizeTaxId(value);
      const [hit] = await this.db.tx.select({ id: companies.id }).from(companies)
        .where(and(isNull(companies.deletedAt), /^\d{8}$|^\d{10}$/.test(code) ? eq(companies.taxId, code) : sql`lower(${companies.name}) = ${key}`)).limit(1);
      lk.companies.set(key, hit?.id ?? null);
    }
    let id = lk.companies.get(key) ?? null;
    if (id && !(await can(this.db, 'company', id, 'update'))) throw new RowError({ company: 'company_not_found' });
    if (!id) {
      if (!createMissing) throw new RowError({ company: 'company_not_found' });
      if (value.length < 2) throw new RowError({ company: 'import_value_invalid' });
      if (dryRun) return null;
      id = (await this.companiesService.create(createCompanySchema.parse({ name: value }))).id;
      await this.db.tx.update(companies).set({ importId: jobId! }).where(eq(companies.id, id));
      lk.companies.set(key, id);
    }
    return id;
  }

  private async linkContact(companyId: string, contactId: string, role: string | null) {
    const [linked] = await this.db.tx.select({ x: companyContacts.contactId }).from(companyContacts)
      .where(and(eq(companyContacts.companyId, companyId), eq(companyContacts.contactId, contactId)));
    if (!linked) await this.companiesService.link(companyId, { contactId, role, isPrimary: false });
  }

  private async currentTags(entity: ImportEntity, id: string) {
    const rows = entity === 'company'
      ? await this.db.tx.execute<{ tag_id: string }>(sql`SELECT tag_id FROM app.company_tags WHERE company_id = ${id}`)
      : await this.db.tx.execute<{ tag_id: string }>(sql`SELECT tag_id FROM app.contact_tags WHERE contact_id = ${id}`);
    return rows.rows.map((r) => r.tag_id);
  }
}
