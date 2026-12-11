import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type {
  createStockDocumentSchema, createWarehouseSchema, movementListQuerySchema, stockDocumentListQuerySchema, updateWarehouseSchema,
} from '@crm/shared';
import { AppError, Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { DatabaseService } from '../../db/database.service';
import {
  branches, companies, inventoryLots, orders, productVariants, products, serialNumbers, stockDocumentLines, stockDocuments, stockLevels,
  stockLotLevels, stockMovements, units, warehouses,
} from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { memberNames } from '../crm/access';
import { canSeeCost, nextNumber } from './catalog.service';

type DocInput = z.output<typeof createStockDocumentSchema>;
/** Shipments and returns are posted by orders, not through the stock documents API. */
export type PostInput = Omit<DocInput, 'kind'> & { kind: DocInput['kind'] | 'shipment' | 'return'; orderId?: string };
type Line = DocInput['lines'][number];
type Warehouse = typeof warehouses.$inferSelect;
type Reason = (typeof stockMovements.$inferInsert)['reason'];
interface VariantInfo { id: string; sku: string; name: string | null; productId: string; productName: string; kind: string; tracking: 'none' | 'lot' | 'serial'; shelfLifeDays: number | null; isFractional: boolean }

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
/** A stock error that names the document line (1-based) so the form can point at it. */
const lineError = (code: string, line: number, extra: Record<string, unknown> = {}) => new AppError(400, code, { line, ...extra });

@Injectable()
export class InventoryService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  // ---------------------------------------------------------------- warehouses
  async listWarehouses() {
    const tx = this.db.tx;
    const rows = await tx.select().from(warehouses).orderBy(desc(warehouses.isDefault), sql`lower(${warehouses.name})`);
    const pos = await tx.select({ id: stockLevels.warehouseId, n: count() }).from(stockLevels).where(ne(stockLevels.onHand, 0)).groupBy(stockLevels.warehouseId);
    const br = await tx.select({ id: branches.id, name: branches.name }).from(branches);
    return rows.map((w) => ({ ...w, branchName: br.find((b) => b.id === w.branchId)?.name ?? null, positions: pos.find((p) => p.id === w.id)?.n ?? 0 }));
  }

  async createWarehouse(input: z.output<typeof createWarehouseSchema>) {
    await this.assertWarehouseNameFree(input.name);
    if (input.branchId) await this.assertBranch(input.branchId);
    if (input.isDefault) await this.db.tx.update(warehouses).set({ isDefault: false }).where(eq(warehouses.isDefault, true));
    const [row] = await this.db.tx.insert(warehouses).values({ ...input, tenantId: currentMember().tenantId }).returning();
    await this.audit.record({ action: 'warehouse.created', entityType: 'warehouse', entityId: row!.id, changes: { name: row!.name } });
    return row!;
  }

  async updateWarehouse(id: string, input: z.output<typeof updateWarehouseSchema>) {
    const before = await this.warehouse(id);
    if (input.name) await this.assertWarehouseNameFree(input.name, id);
    if (input.branchId) await this.assertBranch(input.branchId);
    if (before.isDefault && (input.isDefault === false || input.isActive === false)) throw Errors.badRequest('default_warehouse_required');
    if (input.isActive === false) {
      const [{ n }] = (await this.db.tx.select({ n: count() }).from(stockLevels).where(and(eq(stockLevels.warehouseId, id), ne(stockLevels.onHand, 0)))) as [{ n: number }];
      if (n) throw Errors.conflict('warehouse_has_stock');
    }
    if (input.isDefault) await this.db.tx.update(warehouses).set({ isDefault: false }).where(and(eq(warehouses.isDefault, true), ne(warehouses.id, id)));
    const [row] = await this.db.tx.update(warehouses).set(input).where(eq(warehouses.id, id)).returning();
    await this.audit.record({ action: 'warehouse.updated', entityType: 'warehouse', entityId: id, changes: { name: row!.name } });
    return row!;
  }

  private async warehouse(id: string) {
    const [w] = await this.db.tx.select().from(warehouses).where(eq(warehouses.id, id));
    if (!w) throw Errors.notFound('warehouse_not_found');
    return w;
  }

  private async assertWarehouseNameFree(name: string, exceptId?: string) {
    const [x] = await this.db.tx.select({ id: warehouses.id }).from(warehouses)
      .where(and(sql`lower(${warehouses.name}) = ${name.toLowerCase()}`, exceptId ? ne(warehouses.id, exceptId) : undefined));
    if (x) throw Errors.conflict('warehouse_name_taken');
  }

  private async assertBranch(id: string) {
    const [b] = await this.db.tx.select({ id: branches.id }).from(branches).where(eq(branches.id, id));
    if (!b) throw Errors.badRequest('branch_not_found');
  }

  // ---------------------------------------------------------------- stock of a product
  /** Stock of a product per warehouse and variant, its lots with remaining quantities and serial numbers in stock. */
  async productStock(productId: string) {
    const tx = this.db.tx;
    const vs = await tx.select({ id: productVariants.id }).from(productVariants).where(and(eq(productVariants.productId, productId), isNull(productVariants.deletedAt)));
    const ids = vs.map((v) => v.id).concat('00000000-0000-0000-0000-000000000000');
    const cost = canSeeCost();
    const [levels, lots, serials] = await Promise.all([
      tx.select().from(stockLevels).where(inArray(stockLevels.variantId, ids)),
      tx.select({ l: inventoryLots, warehouseId: stockLotLevels.warehouseId, onHand: stockLotLevels.onHand }).from(stockLotLevels)
        .innerJoin(inventoryLots, eq(inventoryLots.id, stockLotLevels.lotId))
        .where(and(inArray(stockLotLevels.variantId, ids), ne(stockLotLevels.onHand, 0)))
        .orderBy(sql`${inventoryLots.expiresOn} asc nulls last`, inventoryLots.createdAt),
      tx.select().from(serialNumbers).where(and(inArray(serialNumbers.variantId, ids), eq(serialNumbers.status, 'in_stock'))).orderBy(serialNumbers.serial).limit(500),
    ]);
    return {
      levels: levels.map((l) => ({ warehouseId: l.warehouseId, variantId: l.variantId, onHand: l.onHand, reserved: l.reserved, minQty: l.minQty, low: l.minQty !== null && l.onHand < l.minQty })),
      lots: lots.map((x) => ({
        id: x.l.id, variantId: x.l.variantId, warehouseId: x.warehouseId, lotNumber: x.l.lotNumber, manufacturedOn: x.l.manufacturedOn,
        expiresOn: x.l.expiresOn, onHand: x.onHand, ...(cost && { unitCost: x.l.unitCost }),
      })),
      serials: serials.map((s) => ({ id: s.id, variantId: s.variantId, warehouseId: s.warehouseId, serial: s.serial })),
    };
  }

  async setMinQty(warehouseId: string, variantId: string, minQty: number | null) {
    await this.warehouse(warehouseId);
    await this.variants([variantId]);
    await this.db.tx.insert(stockLevels).values({ tenantId: currentMember().tenantId, warehouseId, variantId, minQty })
      .onConflictDoUpdate({ target: [stockLevels.tenantId, stockLevels.warehouseId, stockLevels.variantId], set: { minQty } });
    return { warehouseId, variantId, minQty };
  }

  async movements(q: z.output<typeof movementListQuerySchema>) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [];
    if (q.variantId) where.push(eq(stockMovements.variantId, q.variantId));
    if (q.productId) where.push(sql`${stockMovements.variantId} IN (SELECT id FROM app.product_variants WHERE product_id = ${q.productId})`);
    if (q.warehouseId) where.push(eq(stockMovements.warehouseId, q.warehouseId));
    const cond = and(...where);
    const [{ total }] = (await tx.select({ total: count() }).from(stockMovements).where(cond)) as [{ total: number }];
    const rows = await tx.select({
      m: stockMovements, sku: productVariants.sku, variantName: productVariants.name, lotNumber: inventoryLots.lotNumber, serial: serialNumbers.serial,
      docKind: stockDocuments.kind, docNumber: stockDocuments.number, warehouseName: warehouses.name,
    }).from(stockMovements)
      .innerJoin(productVariants, eq(productVariants.id, stockMovements.variantId))
      .innerJoin(warehouses, eq(warehouses.id, stockMovements.warehouseId))
      .leftJoin(inventoryLots, eq(inventoryLots.id, stockMovements.lotId))
      .leftJoin(serialNumbers, eq(serialNumbers.id, stockMovements.serialId))
      .leftJoin(stockDocuments, eq(stockDocuments.id, stockMovements.documentId))
      .where(cond).orderBy(desc(stockMovements.createdAt), desc(stockMovements.id)).limit(q.limit).offset((q.page - 1) * q.limit);
    const names = await memberNames(this.db, rows.map((r) => r.m.createdBy));
    const cost = canSeeCost();
    return {
      items: rows.map((r) => ({
        id: r.m.id, at: r.m.createdAt, qty: r.m.qty, reason: r.m.reason, warehouseId: r.m.warehouseId, warehouseName: r.warehouseName,
        variantId: r.m.variantId, sku: r.sku, variantName: r.variantName, lotNumber: r.lotNumber, serial: r.serial,
        document: r.m.documentId ? { id: r.m.documentId, kind: r.docKind, number: r.docNumber } : null,
        by: r.m.createdBy ? names.get(r.m.createdBy) ?? null : null, ...(cost && { unitCost: r.m.unitCost }),
      })),
      total, page: q.page, limit: q.limit,
    };
  }

  // ---------------------------------------------------------------- documents
  async listDocuments(q: z.output<typeof stockDocumentListQuerySchema>) {
    const tx = this.db.tx;
    const where: (SQL | undefined)[] = [];
    if (q.kind) where.push(eq(stockDocuments.kind, q.kind));
    if (q.warehouseId) where.push(sql`(${stockDocuments.warehouseId} = ${q.warehouseId} OR ${stockDocuments.toWarehouseId} = ${q.warehouseId})`);
    if (q.variantId) where.push(sql`EXISTS (SELECT 1 FROM app.stock_document_lines l WHERE l.document_id = ${stockDocuments.id} AND l.variant_id = ${q.variantId})`);
    const cond = and(...where);
    const [{ total }] = (await tx.select({ total: count() }).from(stockDocuments).where(cond)) as [{ total: number }];
    const rows = await tx.select().from(stockDocuments).where(cond).orderBy(desc(stockDocuments.createdAt), desc(stockDocuments.number)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { items: await this.decorateDocs(rows), total, page: q.page, limit: q.limit };
  }

  private async decorateDocs(rows: (typeof stockDocuments.$inferSelect)[]) {
    if (!rows.length) return [];
    const tx = this.db.tx;
    const ids = rows.map((r) => r.id);
    const orderIds = rows.map((r) => r.orderId).filter((x): x is string => !!x);
    const ords = orderIds.length ? await tx.select({ id: orders.id, number: orders.number }).from(orders).where(inArray(orders.id, orderIds)) : [];
    const [ws, sup, lines] = await Promise.all([
      tx.select({ id: warehouses.id, name: warehouses.name }).from(warehouses),
      tx.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, rows.map((r) => r.supplierId).filter((x): x is string => !!x).concat('00000000-0000-0000-0000-000000000000'))),
      tx.select({ id: stockDocumentLines.documentId, n: count(), qty: sql<string>`sum(${stockDocumentLines.qty})`, cost: sql<string>`sum(${stockDocumentLines.qty} * ${stockDocumentLines.unitCost})` })
        .from(stockDocumentLines).where(inArray(stockDocumentLines.documentId, ids)).groupBy(stockDocumentLines.documentId),
    ]);
    const names = await memberNames(this.db, rows.flatMap((r) => [r.createdBy, r.canceledBy]));
    const cost = canSeeCost();
    return rows.map((r) => {
      const l = lines.find((x) => x.id === r.id);
      return {
        id: r.id, kind: r.kind, number: r.number, status: r.status, docDate: r.docDate, createdAt: r.createdAt,
        warehouse: { id: r.warehouseId, name: ws.find((w) => w.id === r.warehouseId)?.name ?? null },
        toWarehouse: r.toWarehouseId ? { id: r.toWarehouseId, name: ws.find((w) => w.id === r.toWarehouseId)?.name ?? null } : null,
        supplier: r.supplierId ? { id: r.supplierId, name: sup.find((s) => s.id === r.supplierId)?.name ?? null } : null,
        order: r.orderId ? { id: r.orderId, number: ords.find((o) => o.id === r.orderId)?.number ?? null } : null,
        supplierRef: r.supplierRef, comment: r.comment, currency: r.currency, lineCount: l?.n ?? 0, totalQty: Number(l?.qty ?? 0),
        ...(cost && { totalCost: l?.cost == null ? null : round4(Number(l.cost)) }),
        createdByName: r.createdBy ? names.get(r.createdBy) ?? null : null,
        canceledAt: r.canceledAt, canceledByName: r.canceledBy ? names.get(r.canceledBy) ?? null : null,
      };
    });
  }

  async getDocument(id: string) {
    const tx = this.db.tx;
    const [doc] = await tx.select().from(stockDocuments).where(eq(stockDocuments.id, id));
    if (!doc) throw Errors.notFound('stock_document_not_found');
    const [d] = await this.decorateDocs([doc]);
    const lines = await tx.select({ l: stockDocumentLines, sku: productVariants.sku, variantName: productVariants.name, productId: products.id, productName: products.name, unit: units.code })
      .from(stockDocumentLines)
      .innerJoin(productVariants, eq(productVariants.id, stockDocumentLines.variantId))
      .innerJoin(products, eq(products.id, productVariants.productId))
      .innerJoin(units, eq(units.id, products.unitId))
      .where(eq(stockDocumentLines.documentId, id)).orderBy(stockDocumentLines.lineNo);
    // what each line actually moved: lots and serial numbers
    const moves = await tx.select({ lineId: stockMovements.lineId, qty: stockMovements.qty, reason: stockMovements.reason, lot: inventoryLots.lotNumber, expiresOn: inventoryLots.expiresOn, serial: serialNumbers.serial })
      .from(stockMovements).leftJoin(inventoryLots, eq(inventoryLots.id, stockMovements.lotId)).leftJoin(serialNumbers, eq(serialNumbers.id, stockMovements.serialId))
      .where(and(eq(stockMovements.documentId, id), ne(stockMovements.reason, 'cancel'), ne(stockMovements.reason, 'transfer_in')));
    const cost = canSeeCost();
    return {
      ...d!,
      lines: lines.map((x) => {
        const m = moves.filter((y) => y.lineId === x.l.id);
        const lots = new Map<string, { lotNumber: string; expiresOn: string | null; qty: number }>();
        for (const y of m) if (y.lot) { const e = lots.get(y.lot) ?? { lotNumber: y.lot, expiresOn: y.expiresOn, qty: 0 }; e.qty = round4(e.qty + Math.abs(y.qty)); lots.set(y.lot, e); }
        return {
          lineNo: x.l.lineNo, variantId: x.l.variantId, productId: x.productId, productName: x.productName, variantName: x.variantName, sku: x.sku, unit: x.unit,
          qty: x.l.qty, ...(cost && { unitCost: x.l.unitCost }),
          change: doc.kind === 'count' ? round4(m.reduce((a, y) => a + y.qty, 0)) : null,
          lots: [...lots.values()], serials: m.map((y) => y.serial).filter((s): s is string => !!s),
        };
      }),
    };
  }

  /** Posts a stock document: checks every line, changes stock, writes movements. All or nothing. */
  async post(input: PostInput) {
    const tx = this.db.tx;
    const me = currentMember();
    const wh = await this.activeWarehouse(input.warehouseId);
    const to = input.toWarehouseId ? await this.activeWarehouse(input.toWarehouseId) : null;
    if (input.supplierId) {
      const [c] = await tx.select({ id: companies.id }).from(companies).where(and(eq(companies.id, input.supplierId), isNull(companies.deletedAt)));
      if (!c) throw Errors.badRequest('company_not_found');
    }
    const vmap = await this.variants(input.lines.map((l) => l.variantId));
    const number = await nextNumber(this.db, `stock_${input.kind}`);
    const [doc] = await tx.insert(stockDocuments).values({
      tenantId: me.tenantId, kind: input.kind, number, warehouseId: wh.id, toWarehouseId: to?.id ?? null, supplierId: input.supplierId ?? null,
      ...(input.docDate && { docDate: input.docDate }), supplierRef: input.supplierRef ?? null, comment: input.comment ?? null,
      currency: input.kind === 'receipt' ? input.currency ?? null : null, orderId: input.orderId ?? null, createdBy: me.id,
    }).returning();
    for (const [i, line] of input.lines.entries()) {
      const n = i + 1;
      const v = vmap.get(line.variantId)!;
      if (v.kind !== 'goods') throw lineError('service_not_stocked', n);
      if (!v.isFractional && !Number.isInteger(line.qty)) throw lineError('qty_fractional', n);
      if (v.tracking === 'serial' && input.kind === 'count') throw lineError('count_serial_not_supported', n);
      const [row] = await tx.insert(stockDocumentLines).values({
        tenantId: me.tenantId, documentId: doc!.id, lineNo: n, variantId: v.id, qty: line.qty, unitCost: line.unitCost ?? null,
        lotNumber: line.lotNumber ?? null, manufacturedOn: line.manufacturedOn ?? null, expiresOn: line.expiresOn ?? null,
      }).returning({ id: stockDocumentLines.id });
      const ctx = { doc: doc!, lineId: row!.id, n };
      if (input.kind === 'receipt') await this.receive(ctx, wh, v, line, input.supplierId ?? null);
      else if (input.kind === 'count') await this.count(ctx, wh, v, line);
      else if (input.kind === 'shipment') await this.issue(ctx, wh, null, v, line, 'sale');
      else if (input.kind === 'return') await this.giveBack(ctx, wh, v, line, input.orderId!);
      else await this.issue(ctx, wh, to, v, line);
    }
    await this.audit.record({
      action: `stock.${input.kind}`, entityType: 'stock_document', entityId: doc!.id,
      changes: { number, warehouse: wh.name, ...(to && { to: to.name }), lines: input.lines.length },
    });
    return this.getDocument(doc!.id);
  }

  /** Cancels a posted document with reverse movements; refused when the goods have already left. */
  async cancel(id: string) {
    const tx = this.db.tx;
    const me = currentMember();
    const [doc] = await tx.select().from(stockDocuments).where(eq(stockDocuments.id, id)).for('update');
    if (!doc) throw Errors.notFound('stock_document_not_found');
    if (doc.status === 'canceled') throw Errors.conflict('stock_document_canceled');
    if (doc.orderId) throw Errors.conflict('stock_document_of_order');
    const moves = await tx.select().from(stockMovements).where(eq(stockMovements.documentId, id)).orderBy(asc(stockMovements.createdAt));
    const whs = new Map((await tx.select().from(warehouses)).map((w) => [w.id, w]));
    const lines = await tx.select({ id: stockDocumentLines.id, lineNo: stockDocumentLines.lineNo }).from(stockDocumentLines).where(eq(stockDocumentLines.documentId, id));
    const lineNo = (lid: string | null) => lines.find((l) => l.id === lid)?.lineNo ?? 0;
    // take back what came in first, so that a transfer is checked at its target
    for (const m of [...moves].sort((a, b) => b.qty - a.qty)) {
      const w = whs.get(m.warehouseId)!;
      if (m.serialId) {
        const [s] = await tx.select().from(serialNumbers).where(eq(serialNumbers.id, m.serialId)).for('update');
        if (m.qty > 0 && (s!.status !== 'in_stock' || s!.warehouseId !== m.warehouseId)) throw lineError('serial_not_in_stock', lineNo(m.lineId), { serial: s!.serial });
        if (m.qty < 0 && doc.kind === 'write_off' && s!.status !== 'written_off') throw lineError('serial_not_in_stock', lineNo(m.lineId), { serial: s!.serial });
      }
      await this.change({ doc, lineId: m.lineId!, n: lineNo(m.lineId) }, w, m.variantId, -m.qty, 'cancel', { lotId: m.lotId, serialId: m.serialId, unitCost: m.unitCost, strict: true });
    }
    // final place of each serial number
    const serialMoves = moves.filter((m) => m.serialId);
    for (const m of serialMoves.filter((x) => x.qty < 0)) {
      // it left warehouse m.warehouseId: put it back there
      await tx.update(serialNumbers).set({ status: 'in_stock', warehouseId: m.warehouseId }).where(eq(serialNumbers.id, m.serialId!));
    }
    if (doc.kind === 'receipt') {
      for (const m of serialMoves) await tx.update(serialNumbers).set({ status: 'canceled', warehouseId: null }).where(eq(serialNumbers.id, m.serialId!));
    }
    await tx.update(stockDocuments).set({ status: 'canceled', canceledAt: new Date(), canceledBy: me.id }).where(eq(stockDocuments.id, id));
    await this.audit.record({ action: 'stock.canceled', entityType: 'stock_document', entityId: id, changes: { kind: doc.kind, number: doc.number } });
    return this.getDocument(id);
  }

  // ---------------------------------------------------------------- posting
  private async receive(ctx: Ctx, wh: Warehouse, v: VariantInfo, line: Line, supplierId: string | null) {
    const tx = this.db.tx;
    const me = currentMember();
    const cost = line.unitCost ?? null;
    if (cost !== null && canSeeCost()) await tx.update(productVariants).set({ costPrice: cost }).where(eq(productVariants.id, v.id));
    if (v.tracking === 'lot') {
      if (!line.lotNumber) throw lineError('lot_required', ctx.n);
      const expires = line.expiresOn ?? (line.manufacturedOn && v.shelfLifeDays ? addDays(line.manufacturedOn, v.shelfLifeDays) : null);
      if (expires && line.manufacturedOn && expires < line.manufacturedOn) throw lineError('lot_dates_invalid', ctx.n);
      let [lot] = await tx.select().from(inventoryLots).where(and(eq(inventoryLots.variantId, v.id), sql`lower(${inventoryLots.lotNumber}) = ${line.lotNumber.toLowerCase()}`));
      if (!lot) {
        [lot] = await tx.insert(inventoryLots).values({
          tenantId: me.tenantId, variantId: v.id, lotNumber: line.lotNumber, supplierId, manufacturedOn: line.manufacturedOn ?? null, expiresOn: expires, unitCost: cost,
        }).returning();
      } else if ((line.expiresOn && lot.expiresOn && line.expiresOn !== lot.expiresOn)) {
        throw lineError('lot_expiry_mismatch', ctx.n, { lot: lot.lotNumber, expiresOn: lot.expiresOn });
      }
      await this.change(ctx, wh, v.id, line.qty, 'receipt', { lotId: lot!.id, unitCost: cost });
      return;
    }
    if (v.tracking === 'serial') {
      const serials = this.serialsOf(line, ctx.n);
      for (const serial of serials) {
        let [s] = await tx.select().from(serialNumbers).where(and(eq(serialNumbers.variantId, v.id), sql`lower(${serialNumbers.serial}) = ${serial.toLowerCase()}`)).for('update');
        if (s?.status === 'in_stock') throw lineError('serial_in_stock', ctx.n, { serial });
        if (s) await tx.update(serialNumbers).set({ status: 'in_stock', warehouseId: wh.id, unitCost: cost }).where(eq(serialNumbers.id, s.id));
        else [s] = await tx.insert(serialNumbers).values({ tenantId: me.tenantId, variantId: v.id, serial, warehouseId: wh.id, unitCost: cost }).returning();
        await this.change(ctx, wh, v.id, 1, 'receipt', { serialId: s!.id, unitCost: cost });
      }
      if (serials.length !== line.qty) throw lineError('serials_count', ctx.n);
      return;
    }
    await this.change(ctx, wh, v.id, line.qty, 'receipt', { unitCost: cost });
  }

  /** Write-off or transfer: takes goods out of `wh` (and puts them into `to`). Lots: the given one, or first-expiring first. */
  private async issue(ctx: Ctx, wh: Warehouse, to: Warehouse | null, v: VariantInfo, line: Line, reason?: Reason) {
    const tx = this.db.tx;
    const out: Reason = reason ?? (to ? 'transfer_out' : 'write_off');
    if (v.tracking === 'serial') {
      const serials = this.serialsOf(line, ctx.n);
      if (serials.length !== line.qty) throw lineError('serials_count', ctx.n);
      for (const serial of serials) {
        const [s] = await tx.select().from(serialNumbers).where(and(eq(serialNumbers.variantId, v.id), sql`lower(${serialNumbers.serial}) = ${serial.toLowerCase()}`)).for('update');
        if (!s || s.status !== 'in_stock' || s.warehouseId !== wh.id) throw lineError('serial_not_in_stock', ctx.n, { serial });
        await this.change(ctx, wh, v.id, -1, out, { serialId: s.id, unitCost: s.unitCost });
        if (to) await this.change(ctx, to, v.id, 1, 'transfer_in', { serialId: s.id, unitCost: s.unitCost });
        await tx.update(serialNumbers).set(to ? { warehouseId: to.id } : { status: out === 'sale' ? 'sold' : 'written_off', warehouseId: null }).where(eq(serialNumbers.id, s.id));
      }
      return;
    }
    if (v.tracking === 'lot') {
      const lots = await tx.select({ id: inventoryLots.id, onHand: stockLotLevels.onHand, unitCost: inventoryLots.unitCost }).from(stockLotLevels)
        .innerJoin(inventoryLots, eq(inventoryLots.id, stockLotLevels.lotId))
        .where(and(eq(stockLotLevels.warehouseId, wh.id), eq(stockLotLevels.variantId, v.id), sql`${stockLotLevels.onHand} > 0`, line.lotId ? eq(stockLotLevels.lotId, line.lotId) : undefined))
        .orderBy(sql`${inventoryLots.expiresOn} asc nulls last`, inventoryLots.createdAt).for('update');
      const available = round4(lots.reduce((a, l) => a + l.onHand, 0));
      if (available < line.qty) throw lineError('insufficient_stock', ctx.n, { available });
      let left = line.qty;
      for (const l of lots) {
        if (left <= 0) break;
        const take = round4(Math.min(left, l.onHand));
        await this.change(ctx, wh, v.id, -take, out, { lotId: l.id, unitCost: l.unitCost });
        if (to) await this.change(ctx, to, v.id, take, 'transfer_in', { lotId: l.id, unitCost: l.unitCost });
        left = round4(left - take);
      }
      return;
    }
    await this.change(ctx, wh, v.id, -line.qty, out, {});
    if (to) await this.change(ctx, to, v.id, line.qty, 'transfer_in', {});
  }

  /** Customer return: goods come back into the lots / serial numbers this order shipped. */
  private async giveBack(ctx: Ctx, wh: Warehouse, v: VariantInfo, line: Line, orderId: string) {
    const tx = this.db.tx;
    const ofOrder = and(eq(stockDocuments.orderId, orderId), eq(stockMovements.variantId, v.id));
    if (v.tracking === 'serial') {
      const serials = this.serialsOf(line, ctx.n);
      if (serials.length !== line.qty) throw lineError('serials_count', ctx.n);
      for (const serial of serials) {
        const [s] = await tx.select().from(serialNumbers).where(and(eq(serialNumbers.variantId, v.id), sql`lower(${serialNumbers.serial}) = ${serial.toLowerCase()}`)).for('update');
        const [shipped] = s ? await tx.select({ id: stockMovements.id }).from(stockMovements).innerJoin(stockDocuments, eq(stockDocuments.id, stockMovements.documentId))
          .where(and(ofOrder, eq(stockMovements.serialId, s.id), eq(stockMovements.reason, 'sale'))).limit(1) : [];
        if (!s || s.status !== 'sold' || !shipped) throw lineError('serial_not_sold', ctx.n, { serial });
        await this.change(ctx, wh, v.id, 1, 'return', { serialId: s.id, unitCost: s.unitCost });
        await tx.update(serialNumbers).set({ status: 'in_stock', warehouseId: wh.id }).where(eq(serialNumbers.id, s.id));
      }
      return;
    }
    if (v.tracking === 'lot') {
      // what this order shipped from each lot and has not got back yet
      const rows = await tx.select({ lotId: stockMovements.lotId, net: sql<string>`sum(${stockMovements.qty})`, unitCost: inventoryLots.unitCost })
        .from(stockMovements).innerJoin(stockDocuments, eq(stockDocuments.id, stockMovements.documentId)).innerJoin(inventoryLots, eq(inventoryLots.id, stockMovements.lotId))
        .where(and(ofOrder, inArray(stockMovements.reason, ['sale', 'return']))).groupBy(stockMovements.lotId, inventoryLots.unitCost, inventoryLots.expiresOn)
        .orderBy(sql`${inventoryLots.expiresOn} desc nulls first`);
      let left = line.qty;
      for (const r of rows) {
        const out = round4(-Number(r.net));
        if (left <= 0 || out <= 0) continue;
        const take = round4(Math.min(left, out));
        await this.change(ctx, wh, v.id, take, 'return', { lotId: r.lotId, unitCost: r.unitCost });
        left = round4(left - take);
      }
      if (left > 0) throw lineError('return_exceeds_shipped', ctx.n);
      return;
    }
    await this.change(ctx, wh, v.id, line.qty, 'return', {});
  }

  /** Changes the reserved quantity of a variant in a warehouse (orders reserve goods when confirmed). */
  async reserve(warehouseId: string, variantId: string, qty: number) {
    const me = currentMember();
    await this.db.tx.insert(stockLevels).values({ tenantId: me.tenantId, warehouseId, variantId, reserved: Math.max(0, qty) })
      .onConflictDoUpdate({ target: [stockLevels.tenantId, stockLevels.warehouseId, stockLevels.variantId], set: { reserved: sql`greatest(0, ${stockLevels.reserved} + ${qty})` } });
  }

  /** On hand and reserved, locked for the rest of the transaction. */
  async levelFor(warehouseId: string, variantId: string) {
    const [l] = await this.db.tx.select({ onHand: stockLevels.onHand, reserved: stockLevels.reserved }).from(stockLevels)
      .where(and(eq(stockLevels.warehouseId, warehouseId), eq(stockLevels.variantId, variantId))).for('update');
    return l ?? { onHand: 0, reserved: 0 };
  }

  /** Stock count: sets the counted quantity (of a lot for lot goods). */
  private async count(ctx: Ctx, wh: Warehouse, v: VariantInfo, line: Line) {
    const tx = this.db.tx;
    if (v.tracking === 'lot') {
      if (!line.lotId) throw lineError('lot_required', ctx.n);
      const [lot] = await tx.select().from(inventoryLots).where(and(eq(inventoryLots.id, line.lotId), eq(inventoryLots.variantId, v.id)));
      if (!lot) throw lineError('lot_not_found', ctx.n);
      const [cur] = await tx.select({ onHand: stockLotLevels.onHand }).from(stockLotLevels)
        .where(and(eq(stockLotLevels.warehouseId, wh.id), eq(stockLotLevels.lotId, lot.id))).for('update');
      const delta = round4(line.qty - (cur?.onHand ?? 0));
      if (delta) await this.change(ctx, wh, v.id, delta, 'count', { lotId: lot.id, unitCost: lot.unitCost });
      return;
    }
    const [cur] = await tx.select({ onHand: stockLevels.onHand }).from(stockLevels)
      .where(and(eq(stockLevels.warehouseId, wh.id), eq(stockLevels.variantId, v.id))).for('update');
    const delta = round4(line.qty - (cur?.onHand ?? 0));
    if (delta) await this.change(ctx, wh, v.id, delta, 'count', {});
  }

  /** One movement plus the matching change of stock levels; refuses negative stock unless the warehouse allows it. */
  private async change(ctx: Ctx, wh: Warehouse, variantId: string, qty: number, reason: Reason,
    o: { lotId?: string | null; serialId?: string | null; unitCost?: number | null; strict?: boolean }) {
    const tx = this.db.tx;
    const me = currentMember();
    const [lvl] = await tx.insert(stockLevels).values({ tenantId: me.tenantId, warehouseId: wh.id, variantId, onHand: qty })
      .onConflictDoUpdate({ target: [stockLevels.tenantId, stockLevels.warehouseId, stockLevels.variantId], set: { onHand: sql`${stockLevels.onHand} + ${qty}` } })
      .returning({ onHand: stockLevels.onHand });
    const tracked = !!(o.lotId || o.serialId);
    if (qty < 0 && lvl!.onHand < 0 && (tracked || o.strict || !wh.allowNegativeStock)) throw lineError('insufficient_stock', ctx.n, { available: round4(lvl!.onHand - qty) });
    if (o.lotId) {
      const [ll] = await tx.select({ onHand: stockLotLevels.onHand }).from(stockLotLevels).where(and(eq(stockLotLevels.warehouseId, wh.id), eq(stockLotLevels.lotId, o.lotId))).for('update');
      if ((ll?.onHand ?? 0) + qty < 0) throw lineError('insufficient_stock', ctx.n, { available: ll?.onHand ?? 0 });
      // the row exists when stock goes out; an insert of a negative row would fail its check before the conflict is seen
      if (qty < 0) await tx.update(stockLotLevels).set({ onHand: sql`${stockLotLevels.onHand} + ${qty}` }).where(and(eq(stockLotLevels.warehouseId, wh.id), eq(stockLotLevels.lotId, o.lotId)));
      else await tx.insert(stockLotLevels).values({ tenantId: me.tenantId, warehouseId: wh.id, variantId, lotId: o.lotId, onHand: qty })
        .onConflictDoUpdate({ target: [stockLotLevels.tenantId, stockLotLevels.warehouseId, stockLotLevels.lotId], set: { onHand: sql`${stockLotLevels.onHand} + ${qty}` } });
    }
    await tx.insert(stockMovements).values({
      tenantId: me.tenantId, warehouseId: wh.id, variantId, qty, reason, lotId: o.lotId ?? null, serialId: o.serialId ?? null,
      unitCost: o.unitCost ?? null, documentId: ctx.doc.id, lineId: ctx.lineId, createdBy: me.id,
    });
  }

  private serialsOf(line: Line, n: number) {
    const list = (line.serials ?? []).map((s) => s.trim()).filter(Boolean);
    if (!list.length) throw lineError('serials_required', n);
    if (new Set(list.map((s) => s.toLowerCase())).size !== list.length) throw lineError('serial_duplicate', n);
    return list;
  }

  private async activeWarehouse(id: string) {
    const w = await this.warehouse(id);
    if (!w.isActive) throw Errors.badRequest('warehouse_inactive');
    return w;
  }

  private async variants(ids: string[]) {
    const rows = await this.db.tx.select({
      id: productVariants.id, sku: productVariants.sku, name: productVariants.name, productId: products.id, productName: products.name, kind: products.kind,
      tracking: products.tracking, shelfLifeDays: products.shelfLifeDays, isFractional: units.isFractional,
    }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).innerJoin(units, eq(units.id, products.unitId))
      .where(and(inArray(productVariants.id, [...new Set(ids)]), isNull(productVariants.deletedAt), isNull(products.deletedAt)));
    const map = new Map<string, VariantInfo>(rows.map((r) => [r.id, r]));
    ids.forEach((id, i) => { if (!map.has(id)) throw lineError('variant_not_found', i + 1); });
    return map;
  }
}

type Ctx = { doc: typeof stockDocuments.$inferSelect; lineId: string; n: number };

function addDays(isoDate: string, days: number) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
