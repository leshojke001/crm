import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type {
  createCategorySchema, createProductSchema, createUnitSchema, productListQuerySchema, updateCategorySchema,
  updateProductSchema, updateUnitSchema, variantInputSchema,
} from '@crm/shared';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import { productCategories, products, productVariants, stockLevels, stockMovements, tenants, units } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { memberNames } from '../crm/access';

type VariantInput = z.output<typeof variantInputSchema>;
const likePattern = (q: string) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Next number of a per-organization counter (SKU, stock documents). Row lock keeps numbers unique under concurrency. */
export async function nextNumber(db: DatabaseService, kind: string): Promise<number> {
  const r = await db.tx.execute<{ last: number }>(sql`
    INSERT INTO app.document_counters (tenant_id, kind, last) VALUES (${currentMember().tenantId}, ${kind}, 1)
    ON CONFLICT (tenant_id, kind) DO UPDATE SET last = app.document_counters.last + 1 RETURNING last`);
  return Number(r.rows[0]!.last);
}

/** Purchase costs are shown only to members with catalog.cost.read. */
export const canSeeCost = () => currentMember().permissions.has('catalog.cost.read');

@Injectable()
export class CatalogService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  // ---------------------------------------------------------------- units
  async listUnits() {
    const tx = this.db.tx;
    const rows = await tx.select().from(units).orderBy(units.sortOrder, units.code);
    const used = await tx.select({ id: products.unitId, n: count() }).from(products).where(isNull(products.deletedAt)).groupBy(products.unitId);
    return rows.map((u) => ({ ...u, usage: used.find((x) => x.id === u.id)?.n ?? 0 }));
  }

  async createUnit(input: z.output<typeof createUnitSchema>) {
    await this.assertUnitCodeFree(input.code);
    const [max] = await this.db.tx.select({ n: sql<number>`coalesce(max(${units.sortOrder}), 0)` }).from(units);
    const [row] = await this.db.tx.insert(units).values({ ...input, sortOrder: Number(max!.n) + 1, tenantId: currentMember().tenantId }).returning();
    return row!;
  }

  async updateUnit(id: string, input: z.output<typeof updateUnitSchema>) {
    await this.unit(id);
    if (input.code) await this.assertUnitCodeFree(input.code, id);
    const [row] = await this.db.tx.update(units).set(input).where(eq(units.id, id)).returning();
    return row!;
  }

  async removeUnit(id: string) {
    await this.unit(id);
    const [{ n }] = (await this.db.tx.select({ n: count() }).from(products).where(eq(products.unitId, id))) as [{ n: number }];
    if (n) throw Errors.conflict('unit_in_use');
    await this.db.tx.delete(units).where(eq(units.id, id));
  }

  private async unit(id: string) {
    const [u] = await this.db.tx.select().from(units).where(eq(units.id, id));
    if (!u) throw Errors.notFound('unit_not_found');
    return u;
  }

  private async assertUnitCodeFree(code: string, exceptId?: string) {
    const [x] = await this.db.tx.select({ id: units.id }).from(units)
      .where(and(sql`lower(${units.code}) = ${code.toLowerCase()}`, exceptId ? ne(units.id, exceptId) : undefined));
    if (x) throw Errors.conflict('unit_code_taken');
  }

  // ---------------------------------------------------------------- categories
  async listCategories() {
    const tx = this.db.tx;
    const rows = await tx.select().from(productCategories).orderBy(productCategories.sortOrder, sql`lower(${productCategories.name})`);
    const used = await tx.select({ id: products.categoryId, n: count() }).from(products).where(isNull(products.deletedAt)).groupBy(products.categoryId);
    return rows.map((c) => ({ ...c, productCount: used.find((x) => x.id === c.id)?.n ?? 0 }));
  }

  async createCategory(input: z.output<typeof createCategorySchema>) {
    if (input.parentId) await this.category(input.parentId);
    await this.assertCategoryNameFree(input.name, input.parentId ?? null);
    const [row] = await this.db.tx.insert(productCategories).values({ ...input, tenantId: currentMember().tenantId }).returning();
    return row!;
  }

  async updateCategory(id: string, input: z.output<typeof updateCategorySchema>) {
    const before = await this.category(id);
    const parentId = input.parentId === undefined ? before.parentId : input.parentId;
    if (parentId) {
      // the new parent must not be the category itself or one of its descendants
      const all = await this.db.tx.select({ id: productCategories.id, parentId: productCategories.parentId }).from(productCategories);
      for (let p: string | null = parentId; p; p = all.find((c) => c.id === p)?.parentId ?? null) if (p === id) throw Errors.badRequest('category_cycle');
    }
    if (input.name || input.parentId !== undefined) await this.assertCategoryNameFree(input.name ?? before.name, parentId, id);
    const [row] = await this.db.tx.update(productCategories).set(input).where(eq(productCategories.id, id)).returning();
    return row!;
  }

  /** Sub-categories move up a level; products stay without a category. */
  async removeCategory(id: string) {
    const c = await this.category(id);
    await this.db.tx.update(productCategories).set({ parentId: c.parentId }).where(eq(productCategories.parentId, id));
    await this.db.tx.delete(productCategories).where(eq(productCategories.id, id));
  }

  private async category(id: string) {
    const [c] = await this.db.tx.select().from(productCategories).where(eq(productCategories.id, id));
    if (!c) throw Errors.notFound('category_not_found');
    return c;
  }

  private async assertCategoryNameFree(name: string, parentId: string | null, exceptId?: string) {
    const [x] = await this.db.tx.select({ id: productCategories.id }).from(productCategories).where(and(
      sql`lower(${productCategories.name}) = ${name.toLowerCase()}`,
      parentId ? eq(productCategories.parentId, parentId) : isNull(productCategories.parentId),
      exceptId ? ne(productCategories.id, exceptId) : undefined,
    ));
    if (x) throw Errors.conflict('category_name_taken');
  }

  // ---------------------------------------------------------------- products
  async list(q: z.output<typeof productListQuerySchema>) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [isNull(products.deletedAt)];
    if (q.active !== 'all') where.push(eq(products.isActive, q.active === 'true'));
    if (q.kind) where.push(eq(products.kind, q.kind));
    if (q.categoryId) {
      // the category and all its sub-categories
      where.push(sql`${products.categoryId} IN (WITH RECURSIVE t AS (SELECT id FROM app.product_categories WHERE id = ${q.categoryId}
        UNION ALL SELECT c.id FROM app.product_categories c JOIN t ON c.parent_id = t.id) SELECT id FROM t)`);
    }
    if (q.q) {
      const p = likePattern(q.q);
      where.push(sql`(lower(${products.name} || ' ' || coalesce(${products.brand}, '')) LIKE ${p}
        OR EXISTS (SELECT 1 FROM app.product_variants v WHERE v.product_id = ${products.id} AND v.deleted_at IS NULL
          AND (lower(v.sku) LIKE ${p} OR v.barcode = ${q.q} OR lower(coalesce(v.name, '')) LIKE ${p})))`);
    }
    const stockSql = sql`(SELECT coalesce(sum(l.on_hand), 0) FROM app.stock_levels l JOIN app.product_variants v ON v.id = l.variant_id
      WHERE v.product_id = ${products.id} AND v.deleted_at IS NULL ${q.warehouseId ? sql`AND l.warehouse_id = ${q.warehouseId}` : sql``})`;
    if (q.stock === 'in') where.push(sql`${products.kind} = 'goods' AND ${stockSql} > 0`);
    if (q.stock === 'out') where.push(sql`${products.kind} = 'goods' AND ${stockSql} <= 0`);
    if (q.stock === 'low') {
      where.push(sql`EXISTS (SELECT 1 FROM app.stock_levels l JOIN app.product_variants v ON v.id = l.variant_id
        WHERE v.product_id = ${products.id} AND v.deleted_at IS NULL AND l.min_qty IS NOT NULL AND l.on_hand < l.min_qty
        ${q.warehouseId ? sql`AND l.warehouse_id = ${q.warehouseId}` : sql``})`);
    }
    const priceSql = sql`(SELECT min(v.price) FROM app.product_variants v WHERE v.product_id = ${products.id} AND v.deleted_at IS NULL)`;
    const order = {
      name: sql`lower(${products.name}) asc`, '-name': sql`lower(${products.name}) desc`, created: asc(products.createdAt), '-created': desc(products.createdAt),
      price: sql`${priceSql} asc nulls last`, '-price': sql`${priceSql} desc nulls last`,
    }[q.sort];
    const cond = and(...where);
    const [{ total }] = (await tx.select({ total: count() }).from(products).where(cond)) as [{ total: number }];
    const rows = await tx.select({ p: products, stock: sql<string>`${stockSql}` }).from(products).where(cond)
      .orderBy(order, asc(products.id)).limit(q.limit).offset((q.page - 1) * q.limit);
    const decorated = await this.decorate(rows.map((r) => r.p), q.warehouseId);
    return { items: decorated.map((d, i) => ({ ...d, onHand: Number(rows[i]!.stock) })), total, page: q.page, limit: q.limit };
  }

  /** Products with unit, category, variants (with stock) and the "low stock" flag. */
  private async decorate(rows: (typeof products.$inferSelect)[], warehouseId?: string) {
    const tx = this.db.tx;
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [vs, us, cs] = await Promise.all([
      tx.select().from(productVariants).where(and(inArray(productVariants.productId, ids), isNull(productVariants.deletedAt))).orderBy(productVariants.sortOrder, productVariants.createdAt),
      tx.select().from(units),
      tx.select({ id: productCategories.id, name: productCategories.name }).from(productCategories),
    ]);
    const levels = vs.length ? await tx.select().from(stockLevels).where(and(inArray(stockLevels.variantId, vs.map((v) => v.id)), warehouseId ? eq(stockLevels.warehouseId, warehouseId) : undefined)) : [];
    const cost = canSeeCost();
    return rows.map((p) => {
      const variants = vs.filter((v) => v.productId === p.id).map((v) => {
        const l = levels.filter((x) => x.variantId === v.id);
        return {
          id: v.id, name: v.name, sku: v.sku, barcode: v.barcode, price: v.price, currency: v.currency, isActive: v.isActive,
          ...(cost && { costPrice: v.costPrice }),
          onHand: l.reduce((a, x) => a + x.onHand, 0), reserved: l.reduce((a, x) => a + x.reserved, 0),
          low: l.some((x) => x.minQty !== null && x.onHand < x.minQty),
        };
      });
      const unit = us.find((u) => u.id === p.unitId);
      return {
        id: p.id, kind: p.kind, name: p.name, brand: p.brand, description: p.description, vatRate: p.vatRate, uktzed: p.uktzed, tracking: p.tracking,
        shelfLifeDays: p.shelfLifeDays, isActive: p.isActive, createdAt: p.createdAt, updatedAt: p.updatedAt,
        category: p.categoryId ? cs.find((c) => c.id === p.categoryId) ?? null : null,
        unit: unit ? { id: unit.id, code: unit.code, name: unit.name, isFractional: unit.isFractional } : null,
        variants, low: variants.some((v) => v.low),
      };
    });
  }

  async get(id: string) {
    const [p] = await this.db.tx.select().from(products).where(and(eq(products.id, id), isNull(products.deletedAt)));
    if (!p) throw Errors.notFound('product_not_found');
    const [d] = await this.decorate([p]);
    const [{ n }] = (await this.db.tx.select({ n: count() }).from(stockMovements)
      .innerJoin(productVariants, eq(productVariants.id, stockMovements.variantId)).where(eq(productVariants.productId, id))) as [{ n: number }];
    const names = await memberNames(this.db, [p.createdBy]);
    return { ...d!, currency: d!.variants[0]?.currency ?? null, hasMovements: n > 0, createdByName: p.createdBy ? names.get(p.createdBy) ?? null : null, canSeeCost: canSeeCost() };
  }

  async create(input: z.output<typeof createProductSchema>) {
    const tx = this.db.tx;
    const me = currentMember();
    const { variants, currency: cur, unitId: uid, ...data } = input;
    const unitId = uid ?? (await tx.select({ id: units.id }).from(units).orderBy(units.sortOrder).limit(1))[0]?.id;
    if (!unitId) throw Errors.badRequest('unit_not_found');
    if (uid) await this.unit(uid);
    if (data.categoryId) await this.category(data.categoryId);
    const currency = cur ?? (await tx.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, me.tenantId)))[0]!.c;
    const [row] = await tx.insert(products).values({ ...data, unitId, tenantId: me.tenantId, createdBy: me.id }).returning();
    await this.syncVariants(row!.id, [], variants, currency);
    await this.audit.record({ action: 'product.created', entityType: 'product', entityId: row!.id, changes: { name: row!.name } });
    return this.get(row!.id);
  }

  async update(id: string, input: z.output<typeof updateProductSchema>) {
    const tx = this.db.tx;
    const before = await this.get(id);
    const { variants, currency, ...data } = input;
    if (data.unitId) await this.unit(data.unitId);
    if (data.categoryId) await this.category(data.categoryId);
    if (data.tracking && data.tracking !== before.tracking) {
      if (before.kind === 'service' && data.tracking !== 'none') throw Errors.badRequest('service_tracking');
      if (before.hasMovements) throw Errors.conflict('tracking_locked');
    }
    if (data.unitId && data.unitId !== before.unit?.id && before.hasMovements) {
      // a whole-unit product must not get fractional stock or vice versa after movements exist
      const [u] = await tx.select().from(units).where(eq(units.id, data.unitId));
      if (!u!.isFractional && before.unit?.isFractional) throw Errors.conflict('unit_locked');
    }
    if (Object.keys(data).length) await tx.update(products).set(data).where(eq(products.id, id));
    if (variants || currency) {
      const cur = currency ?? before.currency ?? 'UAH';
      await this.syncVariants(id, before.variants.map((v) => v.id), variants ?? before.variants.map((v) => ({ ...v, costPrice: undefined })), cur);
    }
    const after = await this.get(id);
    const changes: Record<string, unknown> = {};
    for (const k of ['name', 'brand', 'vatRate', 'uktzed', 'tracking', 'isActive'] as const) if (before[k] !== after[k]) changes[k] = { from: before[k], to: after[k] };
    if (before.variants.map((v) => `${v.sku}:${v.price}`).join() !== after.variants.map((v) => `${v.sku}:${v.price}`).join()) {
      changes.variants = { from: before.variants.map((v) => `${v.sku} ${v.price}`), to: after.variants.map((v) => `${v.sku} ${v.price}`) };
    }
    if (Object.keys(changes).length) await this.audit.record({ action: 'product.updated', entityType: 'product', entityId: id, changes });
    return after;
  }

  /** Products are removed softly and only without stock. */
  async remove(id: string) {
    const p = await this.get(id);
    if (p.variants.some((v) => v.onHand !== 0 || v.reserved !== 0)) throw Errors.conflict('product_has_stock');
    await this.db.tx.update(products).set({ deletedAt: new Date() }).where(eq(products.id, id));
    await this.db.tx.update(productVariants).set({ deletedAt: new Date() }).where(eq(productVariants.productId, id));
    await this.audit.record({ action: 'product.deleted', entityType: 'product', entityId: id, changes: { name: p.name } });
  }

  /** Inserts new variants, updates the listed ones, removes the omitted ones (only without stock). */
  private async syncVariants(productId: string, existing: string[], list: VariantInput[], currency: string) {
    const tx = this.db.tx;
    const tenantId = currentMember().tenantId;
    const keep = new Set(list.map((v) => v.id).filter((x): x is string => !!x));
    for (const id of keep) if (!existing.includes(id)) throw Errors.badRequest('variant_not_found');
    const removed = existing.filter((id) => !keep.has(id));
    if (removed.length) {
      const [{ n }] = (await tx.select({ n: count() }).from(stockLevels)
        .where(and(inArray(stockLevels.variantId, removed), sql`(${stockLevels.onHand} <> 0 OR ${stockLevels.reserved} <> 0)`))) as [{ n: number }];
      if (n) throw Errors.conflict('variant_has_stock');
      await tx.update(productVariants).set({ deletedAt: new Date() }).where(inArray(productVariants.id, removed));
    }
    const skus = list.map((v) => v.sku?.toLowerCase()).filter(Boolean);
    if (new Set(skus).size !== skus.length) throw Errors.badRequest('sku_taken');
    const cost = canSeeCost();
    for (const [i, v] of list.entries()) {
      const sku = v.sku ?? (v.id ? undefined : await this.newSku());
      if (sku) {
        const [dup] = await tx.select({ id: productVariants.id }).from(productVariants)
          .where(and(sql`lower(${productVariants.sku}) = ${sku.toLowerCase()}`, isNull(productVariants.deletedAt), v.id ? ne(productVariants.id, v.id) : undefined));
        if (dup) throw Errors.conflict('sku_taken');
      }
      const values = {
        name: list.length > 1 ? v.name ?? null : v.name ?? null, barcode: v.barcode ?? null, price: v.price, currency, sortOrder: i, isActive: v.isActive,
        ...(sku && { sku }), ...(cost && v.costPrice !== undefined && { costPrice: v.costPrice }),
      };
      if (v.id) await tx.update(productVariants).set(values).where(eq(productVariants.id, v.id));
      else await tx.insert(productVariants).values({ ...values, sku: sku!, tenantId, productId });
    }
  }

  private async newSku() {
    for (;;) {
      const sku = `SKU-${String(await nextNumber(this.db, 'sku')).padStart(6, '0')}`;
      const [dup] = await this.db.tx.select({ id: productVariants.id }).from(productVariants).where(sql`lower(${productVariants.sku}) = ${sku.toLowerCase()}`);
      if (!dup) return sku;
    }
  }
}
