import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, exists, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { clientListQuerySchema, createContactSchema, updateContactSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { companies, companyContacts, contacts, contactTags, tags } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { scopeCondition } from '../../common/scope';
import { AuditService } from '../audit/audit.service';
import { assertActiveMember, can, isVisible, likePattern, memberNames, requireClient } from './access';
import { diff } from './companies.service';
import { CustomFieldsService } from './custom-fields.service';
import { TagsService } from './tags.service';

type ListQuery = z.output<typeof clientListQuerySchema>;
type Contact = typeof contacts.$inferSelect;

const AUDITED: (keyof Contact)[] = [
  'firstName', 'lastName', 'middleName', 'email', 'phone', 'position', 'birthday', 'consentMarketing', 'ownerId',
];
const fullName = sql`trim(coalesce(${contacts.lastName}, '') || ' ' || coalesce(${contacts.firstName}, ''))`;
const searchText = sql`lower(coalesce(${contacts.lastName}, '') || ' ' || coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.middleName}, '') || ' ' || coalesce(${contacts.email}::text, '') || ' ' || coalesce(${contacts.phone}, ''))`;

@Injectable()
export class ContactsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly fields: CustomFieldsService,
    private readonly tagsService: TagsService,
  ) {}

  async list(q: ListQuery) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [isNull(contacts.deletedAt), scopeCondition('crm.client.read', contacts.ownerId)];
    if (q.q) {
      const words = q.q.split(/\s+/).filter(Boolean).slice(0, 5);
      const digits = q.q.replace(/\D/g, '').replace(/^0+/, ''); // local numbers start with 0, stored ones may have +380
      const byText = and(...words.map((w) => sql`${searchText} LIKE ${likePattern(w)}`));
      where.push(digits.length >= 3
        ? sql`(${byText} OR regexp_replace(coalesce(${contacts.phone}, ''), '[^0-9]', '', 'g') LIKE ${`%${digits}%`})`
        : byText);
    }
    if (q.tagId) where.push(exists(tx.select({ x: sql`1` }).from(contactTags).where(and(eq(contactTags.contactId, contacts.id), eq(contactTags.tagId, q.tagId)))));
    if (q.companyId) where.push(exists(tx.select({ x: sql`1` }).from(companyContacts).where(and(eq(companyContacts.contactId, contacts.id), eq(companyContacts.companyId, q.companyId)))));
    if (q.ownerId) where.push(q.ownerId === 'none' ? isNull(contacts.ownerId) : eq(contacts.ownerId, q.ownerId));
    const cond = and(...where);
    const order = {
      name: asc(sql`lower(${fullName})`), '-name': desc(sql`lower(${fullName})`),
      created: asc(contacts.createdAt), '-created': desc(contacts.createdAt),
      updated: asc(contacts.updatedAt), '-updated': desc(contacts.updatedAt),
    }[q.sort];
    const [{ total }] = (await tx.select({ total: count() }).from(contacts).where(cond)) as [{ total: number }];
    const rows = await tx.select({
      id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, middleName: contacts.middleName,
      email: contacts.email, phone: contacts.phone, position: contacts.position, ownerId: contacts.ownerId,
      createdAt: contacts.createdAt, updatedAt: contacts.updatedAt,
    }).from(contacts).where(cond).orderBy(order, asc(contacts.id)).limit(q.limit).offset((q.page - 1) * q.limit);
    const ids = rows.map((r) => r.id);
    const [tagMap, companyMap, owners] = await Promise.all([this.tagsOf(ids), this.companiesOf(ids), memberNames(this.db, rows.map((r) => r.ownerId))]);
    return {
      items: rows.map((r) => ({
        ...r, ownerName: r.ownerId ? owners.get(r.ownerId) ?? null : null, tags: tagMap.get(r.id) ?? [], companies: companyMap.get(r.id) ?? [],
      })),
      total, page: q.page, limit: q.limit,
    };
  }

  async get(id: string) {
    await requireClient(this.db, 'contact', id);
    const [c] = await this.db.tx.select().from(contacts).where(eq(contacts.id, id));
    const names = await memberNames(this.db, [c!.ownerId, c!.createdBy]);
    return {
      ...c!,
      ownerName: c!.ownerId ? names.get(c!.ownerId) ?? null : null,
      createdByName: c!.createdBy ? names.get(c!.createdBy) ?? null : null,
      tags: (await this.tagsOf([id])).get(id) ?? [],
      companies: (await this.companiesOf([id])).get(id) ?? [],
      canEdit: await can(this.db, 'contact', id, 'update'),
      canDelete: await can(this.db, 'contact', id, 'delete'),
    };
  }

  async create(input: z.output<typeof createContactSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const { tagIds, customFields, companyId, companyRole, ...data } = input;
    const ownerId = data.ownerId === undefined ? me.id : data.ownerId;
    if (ownerId && ownerId !== me.id) await assertActiveMember(this.db, ownerId);
    if (companyId) await requireClient(this.db, 'company', companyId, 'update');
    const values = await this.fields.apply('contact', customFields, null);
    const tagList = await this.tagsService.assertExist(tagIds ?? []);
    const [row] = await tx.insert(contacts).values({
      ...data, ownerId, customFields: values, createdBy: me.id, tenantId: me.tenantId, consentAt: data.consentMarketing ? new Date() : null,
    }).returning();
    if (tagList.length) await tx.insert(contactTags).values(tagList.map((tagId) => ({ tenantId: me.tenantId, contactId: row!.id, tagId })));
    if (companyId) {
      const [{ n }] = (await tx.select({ n: count() }).from(companyContacts).where(eq(companyContacts.companyId, companyId))) as [{ n: number }];
      // the first person of a company becomes its primary contact
      await tx.insert(companyContacts).values({ tenantId: me.tenantId, companyId, contactId: row!.id, role: companyRole ?? null, isPrimary: n === 0 });
    }
    await this.audit.record({ action: 'contact.created', entityType: 'contact', entityId: row!.id, changes: { name: [row!.lastName, row!.firstName].filter(Boolean).join(' ') || row!.email || row!.phone } });
    return this.get(row!.id);
  }

  async update(id: string, input: z.output<typeof updateContactSchema>) {
    const tx = this.db.tx;
    const current = await requireClient(this.db, 'contact', id, 'update');
    const [before] = await tx.select().from(contacts).where(eq(contacts.id, id));
    const { tagIds, customFields, ...data } = input;
    if (data.ownerId) await assertActiveMember(this.db, data.ownerId);
    const merged = { ...before!, ...data };
    if (!(merged.firstName || merged.lastName || merged.email || merged.phone)) throw Errors.badRequest('contact_name_required');
    const patch: Partial<typeof contacts.$inferInsert> = { ...data };
    if (data.consentMarketing !== undefined && data.consentMarketing !== before!.consentMarketing) patch.consentAt = data.consentMarketing ? new Date() : null;
    if (customFields !== undefined) patch.customFields = await this.fields.apply('contact', customFields, current.customFields);
    const [after] = Object.keys(patch).length ? await tx.update(contacts).set(patch).where(eq(contacts.id, id)).returning() : [before];
    const changes: Record<string, unknown> = diff(before!, after!, AUDITED);
    if (customFields !== undefined) Object.assign(changes, diff({ customFields: before!.customFields }, { customFields: after!.customFields }, ['customFields']));
    if (tagIds !== undefined) {
      const next = await this.tagsService.assertExist(tagIds);
      const prev = ((await this.tagsOf([id])).get(id) ?? []).map((t) => t.name);
      await tx.delete(contactTags).where(eq(contactTags.contactId, id));
      if (next.length) await tx.insert(contactTags).values(next.map((tagId) => ({ tenantId: after!.tenantId, contactId: id, tagId })));
      const now = ((await this.tagsOf([id])).get(id) ?? []).map((t) => t.name);
      if (prev.join() !== now.join()) changes.tags = { from: prev, to: now };
    }
    if (Object.keys(changes).length) await this.audit.record({ action: 'contact.updated', entityType: 'contact', entityId: id, changes });
    // after handing the record to a colleague the member may no longer see it
    if (!(await isVisible(this.db, 'contact', id))) return { id, ownerId: after!.ownerId, accessLost: true as const };
    return this.get(id);
  }

  async remove(id: string) {
    await requireClient(this.db, 'contact', id, 'delete');
    const [c] = await this.db.tx.update(contacts).set({ deletedAt: new Date() }).where(eq(contacts.id, id)).returning();
    await this.audit.record({ action: 'contact.deleted', entityType: 'contact', entityId: id, changes: { name: [c!.lastName, c!.firstName].filter(Boolean).join(' ') || c!.email || c!.phone } });
  }

  private async tagsOf(ids: string[]) {
    const out = new Map<string, { id: string; name: string; color: string }[]>();
    if (!ids.length) return out;
    const rows = await this.db.tx.select({ contactId: contactTags.contactId, id: tags.id, name: tags.name, color: tags.color })
      .from(contactTags).innerJoin(tags, and(eq(tags.tenantId, contactTags.tenantId), eq(tags.id, contactTags.tagId)))
      .where(inArray(contactTags.contactId, ids)).orderBy(sql`lower(${tags.name})`);
    for (const r of rows) out.set(r.contactId, [...(out.get(r.contactId) ?? []), { id: r.id, name: r.name, color: r.color }]);
    return out;
  }

  /** Companies a contact works for (live ones only). */
  private async companiesOf(ids: string[]) {
    const out = new Map<string, { id: string; name: string; role: string | null; isPrimary: boolean }[]>();
    if (!ids.length) return out;
    const rows = await this.db.tx.select({ contactId: companyContacts.contactId, id: companies.id, name: companies.name, role: companyContacts.role, isPrimary: companyContacts.isPrimary })
      .from(companyContacts).innerJoin(companies, and(eq(companies.tenantId, companyContacts.tenantId), eq(companies.id, companyContacts.companyId)))
      .where(and(inArray(companyContacts.contactId, ids), isNull(companies.deletedAt))).orderBy(companies.name);
    for (const r of rows) out.set(r.contactId, [...(out.get(r.contactId) ?? []), { id: r.id, name: r.name, role: r.role, isPrimary: r.isPrimary }]);
    return out;
  }
}
