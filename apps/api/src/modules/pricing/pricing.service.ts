import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { createPriceListSchema, priceListItemsSchema, updatePriceListSchema } from '@crm/shared';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import { companies, priceListItems, priceLists, products, productVariants, tenants } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { diff } from '../crm/companies.service';
import { contractInForce, termsOf, type Contract } from '../contracts/terms';

const r2 = (x: number) => Math.round(x * 100) / 100;
const TODAY = sql`(now() AT TIME ZONE (SELECT timezone FROM platform.tenants WHERE id = app.current_tenant_id()))::date`;
type PriceList = typeof priceLists.$inferSelect;

export interface LinePrice {
  variantId: string;
  qty: number;
  basePrice: number;
  unitPrice: number;
  discountPct: number;
  /** base = the variant's price; list = a price from the list (minQty = its tier); adjusted = base price ± the list's percent */
  source: 'base' | 'list' | 'adjusted';
  minQty: number | null;
  priceList: { id: string; name: string } | null;
}

/**
 * Customer prices. A company may have a price list (in one currency) and a personal discount:
 * line price = the list's largest tier with min_qty ≤ qty, or for unlisted variants the base price adjusted
 * by the list's percent; without an applicable list, the base price. The personal discount becomes the line discount.
 */
@Injectable()
export class PricingService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  // ---------------------------------------------------------------- price for a customer
  async quote(companyId: string | null | undefined, currency: string | undefined, items: { variantId: string; qty: number }[], strict = false, contract?: Contract | null): Promise<LinePrice[]> {
    const tx = this.db.tx;
    const cur = currency ?? (await this.baseCurrency());
    let list: PriceList | undefined;
    let discountPct = 0;
    if (companyId) {
      const terms = await termsOf(this.db, companyId, contract === undefined ? await contractInForce(this.db, companyId) : contract);
      if (!terms.exists && strict) throw Errors.badRequest('company_not_found');
      discountPct = terms.discountPct;
      if (terms.priceListId) {
        [list] = await tx.select().from(priceLists).where(and(
          eq(priceLists.id, terms.priceListId), eq(priceLists.isActive, true), eq(priceLists.currency, cur),
          sql`(${priceLists.validFrom} IS NULL OR ${priceLists.validFrom} <= ${TODAY})`, sql`(${priceLists.validTo} IS NULL OR ${priceLists.validTo} >= ${TODAY})`,
        ));
      }
    }
    const ids = [...new Set(items.map((i) => i.variantId))];
    const vs = await tx.select({ id: productVariants.id, price: productVariants.price }).from(productVariants).where(inArray(productVariants.id, ids));
    const tiers = list
      ? await tx.select().from(priceListItems).where(and(eq(priceListItems.priceListId, list.id), inArray(priceListItems.variantId, ids))).orderBy(desc(priceListItems.minQty))
      : [];
    return items.map((it) => {
      const basePrice = vs.find((v) => v.id === it.variantId)?.price ?? 0;
      const ref = list ? { id: list.id, name: list.name } : null;
      const own = tiers.filter((t) => t.variantId === it.variantId);
      const tier = own.find((t) => t.minQty <= it.qty);
      if (list && tier) return { variantId: it.variantId, qty: it.qty, basePrice, unitPrice: tier.price, discountPct, source: 'list' as const, minQty: tier.minQty, priceList: ref };
      // not listed, or listed only from a larger quantity: the list's general percent
      if (list && list.baseDiscountPct !== 0) {
        return { variantId: it.variantId, qty: it.qty, basePrice, unitPrice: r2(basePrice * (1 - list.baseDiscountPct / 100)), discountPct, source: 'adjusted' as const, minQty: null, priceList: ref };
      }
      return { variantId: it.variantId, qty: it.qty, basePrice, unitPrice: basePrice, discountPct, source: 'base' as const, minQty: null, priceList: ref };
    });
  }

  // ---------------------------------------------------------------- price lists
  async list() {
    const tx = this.db.tx;
    const rows = await tx.select().from(priceLists).orderBy(asc(sql`lower(${priceLists.name})`));
    const items = await tx.select({ id: priceListItems.priceListId, n: count() }).from(priceListItems).groupBy(priceListItems.priceListId);
    const used = await tx.select({ id: companies.priceListId, n: count() }).from(companies).where(isNull(companies.deletedAt)).groupBy(companies.priceListId);
    return rows.map((p) => ({ ...p, itemCount: items.find((x) => x.id === p.id)?.n ?? 0, companyCount: used.find((x) => x.id === p.id)?.n ?? 0 }));
  }

  async get(id: string) {
    const tx = this.db.tx;
    const p = await this.find(id);
    const items = await tx.select({
      variantId: priceListItems.variantId, minQty: priceListItems.minQty, price: priceListItems.price,
      productId: products.id, productName: products.name, variantName: productVariants.name, sku: productVariants.sku, basePrice: productVariants.price,
    }).from(priceListItems)
      .innerJoin(productVariants, eq(productVariants.id, priceListItems.variantId)).innerJoin(products, eq(products.id, productVariants.productId))
      .where(eq(priceListItems.priceListId, id)).orderBy(asc(sql`lower(${products.name})`), asc(productVariants.name), asc(priceListItems.minQty));
    const [{ n }] = (await tx.select({ n: count() }).from(companies).where(and(eq(companies.priceListId, id), isNull(companies.deletedAt)))) as [{ n: number }];
    return { ...p, items, companyCount: n };
  }

  async create(input: z.output<typeof createPriceListSchema>) {
    const me = currentMember();
    await this.assertNameFree(input.name);
    const [row] = await this.db.tx.insert(priceLists).values({ ...input, currency: input.currency ?? (await this.baseCurrency()), tenantId: me.tenantId }).returning();
    await this.audit.record({ action: 'price_list.created', entityType: 'price_list', entityId: row!.id, changes: { name: row!.name } });
    return this.get(row!.id);
  }

  async update(id: string, input: z.output<typeof updatePriceListSchema>) {
    const before = await this.find(id);
    if (input.name !== undefined) await this.assertNameFree(input.name, id);
    const validFrom = input.validFrom !== undefined ? input.validFrom : before.validFrom;
    const validTo = input.validTo !== undefined ? input.validTo : before.validTo;
    if (validFrom && validTo && validTo < validFrom) throw Errors.badRequest('price_list_dates_invalid');
    const [after] = await this.db.tx.update(priceLists).set(input).where(eq(priceLists.id, id)).returning();
    const changes = diff(before, after!, ['name', 'baseDiscountPct', 'validFrom', 'validTo', 'isActive']);
    if (Object.keys(changes).length) await this.audit.record({ action: 'price_list.updated', entityType: 'price_list', entityId: id, changes });
    return this.get(id);
  }

  /** Companies that used the list fall back to base prices; orders and invoices keep the prices they were made with. */
  async remove(id: string) {
    const p = await this.find(id);
    await this.db.tx.delete(priceLists).where(eq(priceLists.id, id));
    await this.audit.record({ action: 'price_list.deleted', entityType: 'price_list', entityId: id, changes: { name: p.name } });
  }

  async setItems(id: string, input: z.output<typeof priceListItemsSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    await this.find(id);
    const ids = [...new Set(input.items.map((i) => i.variantId))];
    const vs = ids.length
      ? await tx.select({ id: productVariants.id }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId))
        .where(and(inArray(productVariants.id, ids), isNull(productVariants.deletedAt), isNull(products.deletedAt)))
      : [];
    const bad = input.items.findIndex((i) => !vs.some((v) => v.id === i.variantId));
    if (bad >= 0) throw Errors.badRequest('variant_not_found', { line: bad + 1 });
    const before = (await tx.select({ n: count() }).from(priceListItems).where(eq(priceListItems.priceListId, id)))[0]!.n;
    await tx.delete(priceListItems).where(eq(priceListItems.priceListId, id));
    for (let k = 0; k < input.items.length; k += 1000) {
      await tx.insert(priceListItems).values(input.items.slice(k, k + 1000).map((i) => ({ tenantId: me.tenantId, priceListId: id, variantId: i.variantId, minQty: i.minQty, price: i.price })));
    }
    await tx.update(priceLists).set({ updatedAt: new Date() }).where(eq(priceLists.id, id));
    await this.audit.record({ action: 'price_list.prices_saved', entityType: 'price_list', entityId: id, changes: { items: { from: before, to: input.items.length } } });
    return this.get(id);
  }

  private async find(id: string) {
    const [p] = await this.db.tx.select().from(priceLists).where(eq(priceLists.id, id));
    if (!p) throw Errors.notFound('price_list_not_found');
    return p;
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const [p] = await this.db.tx.select({ id: priceLists.id }).from(priceLists).where(sql`lower(${priceLists.name}) = lower(${name})`);
    if (p && p.id !== exceptId) throw Errors.conflict('price_list_name_taken');
  }

  private async baseCurrency() {
    const [t] = await this.db.tx.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, currentMember().tenantId));
    return t!.c;
  }
}
