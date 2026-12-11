import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import {
  adjustPrice, pickTier,
  type companyTermsSchema, type createDiscountRuleSchema, type createPriceListSchema, type discountRuleListQuerySchema, type DiscountSource,
  type priceListItemsQuerySchema, type priceListItemsSchema, type priceSheetQuerySchema, type PriceSource, type resolvePricesSchema,
  type updateDiscountRuleSchema, type updatePriceListSchema,
} from '@crm/shared';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import {
  companies, discountRules, priceListItems, priceLists, productCategories, productVariants, products, tenants, units,
} from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { likePattern, memberNames, requireClient } from '../crm/access';

type PriceList = typeof priceLists.$inferSelect;
type Rule = typeof discountRules.$inferSelect;
const today = () => new Date().toISOString().slice(0, 10);
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

export interface ResolvedLine {
  variantId: string; qty: number;
  /** null: the variant has no price in this currency (enter it by hand). */
  unitPrice: number | null; basePrice: number; baseCurrency: string; priceSource: PriceSource;
  discountPct: number; discountSource: DiscountSource; ruleId: string | null; ruleName: string | null;
}

@Injectable()
export class PricingService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  // ---------------------------------------------------------------- price lists
  async listPriceLists() {
    const tx = this.db.tx;
    const rows = await tx.select({
      l: priceLists,
      itemCount: sql<number>`(SELECT count(DISTINCT i.variant_id)::int FROM app.price_list_items i WHERE i.tenant_id = price_lists.tenant_id AND i.price_list_id = price_lists.id)`,
      companyCount: sql<number>`(SELECT count(*)::int FROM app.companies c WHERE c.tenant_id = price_lists.tenant_id AND c.price_list_id = price_lists.id AND c.deleted_at IS NULL)`,
    }).from(priceLists).orderBy(asc(sql`lower(${priceLists.name})`));
    return rows.map((r) => ({ ...this.view(r.l), itemCount: r.itemCount, companyCount: r.companyCount }));
  }

  async getPriceList(id: string) {
    const l = await this.priceList(id);
    const tx = this.db.tx;
    const [{ n }] = (await tx.select({ n: sql<number>`count(DISTINCT ${priceListItems.variantId})::int` }).from(priceListItems).where(eq(priceListItems.priceListId, id))) as [{ n: number }];
    const cs = await tx.select({ id: companies.id, name: companies.name, discountPct: companies.discountPct }).from(companies)
      .where(and(eq(companies.priceListId, id), isNull(companies.deletedAt))).orderBy(asc(sql`lower(${companies.name})`)).limit(200);
    const names = await memberNames(this.db, [l.createdBy]);
    return { ...this.view(l), itemCount: n, companies: cs, createdByName: l.createdBy ? names.get(l.createdBy) ?? null : null };
  }

  async createPriceList(input: z.output<typeof createPriceListSchema>) {
    const me = currentMember();
    await this.assertNameFree(input.name);
    const [l] = await this.db.tx.insert(priceLists).values({
      tenantId: me.tenantId, name: input.name, currency: input.currency ?? (await this.baseCurrency()), baseKind: input.baseKind,
      adjustPct: input.adjustPct, isActive: input.isActive, comment: input.comment ?? null, createdBy: me.id,
    }).returning();
    await this.audit.record({ action: 'price_list.created', entityType: 'price_list', entityId: l!.id, changes: { name: l!.name, currency: l!.currency } });
    return this.getPriceList(l!.id);
  }

  async updatePriceList(id: string, input: z.output<typeof updatePriceListSchema>) {
    const before = await this.priceList(id);
    if (input.name && input.name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(input.name, id);
    const [after] = await this.db.tx.update(priceLists).set(input).where(eq(priceLists.id, id)).returning();
    const changes: Record<string, unknown> = {};
    for (const k of ['name', 'currency', 'baseKind', 'adjustPct', 'isActive'] as const) if (before[k] !== after![k]) changes[k] = { from: before[k], to: after![k] };
    if (Object.keys(changes).length) await this.audit.record({ action: 'price_list.updated', entityType: 'price_list', entityId: id, changes });
    return this.getPriceList(id);
  }

  /** Customers of a deleted list fall back to retail prices (the foreign key sets their list to NULL). */
  async removePriceList(id: string) {
    const l = await this.priceList(id);
    await this.db.tx.delete(priceLists).where(eq(priceLists.id, id));
    await this.audit.record({ action: 'price_list.deleted', entityType: 'price_list', entityId: id, changes: { name: l.name } });
  }

  /** Listed variants with their tiers, one row per variant. */
  async listItems(id: string, q: z.output<typeof priceListItemsQuerySchema>) {
    await this.priceList(id);
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [eq(priceListItems.priceListId, id)];
    if (q.q) {
      const like = likePattern(q.q);
      where.push(sql`(lower(${products.name} || ' ' || coalesce(${productVariants.name}, '') || ' ' || ${productVariants.sku} || ' ' || coalesce(${productVariants.barcode}, '')) LIKE ${like})`);
    }
    const cond = and(...where);
    const base = tx.select({ variantId: priceListItems.variantId }).from(priceListItems)
      .innerJoin(productVariants, eq(productVariants.id, priceListItems.variantId)).innerJoin(products, eq(products.id, productVariants.productId)).where(cond);
    const [{ total }] = (await tx.select({ total: sql<number>`count(DISTINCT variant_id)::int` }).from(base.as('x'))) as [{ total: number }];
    const page = await tx.selectDistinct({ variantId: priceListItems.variantId, pname: sql<string>`lower(${products.name})`, sku: productVariants.sku }).from(priceListItems)
      .innerJoin(productVariants, eq(productVariants.id, priceListItems.variantId)).innerJoin(products, eq(products.id, productVariants.productId))
      .where(cond).orderBy(sql`lower(${products.name})`, productVariants.sku).limit(q.limit).offset((q.page - 1) * q.limit);
    const ids = page.map((p) => p.variantId);
    if (!ids.length) return { items: [], total, page: q.page, limit: q.limit };
    const [vs, tiers] = await Promise.all([
      this.variantInfo(ids),
      tx.select().from(priceListItems).where(and(eq(priceListItems.priceListId, id), inArray(priceListItems.variantId, ids))).orderBy(asc(priceListItems.minQty)),
    ]);
    return {
      items: ids.map((vid) => {
        const v = vs.get(vid)!;
        return { ...v, tiers: tiers.filter((t) => t.variantId === vid).map((t) => ({ minQty: t.minQty, price: t.price })) };
      }),
      total, page: q.page, limit: q.limit,
    };
  }

  /** Adds or replaces prices. Unknown SKUs are reported, not fatal (an import file may hold other goods). */
  async upsertItems(id: string, input: z.output<typeof priceListItemsSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const l = await this.priceList(id, true);
    const skus = [...new Set(input.items.filter((r) => !r.variantId && r.sku).map((r) => r.sku!.toLowerCase()))];
    const bySku = new Map<string, string>();
    for (let i = 0; i < skus.length; i += 1000) {
      const part = skus.slice(i, i + 1000);
      const rows = await tx.select({ id: productVariants.id, sku: productVariants.sku }).from(productVariants)
        .where(and(inArray(sql`lower(${productVariants.sku})`, part), isNull(productVariants.deletedAt)));
      for (const r of rows) bySku.set(r.sku.toLowerCase(), r.id);
    }
    const givenIds = [...new Set(input.items.map((r) => r.variantId).filter((x): x is string => !!x))];
    const known = new Set<string>();
    for (let i = 0; i < givenIds.length; i += 1000) {
      const rows = await tx.select({ id: productVariants.id }).from(productVariants).where(and(inArray(productVariants.id, givenIds.slice(i, i + 1000)), isNull(productVariants.deletedAt)));
      for (const r of rows) known.add(r.id);
    }
    const unknown: { row: number; sku: string | null }[] = [];
    const rows = new Map<string, { variantId: string; minQty: number; price: number }>();
    input.items.forEach((r, k) => {
      const vid = r.variantId ? (known.has(r.variantId) ? r.variantId : null) : bySku.get(r.sku!.toLowerCase()) ?? null;
      if (!vid) { unknown.push({ row: k + 1, sku: r.sku ?? null }); return; }
      rows.set(`${vid}|${r4(r.minQty)}`, { variantId: vid, minQty: r4(r.minQty), price: r.price });   // the last row for a tier wins
    });
    let removed = 0;
    if (input.replace) {
      const keep = [...rows.values()];
      const del = await tx.delete(priceListItems).where(and(
        eq(priceListItems.priceListId, id),
        keep.length ? sql`(${priceListItems.variantId}, ${priceListItems.minQty}) NOT IN (${sql.join(keep.map((x) => sql`(${x.variantId}::uuid, ${x.minQty}::numeric)`), sql`, `)})` : undefined,
      )).returning({ v: priceListItems.variantId });
      removed = del.length;
    }
    const values = [...rows.values()].map((x) => ({ tenantId: me.tenantId, priceListId: id, variantId: x.variantId, minQty: x.minQty, price: x.price, updatedAt: new Date() }));
    for (let i = 0; i < values.length; i += 1000) {
      await tx.insert(priceListItems).values(values.slice(i, i + 1000)).onConflictDoUpdate({
        target: [priceListItems.tenantId, priceListItems.priceListId, priceListItems.variantId, priceListItems.minQty],
        set: { price: sql`excluded.price`, updatedAt: sql`excluded.updated_at` },
      });
    }
    await this.audit.record({ action: 'price_list.items_saved', entityType: 'price_list', entityId: id, changes: { name: l.name, saved: values.length, removed, unknown: unknown.length, replace: input.replace } });
    return { saved: values.length, removed, unknown };
  }

  async removeItem(id: string, variantId: string, minQty?: number) {
    const l = await this.priceList(id);
    const del = await this.db.tx.delete(priceListItems).where(and(
      eq(priceListItems.priceListId, id), eq(priceListItems.variantId, variantId), minQty !== undefined ? eq(priceListItems.minQty, minQty) : undefined,
    )).returning({ v: priceListItems.variantId });
    if (!del.length) throw Errors.notFound('price_not_found');
    await this.audit.record({ action: 'price_list.item_removed', entityType: 'price_list', entityId: id, changes: { name: l.name, variantId, minQty: minQty ?? null } });
  }

  // ---------------------------------------------------------------- discount rules
  async listRules(q: z.output<typeof discountRuleListQuerySchema>) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [];
    if (q.companyId === 'none') where.push(isNull(discountRules.companyId));
    else if (q.companyId) where.push(eq(discountRules.companyId, q.companyId));
    if (q.active !== 'all') where.push(eq(discountRules.isActive, q.active === 'true'));
    const rows = await tx.select().from(discountRules).where(and(...where)).orderBy(asc(sql`lower(${discountRules.name})`), asc(discountRules.createdAt));
    return this.decorateRules(rows);
  }

  async createRule(input: z.output<typeof createDiscountRuleSchema>) {
    const me = currentMember();
    await this.assertRuleTargets(input);
    const [r] = await this.db.tx.insert(discountRules).values({ ...input, tenantId: me.tenantId, createdBy: me.id }).returning();
    await this.audit.record({ action: 'discount_rule.created', entityType: 'discount_rule', entityId: r!.id, changes: { name: r!.name, discountPct: r!.discountPct, companyId: r!.companyId } });
    return (await this.decorateRules([r!]))[0];
  }

  async updateRule(id: string, input: z.output<typeof updateDiscountRuleSchema>) {
    const tx = this.db.tx;
    const [before] = await tx.select().from(discountRules).where(eq(discountRules.id, id));
    if (!before) throw Errors.notFound('discount_rule_not_found');
    const merged = { ...before, ...input };
    if (merged.categoryId && merged.productId) throw Errors.badRequest('discount_target_one');
    if (merged.validFrom && merged.validTo && merged.validTo < merged.validFrom) throw Errors.badRequest('date_range_invalid');
    await this.assertRuleTargets(input);
    const [after] = await tx.update(discountRules).set(input).where(eq(discountRules.id, id)).returning();
    const changes: Record<string, unknown> = {};
    for (const k of ['name', 'companyId', 'categoryId', 'productId', 'discountPct', 'minQty', 'validFrom', 'validTo', 'isActive'] as const) {
      if (before[k] !== after![k]) changes[k] = { from: before[k], to: after![k] };
    }
    if (Object.keys(changes).length) await this.audit.record({ action: 'discount_rule.updated', entityType: 'discount_rule', entityId: id, changes });
    return (await this.decorateRules([after!]))[0];
  }

  async removeRule(id: string) {
    const [r] = await this.db.tx.delete(discountRules).where(eq(discountRules.id, id)).returning();
    if (!r) throw Errors.notFound('discount_rule_not_found');
    await this.audit.record({ action: 'discount_rule.deleted', entityType: 'discount_rule', entityId: id, changes: { name: r.name } });
  }

  private async decorateRules(rows: Rule[]) {
    if (!rows.length) return [];
    const tx = this.db.tx;
    const ids = (k: 'companyId' | 'categoryId' | 'productId') => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
    const [cs, cats, ps] = await Promise.all([
      ids('companyId').length ? tx.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, ids('companyId'))) : [],
      ids('categoryId').length ? tx.select({ id: productCategories.id, name: productCategories.name }).from(productCategories).where(inArray(productCategories.id, ids('categoryId'))) : [],
      ids('productId').length ? tx.select({ id: products.id, name: products.name }).from(products).where(inArray(products.id, ids('productId'))) : [],
    ]);
    const now = today();
    return rows.map((r) => ({
      id: r.id, name: r.name, discountPct: r.discountPct, minQty: r.minQty, validFrom: r.validFrom, validTo: r.validTo, isActive: r.isActive,
      company: r.companyId ? { id: r.companyId, name: cs.find((x) => x.id === r.companyId)?.name ?? null } : null,
      category: r.categoryId ? { id: r.categoryId, name: cats.find((x) => x.id === r.categoryId)?.name ?? null } : null,
      product: r.productId ? { id: r.productId, name: ps.find((x) => x.id === r.productId)?.name ?? null } : null,
      inEffect: r.isActive && (!r.validFrom || r.validFrom <= now) && (!r.validTo || r.validTo >= now),
      createdAt: r.createdAt,
    }));
  }

  private async assertRuleTargets(r: { companyId?: string | null; categoryId?: string | null; productId?: string | null }) {
    const tx = this.db.tx;
    if (r.companyId) await requireClient(this.db, 'company', r.companyId).catch(() => { throw Errors.badRequest('company_not_found'); });
    if (r.categoryId) {
      const [c] = await tx.select({ id: productCategories.id }).from(productCategories).where(eq(productCategories.id, r.categoryId));
      if (!c) throw Errors.badRequest('category_not_found');
    }
    if (r.productId) {
      const [p] = await tx.select({ id: products.id }).from(products).where(and(eq(products.id, r.productId), isNull(products.deletedAt)));
      if (!p) throw Errors.badRequest('product_not_found');
    }
  }

  // ---------------------------------------------------------------- commercial terms of a customer
  async companyTerms(companyId: string) {
    await requireClient(this.db, 'company', companyId);
    const tx = this.db.tx;
    const [c] = await tx.select({ priceListId: companies.priceListId, discountPct: companies.discountPct, paymentTermsDays: companies.paymentTermsDays, currency: companies.currency })
      .from(companies).where(eq(companies.id, companyId));
    const [l] = c!.priceListId ? await tx.select().from(priceLists).where(eq(priceLists.id, c!.priceListId)) : [];
    const rules = await tx.select().from(discountRules).where(eq(discountRules.companyId, companyId)).orderBy(asc(sql`lower(${discountRules.name})`));
    return {
      priceList: l ? { id: l.id, name: l.name, currency: l.currency, isActive: l.isActive, baseKind: l.baseKind, adjustPct: l.adjustPct } : null,
      discountPct: c!.discountPct, paymentTermsDays: c!.paymentTermsDays, currency: c!.currency, rules: await this.decorateRules(rules),
    };
  }

  async setCompanyTerms(companyId: string, input: z.output<typeof companyTermsSchema>) {
    await requireClient(this.db, 'company', companyId);
    const tx = this.db.tx;
    if (input.priceListId) await this.priceList(input.priceListId).catch(() => { throw Errors.badRequest('price_list_not_found'); });
    const [before] = await tx.select({ priceListId: companies.priceListId, discountPct: companies.discountPct, name: companies.name }).from(companies).where(eq(companies.id, companyId));
    await tx.update(companies).set(input).where(eq(companies.id, companyId));
    const changes: Record<string, unknown> = {};
    if (input.priceListId !== undefined && input.priceListId !== before!.priceListId) changes.priceListId = { from: before!.priceListId, to: input.priceListId };
    if (input.discountPct !== undefined && input.discountPct !== before!.discountPct) changes.discountPct = { from: before!.discountPct, to: input.discountPct };
    if (Object.keys(changes).length) await this.audit.record({ action: 'company.terms_updated', entityType: 'company', entityId: companyId, changes });
    return this.companyTerms(companyId);
  }

  // ---------------------------------------------------------------- price resolution
  /**
   * The currency a customer is billed in by default: their price list's, else the company's currency of
   * settlement, else the organization's base currency.
   */
  async defaultCurrency(companyId: string | null | undefined) {
    if (companyId) {
      const [c] = await this.db.tx.select({ currency: companies.currency, listCurrency: priceLists.currency, listActive: priceLists.isActive })
        .from(companies).leftJoin(priceLists, eq(priceLists.id, companies.priceListId)).where(eq(companies.id, companyId));
      if (c?.listCurrency && c.listActive) return c.listCurrency;
      if (c?.currency) return c.currency;
    }
    return this.baseCurrency();
  }

  /** Prices and discounts for the lines of a customer (see the migration 0009 header for the rules). */
  async resolve(input: z.output<typeof resolvePricesSchema>) {
    const tx = this.db.tx;
    const currency = input.currency ?? (await this.defaultCurrency(input.companyId));
    const date = input.date ?? today();
    const variantIds = [...new Set(input.items.map((i) => i.variantId))];
    const vs = await tx.select({
      id: productVariants.id, price: productVariants.price, costPrice: productVariants.costPrice, currency: productVariants.currency,
      productId: products.id, categoryId: products.categoryId, deleted: sql<boolean>`(${productVariants.deletedAt} IS NOT NULL OR ${products.deletedAt} IS NOT NULL)`,
    }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(inArray(productVariants.id, variantIds));
    const company = input.companyId
      ? (await tx.select({ priceListId: companies.priceListId, discountPct: companies.discountPct }).from(companies).where(eq(companies.id, input.companyId)))[0]
      : undefined;
    const [list] = company?.priceListId ? await tx.select().from(priceLists).where(eq(priceLists.id, company.priceListId)) : [];
    const usable: PriceList | null = list && list.isActive && list.currency === currency ? list : null;
    const tiers = usable ? await tx.select().from(priceListItems).where(and(eq(priceListItems.priceListId, usable.id), inArray(priceListItems.variantId, variantIds))) : [];
    const rules = await tx.select().from(discountRules).where(and(
      eq(discountRules.isActive, true),
      input.companyId ? or(isNull(discountRules.companyId), eq(discountRules.companyId, input.companyId)) : isNull(discountRules.companyId),
      or(isNull(discountRules.validFrom), lte(discountRules.validFrom, date)),
      or(isNull(discountRules.validTo), gte(discountRules.validTo, date)),
    ));
    const ancestors = rules.some((r) => r.categoryId) ? await this.categoryAncestors() : new Map<string, string[]>();
    const lines: ResolvedLine[] = input.items.map((it) => {
      const v = vs.find((x) => x.id === it.variantId);
      if (!v || v.deleted) throw new AppError(400, 'variant_not_found', { variantId: it.variantId });
      // price
      let unitPrice: number | null = null;
      let priceSource: PriceSource = 'base';
      const tier = usable ? pickTier(tiers.filter((t) => t.variantId === v.id), it.qty) : null;
      if (tier) { unitPrice = tier.price; priceSource = 'list'; }
      else if (usable) {
        const base = usable.baseKind === 'cost' ? v.costPrice : v.price;
        if (base !== null && v.currency === currency) { unitPrice = adjustPrice(base, usable.adjustPct); priceSource = 'list_rule'; }
      }
      if (unitPrice === null && v.currency === currency) unitPrice = v.price;
      // discount: the best one, they do not add up
      let discountPct = company?.discountPct ?? 0;
      let discountSource: DiscountSource = discountPct > 0 ? 'personal' : 'none';
      let rule: Rule | null = null;
      for (const r of rules) {
        if (r.minQty !== null && r.minQty > it.qty + 1e-9) continue;
        if (r.productId && r.productId !== v.productId) continue;
        if (r.categoryId && !(v.categoryId && (v.categoryId === r.categoryId || ancestors.get(v.categoryId)?.includes(r.categoryId)))) continue;
        if (r.discountPct > discountPct) { discountPct = r.discountPct; discountSource = 'rule'; rule = r; }
      }
      return {
        variantId: v.id, qty: it.qty, unitPrice, basePrice: v.price, baseCurrency: v.currency, priceSource,
        discountPct, discountSource, ruleId: rule?.id ?? null, ruleName: rule?.name ?? null,
      };
    });
    return { currency, date, priceList: usable ? { id: usable.id, name: usable.name } : null, items: lines };
  }

  /** Every active variant with the customer's (or the list's) price: a sheet to send to a customer. */
  async sheet(q: z.output<typeof priceSheetQuerySchema>) {
    const tx = this.db.tx;
    if (q.companyId) await requireClient(this.db, 'company', q.companyId);
    let currency: string;
    let listId: string | null = null;
    if (q.priceListId) {
      const l = await this.priceList(q.priceListId);
      currency = l.currency; listId = l.id;
    } else {
      currency = await this.defaultCurrency(q.companyId);
    }
    const where: (SQL | undefined)[] = [isNull(products.deletedAt), isNull(productVariants.deletedAt), eq(products.isActive, true), eq(productVariants.isActive, true)];
    if (q.categoryId) {
      const tree = await this.categoryAncestors();
      const inTree = [...tree].filter(([id, up]) => id === q.categoryId || up.includes(q.categoryId!)).map(([id]) => id);
      where.push(inArray(products.categoryId, inTree.length ? inTree : [q.categoryId]));
    }
    if (q.q) where.push(sql`(lower(${products.name} || ' ' || coalesce(${productVariants.name}, '') || ' ' || ${productVariants.sku}) LIKE ${likePattern(q.q)})`);
    const rows = await tx.select({ id: productVariants.id }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(...where)).orderBy(sql`lower(${products.name})`, productVariants.sortOrder, productVariants.sku).limit(10_000);
    const ids = rows.map((r) => r.id);
    const info = await this.variantInfo(ids);
    const tierList = listId ?? (await this.companyListId(q.companyId, currency));
    const out = [];
    // resolve in chunks (the resolver takes up to 300 lines)
    for (let i = 0; i < ids.length; i += 300) {
      const part = ids.slice(i, i + 300);
      const res = listId
        ? await this.resolveForList(listId, currency, part)
        : (await this.resolve({ companyId: q.companyId ?? null, currency: currency as never, items: part.map((variantId) => ({ variantId, qty: 1 })) })).items;
      const tiers = await this.tiersFor(tierList, part);
      for (const r of res) {
        const final = r.unitPrice === null ? null : Math.round(r.unitPrice * (1 - r.discountPct / 100) * 100) / 100;
        out.push({
          ...info.get(r.variantId)!, price: r.unitPrice, discountPct: r.discountPct, finalPrice: final,
          tiers: tiers.filter((t) => t.variantId === r.variantId && t.minQty > 1).map((t) => ({ minQty: t.minQty, price: t.price })),
        });
      }
    }
    return { currency, priceListId: tierList, rows: out };
  }

  // ---------------------------------------------------------------- helpers
  private async resolveForList(listId: string, currency: string, ids: string[]): Promise<ResolvedLine[]> {
    const tx = this.db.tx;
    const [l] = await tx.select().from(priceLists).where(eq(priceLists.id, listId));
    const tiers = await this.tiersFor(listId, ids);
    const vs = await tx.select({ id: productVariants.id, price: productVariants.price, costPrice: productVariants.costPrice, currency: productVariants.currency })
      .from(productVariants).where(inArray(productVariants.id, ids));
    return ids.map((id) => {
      const v = vs.find((x) => x.id === id)!;
      const tier = pickTier(tiers.filter((t) => t.variantId === id), 1);
      const base = l!.baseKind === 'cost' ? v.costPrice : v.price;
      const unitPrice = tier ? tier.price : base !== null && v.currency === currency ? adjustPrice(base, l!.adjustPct) : null;
      return { variantId: id, qty: 1, unitPrice, basePrice: v.price, baseCurrency: v.currency, priceSource: tier ? 'list' : 'list_rule', discountPct: 0, discountSource: 'none', ruleId: null, ruleName: null };
    });
  }

  private async companyListId(companyId: string | undefined, currency: string) {
    if (!companyId) return null;
    const [c] = await this.db.tx.select({ id: priceLists.id, currency: priceLists.currency, active: priceLists.isActive })
      .from(companies).innerJoin(priceLists, eq(priceLists.id, companies.priceListId)).where(eq(companies.id, companyId));
    return c && c.active && c.currency === currency ? c.id : null;
  }

  private async tiersFor(listId: string | null, ids: string[]) {
    if (!listId || !ids.length) return [];
    return this.db.tx.select().from(priceListItems).where(and(eq(priceListItems.priceListId, listId), inArray(priceListItems.variantId, ids))).orderBy(asc(priceListItems.minQty));
  }

  /** Display data of variants: product name, SKU, unit, retail price. */
  private async variantInfo(ids: string[]) {
    const out = new Map<string, { variantId: string; productId: string; name: string; sku: string; barcode: string | null; unit: string; vatRate: number | null; basePrice: number; currency: string; costPrice?: number | null }>();
    if (!ids.length) return out;
    const canCost = currentMember().permissions.has('catalog.cost.read');
    for (let i = 0; i < ids.length; i += 1000) {
      const rows = await this.db.tx.select({
        id: productVariants.id, productId: products.id, pname: products.name, vname: productVariants.name, sku: productVariants.sku, barcode: productVariants.barcode,
        unit: units.code, vatRate: products.vatRate, price: productVariants.price, cost: productVariants.costPrice, currency: productVariants.currency,
      }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).innerJoin(units, eq(units.id, products.unitId))
        .where(inArray(productVariants.id, ids.slice(i, i + 1000)));
      for (const r of rows) {
        out.set(r.id, {
          variantId: r.id, productId: r.productId, name: r.vname ? `${r.pname} · ${r.vname}` : r.pname, sku: r.sku, barcode: r.barcode, unit: r.unit,
          vatRate: r.vatRate, basePrice: r.price, currency: r.currency, ...(canCost && { costPrice: r.cost }),
        });
      }
    }
    return out;
  }

  /** category id → ids of its parent, grandparent, … */
  private async categoryAncestors() {
    const cats = await this.db.tx.select({ id: productCategories.id, parentId: productCategories.parentId }).from(productCategories);
    const parent = new Map(cats.map((c) => [c.id, c.parentId]));
    const out = new Map<string, string[]>();
    for (const c of cats) {
      const up: string[] = [];
      let p = parent.get(c.id) ?? null;
      while (p && !up.includes(p) && up.length < 50) { up.push(p); p = parent.get(p) ?? null; }
      out.set(c.id, up);
    }
    return out;
  }

  private view(l: PriceList) {
    return { id: l.id, name: l.name, currency: l.currency, baseKind: l.baseKind, adjustPct: l.adjustPct, isActive: l.isActive, comment: l.comment, createdAt: l.createdAt, updatedAt: l.updatedAt };
  }

  private async priceList(id: string, lock = false) {
    const q = this.db.tx.select().from(priceLists).where(eq(priceLists.id, id));
    const [l] = lock ? await q.for('update') : await q;
    if (!l) throw Errors.notFound('price_list_not_found');
    return l;
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const [dup] = await this.db.tx.select({ id: priceLists.id }).from(priceLists)
      .where(and(eq(sql`lower(${priceLists.name})`, name.toLowerCase()), exceptId ? ne(priceLists.id, exceptId) : undefined));
    if (dup) throw Errors.conflict('price_list_name_taken');
  }

  private async baseCurrency() {
    const [t] = await this.db.tx.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, currentMember().tenantId));
    return t!.c;
  }
}

