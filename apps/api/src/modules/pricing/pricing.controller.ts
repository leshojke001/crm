import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  companyTermsSchema, createDiscountRuleSchema, createPriceListSchema, discountRuleListQuerySchema, priceListItemKeySchema, priceListItemsQuerySchema,
  priceListItemsSchema, priceSheetQuerySchema, resolvePricesSchema, updateDiscountRuleSchema, updatePriceListSchema, uuidSchema,
} from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { PricingService } from './pricing.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

@Controller()
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  // ---------------------------------------------------------------- price lists
  @Get('price-lists') @RequirePermissions('catalog.product.read')
  listPriceLists() { return this.pricing.listPriceLists(); }

  @Post('price-lists') @RequirePermissions('sales.pricing.manage')
  createPriceList(@Body(new ZodPipe(createPriceListSchema)) b: O<typeof createPriceListSchema>) { return this.pricing.createPriceList(b); }

  @Get('price-lists/:id') @RequirePermissions('catalog.product.read')
  getPriceList(@Param('id', Id) id: string) { return this.pricing.getPriceList(id); }

  @Patch('price-lists/:id') @RequirePermissions('sales.pricing.manage')
  updatePriceList(@Param('id', Id) id: string, @Body(new ZodPipe(updatePriceListSchema)) b: O<typeof updatePriceListSchema>) { return this.pricing.updatePriceList(id, b); }

  @Delete('price-lists/:id') @RequirePermissions('sales.pricing.manage') @HttpCode(204)
  async removePriceList(@Param('id', Id) id: string) { await this.pricing.removePriceList(id); }

  @Get('price-lists/:id/items') @RequirePermissions('catalog.product.read')
  listPriceListItems(@Param('id', Id) id: string, @Query(new ZodPipe(priceListItemsQuerySchema)) q: O<typeof priceListItemsQuerySchema>) { return this.pricing.listItems(id, q); }

  @Put('price-lists/:id/items') @RequirePermissions('sales.pricing.manage') @HttpCode(200)
  savePriceListItems(@Param('id', Id) id: string, @Body(new ZodPipe(priceListItemsSchema)) b: O<typeof priceListItemsSchema>) { return this.pricing.upsertItems(id, b); }

  @Delete('price-lists/:id/items') @RequirePermissions('sales.pricing.manage') @HttpCode(204)
  async removePriceListItem(@Param('id', Id) id: string, @Query(new ZodPipe(priceListItemKeySchema)) q: O<typeof priceListItemKeySchema>) {
    await this.pricing.removeItem(id, q.variantId, q.minQty);
  }

  // ---------------------------------------------------------------- discount rules
  @Get('discount-rules') @RequirePermissions('catalog.product.read')
  listDiscountRules(@Query(new ZodPipe(discountRuleListQuerySchema)) q: O<typeof discountRuleListQuerySchema>) { return this.pricing.listRules(q); }

  @Post('discount-rules') @RequirePermissions('sales.pricing.manage')
  createDiscountRule(@Body(new ZodPipe(createDiscountRuleSchema)) b: O<typeof createDiscountRuleSchema>) { return this.pricing.createRule(b); }

  @Patch('discount-rules/:id') @RequirePermissions('sales.pricing.manage')
  updateDiscountRule(@Param('id', Id) id: string, @Body(new ZodPipe(updateDiscountRuleSchema)) b: O<typeof updateDiscountRuleSchema>) { return this.pricing.updateRule(id, b); }

  @Delete('discount-rules/:id') @RequirePermissions('sales.pricing.manage') @HttpCode(204)
  async removeDiscountRule(@Param('id', Id) id: string) { await this.pricing.removeRule(id); }

  // ---------------------------------------------------------------- customer terms and prices
  @Get('companies/:id/terms') @RequirePermissions('crm.client.read', 'catalog.product.read')
  companyTerms(@Param('id', Id) id: string) { return this.pricing.companyTerms(id); }

  @Patch('companies/:id/terms') @RequirePermissions('crm.client.read', 'sales.pricing.manage')
  setCompanyTerms(@Param('id', Id) id: string, @Body(new ZodPipe(companyTermsSchema)) b: O<typeof companyTermsSchema>) { return this.pricing.setCompanyTerms(id, b); }

  @Post('pricing/resolve') @RequirePermissions('catalog.product.read') @HttpCode(200)
  resolvePrices(@Body(new ZodPipe(resolvePricesSchema)) b: O<typeof resolvePricesSchema>) { return this.pricing.resolve(b); }

  @Get('pricing/sheet') @RequirePermissions('catalog.product.read')
  priceSheet(@Query(new ZodPipe(priceSheetQuerySchema)) q: O<typeof priceSheetQuerySchema>) { return this.pricing.sheet(q); }
}
