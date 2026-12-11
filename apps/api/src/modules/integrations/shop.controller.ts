import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { z } from 'zod';
import { INTEGRATION_KEY_HEADER, shopFeedQuerySchema, shopOrderSchema } from '@crm/shared';
import { ManualTransaction, Public } from '../../common/decorators';
import { Errors } from '../../common/errors';
import { requestContext } from '../../common/request-context';
import { ZodPipe } from '../../common/zod.pipe';
import { DatabaseService } from '../../db/database.service';
import { AccessService } from '../roles/access.service';
import { IntegrationsService } from './integrations.service';

type O<T extends z.ZodType> = z.output<T>;
type Shop = NonNullable<Awaited<ReturnType<IntegrationsService['forShop']>>>;

/**
 * Endpoints called by the shop's andQ extension, authenticated with the integration's API key
 * (header X-Api-Key). Each request runs in the key's organization on behalf of the responsible member.
 */
@Controller('shop')
@Public()
@ManualTransaction()
@Throttle({ default: { ttl: 60_000, limit: 120 } })
export class ShopController {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService, private readonly integrations: IntegrationsService) {}

  /** Connection check from the extension's settings page. */
  @Get('ping')
  ping(@Req() req: Request) { return this.run(req, (i) => this.integrations.ping(i)); }

  @Get('feed')
  feed(@Req() req: Request, @Query(new ZodPipe(shopFeedQuerySchema)) q: O<typeof shopFeedQuerySchema>) {
    return this.run(req, (i) => this.integrations.feed(i, q));
  }

  @Post('orders') @HttpCode(200)
  order(@Req() req: Request, @Body(new ZodPipe(shopOrderSchema)) b: O<typeof shopOrderSchema>) {
    return this.run(req, (i) => this.integrations.pushOrder(i, b), true);
  }

  private async run<T>(req: Request, fn: (i: Shop['i']) => Promise<T> | T, recordErrors = false): Promise<T> {
    const found = await this.db.transaction({ tenantId: null }, () => this.integrations.byKey(req.header(INTEGRATION_KEY_HEADER)?.trim()));
    if (!found) throw Errors.unauthorized('api_key_invalid');
    const ctxt = { tenantId: found.tenantId };
    try {
      return await this.db.transaction(ctxt, async () => {
        const shop = await this.integrations.forShop(found.integrationId);
        if (!shop) throw Errors.unauthorized('api_key_invalid');
        if (!shop.i.isActive) throw Errors.forbidden('integration_disabled');
        await this.db.setContext(this.db.tx, { tenantId: found.tenantId, userId: shop.userId });
        const member = await this.access.loadMember(shop.userId, found.tenantId);
        if (!member) throw Errors.forbidden('integration_member_inactive');
        if (!member.features.has('shop')) throw Errors.forbidden('feature_not_in_plan');
        if (member.tenantStatus === 'suspended' && req.method !== 'GET') throw Errors.forbidden('organization_suspended');
        const ctx = requestContext.getStore();
        if (ctx) ctx.member = member;
        return fn(shop.i);
      });
    } catch (err) {
      if (recordErrors) await this.db.transaction(ctxt, () => this.integrations.recordError(found.integrationId, err)).catch(() => undefined);
      throw err;
    }
  }
}
