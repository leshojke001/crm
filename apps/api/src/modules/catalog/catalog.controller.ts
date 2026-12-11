import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  createCategorySchema, createProductSchema, createStockDocumentSchema, createUnitSchema, createWarehouseSchema, movementListQuerySchema,
  productListQuerySchema, stockDocumentListQuerySchema, stockLevelPatchSchema, updateCategorySchema, updateProductSchema, updateUnitSchema,
  updateWarehouseSchema, uuidSchema,
} from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { CatalogService } from './catalog.service';
import { InventoryService } from './inventory.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

@Controller()
export class CatalogController {
  constructor(private readonly catalog: CatalogService, private readonly inventory: InventoryService) {}

  // ---------------------------------------------------------------- units & categories
  @Get('units') @RequirePermissions('catalog.product.read')
  units() { return this.catalog.listUnits(); }

  @Post('units') @RequirePermissions('catalog.product.manage')
  createUnit(@Body(new ZodPipe(createUnitSchema)) b: O<typeof createUnitSchema>) { return this.catalog.createUnit(b); }

  @Patch('units/:id') @RequirePermissions('catalog.product.manage')
  updateUnit(@Param('id', Id) id: string, @Body(new ZodPipe(updateUnitSchema)) b: O<typeof updateUnitSchema>) { return this.catalog.updateUnit(id, b); }

  @Delete('units/:id') @RequirePermissions('catalog.product.manage') @HttpCode(204)
  async removeUnit(@Param('id', Id) id: string) { await this.catalog.removeUnit(id); }

  @Get('product-categories') @RequirePermissions('catalog.product.read')
  categories() { return this.catalog.listCategories(); }

  @Post('product-categories') @RequirePermissions('catalog.product.manage')
  createCategory(@Body(new ZodPipe(createCategorySchema)) b: O<typeof createCategorySchema>) { return this.catalog.createCategory(b); }

  @Patch('product-categories/:id') @RequirePermissions('catalog.product.manage')
  updateCategory(@Param('id', Id) id: string, @Body(new ZodPipe(updateCategorySchema)) b: O<typeof updateCategorySchema>) { return this.catalog.updateCategory(id, b); }

  @Delete('product-categories/:id') @RequirePermissions('catalog.product.manage') @HttpCode(204)
  async removeCategory(@Param('id', Id) id: string) { await this.catalog.removeCategory(id); }

  // ---------------------------------------------------------------- products
  @Get('products') @RequirePermissions('catalog.product.read')
  list(@Query(new ZodPipe(productListQuerySchema)) q: O<typeof productListQuerySchema>) { return this.catalog.list(q); }

  @Post('products') @RequirePermissions('catalog.product.manage')
  create(@Body(new ZodPipe(createProductSchema)) b: O<typeof createProductSchema>) { return this.catalog.create(b); }

  @Get('products/:id') @RequirePermissions('catalog.product.read')
  get(@Param('id', Id) id: string) { return this.catalog.get(id); }

  @Patch('products/:id') @RequirePermissions('catalog.product.manage')
  update(@Param('id', Id) id: string, @Body(new ZodPipe(updateProductSchema)) b: O<typeof updateProductSchema>) { return this.catalog.update(id, b); }

  @Delete('products/:id') @RequirePermissions('catalog.product.manage') @HttpCode(204)
  async remove(@Param('id', Id) id: string) { await this.catalog.remove(id); }

  @Get('products/:id/stock') @RequirePermissions('inventory.stock.read')
  stock(@Param('id', Id) id: string) { return this.inventory.productStock(id); }

  // ---------------------------------------------------------------- warehouses & stock
  @Get('warehouses') @RequirePermissions('inventory.stock.read')
  warehouses() { return this.inventory.listWarehouses(); }

  @Post('warehouses') @RequirePermissions('inventory.warehouse.manage')
  createWarehouse(@Body(new ZodPipe(createWarehouseSchema)) b: O<typeof createWarehouseSchema>) { return this.inventory.createWarehouse(b); }

  @Patch('warehouses/:id') @RequirePermissions('inventory.warehouse.manage')
  updateWarehouse(@Param('id', Id) id: string, @Body(new ZodPipe(updateWarehouseSchema)) b: O<typeof updateWarehouseSchema>) { return this.inventory.updateWarehouse(id, b); }

  @Patch('stock-levels/:warehouseId/:variantId') @RequirePermissions('inventory.warehouse.manage')
  setMin(@Param('warehouseId', Id) w: string, @Param('variantId', Id) v: string, @Body(new ZodPipe(stockLevelPatchSchema)) b: O<typeof stockLevelPatchSchema>) {
    return this.inventory.setMinQty(w, v, b.minQty);
  }

  @Get('stock-movements') @RequirePermissions('inventory.stock.read')
  movements(@Query(new ZodPipe(movementListQuerySchema)) q: O<typeof movementListQuerySchema>) { return this.inventory.movements(q); }

  @Get('stock-documents') @RequirePermissions('inventory.stock.read')
  documents(@Query(new ZodPipe(stockDocumentListQuerySchema)) q: O<typeof stockDocumentListQuerySchema>) { return this.inventory.listDocuments(q); }

  @Post('stock-documents') @RequirePermissions('inventory.document.post')
  post(@Body(new ZodPipe(createStockDocumentSchema)) b: O<typeof createStockDocumentSchema>) { return this.inventory.post(b); }

  @Get('stock-documents/:id') @RequirePermissions('inventory.stock.read')
  document(@Param('id', Id) id: string) { return this.inventory.getDocument(id); }

  @Post('stock-documents/:id/cancel') @RequirePermissions('inventory.document.cancel') @HttpCode(200)
  cancel(@Param('id', Id) id: string) { return this.inventory.cancel(id); }
}
