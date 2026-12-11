import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, exists, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { clientListQuerySchema, createCompanySchema, linkContactSchema, updateCompanySchema, updateLinkSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { branches, companies, companyContacts, companyTags, contacts, priceLists, tags } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { scopeCondition } from '../../common/scope';
import { AuditService } from '../audit/audit.service';
import { assertActiveMember, can, isVisible, likePattern, memberNames, requireClient } from './access';
import { CustomFieldsService } from './custom-fields.service';
import { TagsService } from './tags.service';

type ListQuery = z.output<typeof clientListQuerySchema>;
type Company = typeof companies.$inferSelect;

const AUDITED: (keyof Company)[] = [
  'name', 'legalName', 'taxId', 'vatNumber', 'isCustomer', 'isSupplier', 'industry', 'website', 'email', 'phone', 'address',
  'currency', 'paymentTermsDays', 'priceListId', 'defaultDiscountPct', 'creditLimit', 'isBlocked', 'blockReason', 'blockOnOverdue', 'ownerId', 'branchId',
];
const CREDIT = ['creditLimit', 'isBlocked', 'blockReason', 'blockOnOverdue'] as const;
/** Credit control is finance's call: these fields change only with finance.credit.manage. */
function assertCreditChange(input: Partial<Record<(typeof CREDIT)[number], unknown>>, before?: Partial<Company>) {
  const changed = CREDIT.some((k) => input[k] !== undefined && JSON.stringify(input[k] ?? null) !== JSON.stringify(before ? before[k] ?? null : k === 'isBlocked' || k === 'blockOnOverdue' ? false : null));
  if (changed && !currentMember().permissions.has('finance.credit.manage')) throw Errors.forbidden('permission_denied');
}

const searchText = sql`lower(${companies.name} || ' ' || coalesce(${companies.legalName}, '') || ' ' || coalesce(${companies.email}::text, '') || ' ' || coalesce(${companies.phone}, '') || ' ' || coalesce(${companies.taxId}, ''))`;

export function diff<T extends Record<string, unknown>>(before: T, after: T, keys: (keyof T)[]) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of keys) {
    const a = before[k] ?? null, b = after[k] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k as string] = { from: a, to: b };
  }
  return out;
}

@Injectable()
export class CompaniesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly fields: CustomFieldsService,
    private readonly tagsService: TagsService,
  ) {}

  async list(q: ListQuery) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [isNull(companies.deletedAt), scopeCondition('crm.client.read', companies.ownerId)];
    if (q.q) {
      const digits = q.q.replace(/\D/g, '').replace(/^0+/, ''); // local numbers start with 0, stored ones may have +380
      where.push(sql`(${searchText} LIKE ${likePattern(q.q)}${digits.length >= 3 ? sql` OR regexp_replace(coalesce(${companies.phone}, ''), '[^0-9]', '', 'g') LIKE ${`%${digits}%`}` : sql``})`);
    }
    if (q.tagId) where.push(exists(tx.select({ x: sql`1` }).from(companyTags).where(and(eq(companyTags.companyId, companies.id), eq(companyTags.tagId, q.tagId)))));
    if (q.ownerId) where.push(q.ownerId === 'none' ? isNull(companies.ownerId) : eq(companies.ownerId, q.ownerId));
    if (q.kind === 'customer') where.push(eq(companies.isCustomer, true));
    if (q.kind === 'supplier') where.push(eq(companies.isSupplier, true));
    const cond = and(...where);
    const order = {
      name: asc(sql`lower(${companies.name})`), '-name': desc(sql`lower(${companies.name})`),
      created: asc(companies.createdAt), '-created': desc(companies.createdAt),
      updated: asc(companies.updatedAt), '-updated': desc(companies.updatedAt),
    }[q.sort];
    const [{ total }] = (await tx.select({ total: count() }).from(companies).where(cond)) as [{ total: number }];
    const rows = await tx.select({
      id: companies.id, name: companies.name, legalName: companies.legalName, taxId: companies.taxId,
      isCustomer: companies.isCustomer, isSupplier: companies.isSupplier, email: companies.email, phone: companies.phone,
      ownerId: companies.ownerId, createdAt: companies.createdAt, updatedAt: companies.updatedAt,
      contactCount: sql<number>`(SELECT count(*)::int FROM app.company_contacts cc JOIN app.contacts c ON c.tenant_id = cc.tenant_id AND c.id = cc.contact_id AND c.deleted_at IS NULL WHERE cc.tenant_id = companies.tenant_id AND cc.company_id = companies.id)`,
    }).from(companies).where(cond).orderBy(order, asc(companies.id)).limit(q.limit).offset((q.page - 1) * q.limit);
    const ids = rows.map((r) => r.id);
    const [tagMap, owners] = await Promise.all([this.tagsOf(ids), memberNames(this.db, rows.map((r) => r.ownerId))]);
    return {
      items: rows.map((r) => ({ ...r, ownerName: r.ownerId ? owners.get(r.ownerId) ?? null : null, tags: tagMap.get(r.id) ?? [] })),
      total, page: q.page, limit: q.limit,
    };
  }

  async get(id: string) {
    await requireClient(this.db, 'company', id);
    const tx = this.db.tx;
    const [c] = await tx.select().from(companies).where(eq(companies.id, id));
    const links = await tx.select({
      contactId: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, middleName: contacts.middleName,
      email: contacts.email, phone: contacts.phone, position: contacts.position, role: companyContacts.role, isPrimary: companyContacts.isPrimary,
    }).from(companyContacts)
      .innerJoin(contacts, and(eq(contacts.tenantId, companyContacts.tenantId), eq(contacts.id, companyContacts.contactId)))
      .where(and(eq(companyContacts.companyId, id), isNull(contacts.deletedAt)))
      .orderBy(desc(companyContacts.isPrimary), contacts.lastName, contacts.firstName);
    const [branch] = c!.branchId ? await tx.select({ id: branches.id, name: branches.name }).from(branches).where(eq(branches.id, c!.branchId)) : [];
    const names = await memberNames(this.db, [c!.ownerId, c!.createdBy]);
    const [priceList] = c!.priceListId ? await tx.select({ id: priceLists.id, name: priceLists.name }).from(priceLists).where(eq(priceLists.id, c!.priceListId)) : [];
    return {
      ...c!,
      priceList: priceList ?? null,
      ownerName: c!.ownerId ? names.get(c!.ownerId) ?? null : null,
      createdByName: c!.createdBy ? names.get(c!.createdBy) ?? null : null,
      branch: branch ?? null,
      tags: (await this.tagsOf([id])).get(id) ?? [],
      contacts: links,
      canEdit: await can(this.db, 'company', id, 'update'),
      canDelete: await can(this.db, 'company', id, 'delete'),
    };
  }

  async create(input: z.output<typeof createCompanySchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const { tagIds, customFields, ...data } = input;
    const ownerId = data.ownerId === undefined ? me.id : data.ownerId;
    if (ownerId && ownerId !== me.id) await assertActiveMember(this.db, ownerId);
    await this.assertBranch(data.branchId);
    await this.assertPriceList(data.priceListId);
    assertCreditChange(data);
    await this.assertTaxIdFree(data.taxId ?? null);
    const values = await this.fields.apply('company', customFields, null);
    const tagList = await this.tagsService.assertExist(tagIds ?? []);
    const [row] = await tx.insert(companies).values({ ...data, ownerId, customFields: values, createdBy: me.id, tenantId: me.tenantId }).returning();
    if (tagList.length) await tx.insert(companyTags).values(tagList.map((tagId) => ({ tenantId: me.tenantId, companyId: row!.id, tagId })));
    await this.audit.record({ action: 'company.created', entityType: 'company', entityId: row!.id, changes: { name: row!.name, taxId: row!.taxId } });
    return this.get(row!.id);
  }

  async update(id: string, input: z.output<typeof updateCompanySchema>) {
    const tx = this.db.tx;
    await requireClient(this.db, 'company', id, 'update');
    const [before] = await tx.select().from(companies).where(eq(companies.id, id));
    const { tagIds, customFields, ...data } = input;
    if (data.ownerId) await assertActiveMember(this.db, data.ownerId);
    if (data.branchId !== undefined) await this.assertBranch(data.branchId);
    if (data.priceListId !== undefined) await this.assertPriceList(data.priceListId);
    assertCreditChange(data, before);
    if (data.taxId !== undefined) await this.assertTaxIdFree(data.taxId, id);
    const patch: Partial<typeof companies.$inferInsert> = { ...data };
    if (customFields !== undefined) patch.customFields = await this.fields.apply('company', customFields, before!.customFields);
    const [after] = Object.keys(patch).length ? await tx.update(companies).set(patch).where(eq(companies.id, id)).returning() : [before];
    const changes: Record<string, unknown> = diff(before!, after!, AUDITED);
    if (customFields !== undefined) Object.assign(changes, diff({ customFields: before!.customFields }, { customFields: after!.customFields }, ['customFields']));
    if (tagIds !== undefined) {
      const next = await this.tagsService.assertExist(tagIds);
      const prev = ((await this.tagsOf([id])).get(id) ?? []).map((t) => t.name);
      await tx.delete(companyTags).where(eq(companyTags.companyId, id));
      if (next.length) await tx.insert(companyTags).values(next.map((tagId) => ({ tenantId: after!.tenantId, companyId: id, tagId })));
      const now = ((await this.tagsOf([id])).get(id) ?? []).map((t) => t.name);
      if (prev.join() !== now.join()) changes.tags = { from: prev, to: now };
    }
    if (Object.keys(changes).length) await this.audit.record({ action: 'company.updated', entityType: 'company', entityId: id, changes });
    // after handing the record to a colleague the member may no longer see it
    if (!(await isVisible(this.db, 'company', id))) return { id, ownerId: after!.ownerId, accessLost: true as const };
    return this.get(id);
  }

  async remove(id: string) {
    await requireClient(this.db, 'company', id, 'delete');
    const [c] = await this.db.tx.update(companies).set({ deletedAt: new Date() }).where(eq(companies.id, id)).returning({ name: companies.name });
    await this.audit.record({ action: 'company.deleted', entityType: 'company', entityId: id, changes: { name: c!.name } });
  }

  // ------------------------------------------------------------ contact persons of a company
  async link(companyId: string, input: z.output<typeof linkContactSchema>) {
    await requireClient(this.db, 'company', companyId, 'update');
    await requireClient(this.db, 'contact', input.contactId);
    const tx = this.db.tx;
    const [exists_] = await tx.select({ x: companyContacts.contactId }).from(companyContacts)
      .where(and(eq(companyContacts.companyId, companyId), eq(companyContacts.contactId, input.contactId)));
    if (exists_) throw Errors.conflict('contact_already_linked');
    if (input.isPrimary) await this.clearPrimary(companyId);
    await tx.insert(companyContacts).values({ tenantId: currentMember().tenantId, companyId, contactId: input.contactId, role: input.role ?? null, isPrimary: input.isPrimary });
    await this.audit.record({ action: 'company.contact_linked', entityType: 'company', entityId: companyId, changes: { contactId: input.contactId } });
    return this.get(companyId);
  }

  async updateLink(companyId: string, contactId: string, input: z.output<typeof updateLinkSchema>) {
    await requireClient(this.db, 'company', companyId, 'update');
    const tx = this.db.tx;
    if (input.isPrimary) await this.clearPrimary(companyId);
    const rows = await tx.update(companyContacts).set(input)
      .where(and(eq(companyContacts.companyId, companyId), eq(companyContacts.contactId, contactId))).returning();
    if (!rows.length) throw Errors.notFound('link_not_found');
    return this.get(companyId);
  }

  async unlink(companyId: string, contactId: string) {
    await requireClient(this.db, 'company', companyId, 'update');
    const rows = await this.db.tx.delete(companyContacts)
      .where(and(eq(companyContacts.companyId, companyId), eq(companyContacts.contactId, contactId))).returning();
    if (!rows.length) throw Errors.notFound('link_not_found');
    await this.audit.record({ action: 'company.contact_unlinked', entityType: 'company', entityId: companyId, changes: { contactId } });
  }

  private clearPrimary(companyId: string) {
    return this.db.tx.update(companyContacts).set({ isPrimary: false }).where(and(eq(companyContacts.companyId, companyId), eq(companyContacts.isPrimary, true)));
  }

  async tagsOf(ids: string[]) {
    const out = new Map<string, { id: string; name: string; color: string }[]>();
    if (!ids.length) return out;
    const rows = await this.db.tx.select({ companyId: companyTags.companyId, id: tags.id, name: tags.name, color: tags.color })
      .from(companyTags).innerJoin(tags, and(eq(tags.tenantId, companyTags.tenantId), eq(tags.id, companyTags.tagId)))
      .where(inArray(companyTags.companyId, ids)).orderBy(sql`lower(${tags.name})`);
    for (const r of rows) out.set(r.companyId, [...(out.get(r.companyId) ?? []), { id: r.id, name: r.name, color: r.color }]);
    return out;
  }

  private async assertPriceList(id: string | null | undefined) {
    if (!id) return;
    const [p] = await this.db.tx.select({ id: priceLists.id }).from(priceLists).where(eq(priceLists.id, id));
    if (!p) throw Errors.badRequest('price_list_not_found');
  }

  private async assertBranch(branchId: string | null | undefined) {
    if (!branchId) return;
    const [b] = await this.db.tx.select({ id: branches.id }).from(branches).where(and(eq(branches.id, branchId), isNull(branches.deletedAt)));
    if (!b) throw Errors.badRequest('branch_not_found');
  }

  private async assertTaxIdFree(taxId: string | null, exceptId?: string) {
    if (!taxId) return;
    const [dup] = await this.db.tx.select({ id: companies.id }).from(companies)
      .where(and(eq(companies.taxId, taxId), isNull(companies.deletedAt), exceptId ? ne(companies.id, exceptId) : undefined));
    if (dup) throw Errors.conflict('company_tax_id_taken');
  }

}
