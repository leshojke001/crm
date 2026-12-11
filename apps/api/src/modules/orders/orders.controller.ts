import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { createOrderSchema, createReturnSchema, orderCancelSchema, orderConfirmSchema, orderListQuerySchema, shipOrderSchema, updateOrderSchema, uuidSchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { OrdersService } from './orders.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get() @RequirePermissions('sales.order.read')
  list(@Query(new ZodPipe(orderListQuerySchema)) q: O<typeof orderListQuerySchema>) { return this.orders.list(q); }

  @Post() @RequirePermissions('sales.order.manage')
  create(@Body(new ZodPipe(createOrderSchema)) b: O<typeof createOrderSchema>) { return this.orders.create(b); }

  @Get(':id') @RequirePermissions('sales.order.read')
  get(@Param('id', Id) id: string) { return this.orders.get(id); }

  @Patch(':id') @RequirePermissions('sales.order.manage')
  update(@Param('id', Id) id: string, @Body(new ZodPipe(updateOrderSchema)) b: O<typeof updateOrderSchema>) { return this.orders.update(id, b); }

  @Post(':id/confirm') @RequirePermissions('sales.order.manage') @HttpCode(200)
  confirm(@Param('id', Id) id: string, @Body(new ZodPipe(orderConfirmSchema)) b: O<typeof orderConfirmSchema>) { return this.orders.confirm(id, b.override); }

  @Post(':id/ship') @RequirePermissions('sales.order.ship') @HttpCode(200)
  ship(@Param('id', Id) id: string, @Body(new ZodPipe(shipOrderSchema)) b: O<typeof shipOrderSchema>) { return this.orders.ship(id, b); }

  @Post(':id/complete') @RequirePermissions('sales.order.manage') @HttpCode(200)
  complete(@Param('id', Id) id: string) { return this.orders.complete(id); }

  @Post(':id/cancel') @RequirePermissions('sales.order.manage') @HttpCode(200)
  cancel(@Param('id', Id) id: string, @Body(new ZodPipe(orderCancelSchema)) b: O<typeof orderCancelSchema>) { return this.orders.cancel(id, b.reason); }

  @Post(':id/returns') @RequirePermissions('sales.return.manage')
  createReturn(@Param('id', Id) id: string, @Body(new ZodPipe(createReturnSchema)) b: O<typeof createReturnSchema>) { return this.orders.createReturn(id, b); }
}
