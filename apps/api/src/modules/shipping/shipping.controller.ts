import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { z as zod } from 'zod';
import { CARRIERS, carrierSchema, createShipmentSchema, uuidSchema, type PermissionCode } from '@crm/shared';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { ShippingService } from './shipping.service';

const Id = new ZodPipe(uuidSchema);
const Kind = new ZodPipe(zod.enum(CARRIERS));
const search = zod.object({ q: zod.string().trim().max(100).default('') });
const warehouseSearch = search.extend({ cityRef: zod.string().trim().min(1).max(64) });
type O<T extends z.ZodType> = z.output<T>;
const anyOf = (...codes: PermissionCode[]) => {
  if (!codes.some((c) => currentMember().permissions.has(c))) throw Errors.forbidden('permission_denied');
};

/** Delivery service accounts, address lookup and delivery notes (ТТН) of orders. */
@Controller()
export class ShippingController {
  constructor(private readonly shipping: ShippingService) {}

  @Get('shipping-carriers') @RequirePermissions('integration.carrier.manage')
  carriers() { return this.shipping.carriers(); }

  @Put('shipping-carriers') @RequirePermissions('integration.carrier.manage')
  save(@Body(new ZodPipe(carrierSchema)) b: O<typeof carrierSchema>) { return this.shipping.saveCarrier(b); }

  @Delete('shipping-carriers/:kind') @RequirePermissions('integration.carrier.manage') @HttpCode(204)
  async remove(@Param('kind', Kind) kind: O<typeof Kind.schema>) { await this.shipping.removeCarrier(kind); }

  @Get('shipping-carriers/novaposhta/senders') @RequirePermissions('integration.carrier.manage')
  senders() { return this.shipping.senders(); }

  /** Carriers ready to make delivery notes (no secrets). */
  @Get('shipping-carriers/available') @RequirePermissions('sales.order.read')
  available() { return this.shipping.available(); }

  @Get('shipping/novaposhta/cities')
  cities(@Query(new ZodPipe(search)) q: O<typeof search>) { anyOf('sales.order.ship', 'integration.carrier.manage'); return this.shipping.cities(q.q); }

  @Get('shipping/novaposhta/warehouses')
  warehouses(@Query(new ZodPipe(warehouseSearch)) q: O<typeof warehouseSearch>) { anyOf('sales.order.ship', 'integration.carrier.manage'); return this.shipping.warehouses(q.cityRef, q.q); }

  @Get('orders/:id/shipments') @RequirePermissions('sales.order.read')
  list(@Param('id', Id) id: string) { return this.shipping.listForOrder(id); }

  @Post('orders/:id/shipments') @RequirePermissions('sales.order.ship')
  create(@Param('id', Id) id: string, @Body(new ZodPipe(createShipmentSchema)) b: O<typeof createShipmentSchema>) { return this.shipping.create(id, b); }

  @Get('shipments/:id') @RequirePermissions('sales.order.read')
  get(@Param('id', Id) id: string) { return this.shipping.get(id); }

  @Post('shipments/:id/refresh') @RequirePermissions('sales.order.read')
  refresh(@Param('id', Id) id: string) { return this.shipping.refresh(id); }

  @Post('shipments/:id/cancel') @RequirePermissions('sales.order.ship')
  cancel(@Param('id', Id) id: string) { return this.shipping.cancel(id); }
}
