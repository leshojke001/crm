import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import { createPriceListSchema, priceListItemsSchema, priceQuoteSchema, updatePriceListSchema, uuidSchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { PricingService } from './pricing.service';
import { DatabaseService } from '../../db/database.service';
import { resolveContract } from '../contracts/terms';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

@Controller()
export class PricingController {
  constructor(private readonly pricing: PricingService, private readonly db: DatabaseService) {}

  @Get('price-lists') @RequirePermissions('catalog.product.read')
  list() { return this.pricing.list(); }

  @Get('price-lists/:id') @RequirePermissions('catalog.product.read')
  get(@Param('id', Id) id: string) { return this.pricing.get(id); }

  @Post('price-lists') @RequirePermissions('catalog.pricelist.manage')
  create(@Body(new ZodPipe(createPriceListSchema)) b: O<typeof createPriceListSchema>) { return this.pricing.create(b); }

  @Patch('price-lists/:id') @RequirePermissions('catalog.pricelist.manage')
  update(@Param('id', Id) id: string, @Body(new ZodPipe(updatePriceListSchema)) b: O<typeof updatePriceListSchema>) { return this.pricing.update(id, b); }

  @Delete('price-lists/:id') @RequirePermissions('catalog.pricelist.manage') @HttpCode(204)
  async remove(@Param('id', Id) id: string) { await this.pricing.remove(id); }

  /** Replaces all prices of the list. */
  @Put('price-lists/:id/items') @RequirePermissions('catalog.pricelist.manage')
  setItems(@Param('id', Id) id: string, @Body(new ZodPipe(priceListItemsSchema)) b: O<typeof priceListItemsSchema>) { return this.pricing.setItems(id, b); }

  /** Prices a company would get for these lines (the order and invoice forms prefill with it). */
  @Post('prices/quote') @RequirePermissions('catalog.product.read') @HttpCode(200)
  async quote(@Body(new ZodPipe(priceQuoteSchema)) b: O<typeof priceQuoteSchema>) {
    const contract = b.contractId === undefined ? undefined : await resolveContract(this.db, b.companyId, b.contractId);
    return this.pricing.quote(b.companyId, b.currency, b.items, true, contract);
  }
}
