import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { createWebhookSchema, updateWebhookSchema, uuidSchema, WEBHOOK_EVENTS, webhookDeliveriesQuerySchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { WebhooksService } from './webhooks.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

/** Webhook endpoints of the organization. */
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  /** The events one can subscribe to. */
  @Get('events') @RequirePermissions('integration.webhook.manage')
  events() { return WEBHOOK_EVENTS; }

  @Get() @RequirePermissions('integration.webhook.manage')
  list() { return this.webhooks.list(); }

  @Get(':id') @RequirePermissions('integration.webhook.manage')
  get(@Param('id', Id) id: string) { return this.webhooks.get(id); }

  @Post() @RequirePermissions('integration.webhook.manage')
  create(@Body(new ZodPipe(createWebhookSchema)) b: O<typeof createWebhookSchema>) { return this.webhooks.create(b); }

  @Patch(':id') @RequirePermissions('integration.webhook.manage')
  update(@Param('id', Id) id: string, @Body(new ZodPipe(updateWebhookSchema)) b: O<typeof updateWebhookSchema>) { return this.webhooks.update(id, b); }

  @Post(':id/secret') @RequirePermissions('integration.webhook.manage') @HttpCode(200)
  rotate(@Param('id', Id) id: string) { return this.webhooks.rotateSecret(id); }

  @Post(':id/test') @RequirePermissions('integration.webhook.manage') @HttpCode(200)
  test(@Param('id', Id) id: string) { return this.webhooks.test(id); }

  @Get(':id/deliveries') @RequirePermissions('integration.webhook.manage')
  deliveries(@Param('id', Id) id: string, @Query(new ZodPipe(webhookDeliveriesQuerySchema)) q: O<typeof webhookDeliveriesQuerySchema>) { return this.webhooks.deliveries(id, q); }

  @Post('deliveries/:deliveryId/retry') @RequirePermissions('integration.webhook.manage') @HttpCode(200)
  retry(@Param('deliveryId', Id) id: string) { return this.webhooks.retry(id); }

  @Delete(':id') @RequirePermissions('integration.webhook.manage') @HttpCode(204)
  async remove(@Param('id', Id) id: string) { await this.webhooks.remove(id); }
}
