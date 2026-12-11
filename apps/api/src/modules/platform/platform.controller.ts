import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { createPlanSchema, platformTenantQuerySchema, setSubscriptionSchema, updatePlanSchema, uuidSchema } from '@crm/shared';
import { PlatformAdmin, RequirePermissions } from '../../common/decorators';
import { currentMember } from '../../common/request-context';
import { ZodPipe } from '../../common/zod.pipe';
import { BillingService } from './billing.service';
import { PlatformService } from './platform.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

/** Platform owner's panel (users flagged as platform admins only). */
@Controller('platform')
@PlatformAdmin()
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get('plans')
  plans() { return this.platform.listPlans(); }

  @Post('plans')
  createPlan(@Body(new ZodPipe(createPlanSchema)) body: O<typeof createPlanSchema>) { return this.platform.createPlan(body); }

  @Patch('plans/:id')
  updatePlan(@Param('id', Id) id: string, @Body(new ZodPipe(updatePlanSchema)) body: O<typeof updatePlanSchema>) { return this.platform.updatePlan(id, body); }

  @Delete('plans/:id') @HttpCode(204)
  deletePlan(@Param('id', Id) id: string) { return this.platform.deletePlan(id); }

  @Get('organizations')
  tenants(@Query(new ZodPipe(platformTenantQuerySchema)) q: O<typeof platformTenantQuerySchema>) { return this.platform.listTenants(q); }

  @Put('organizations/:id/subscription')
  setSubscription(@Param('id', Id) id: string, @Body(new ZodPipe(setSubscriptionSchema)) body: O<typeof setSubscriptionSchema>) {
    return this.platform.setSubscription(id, body);
  }

  @Delete('organizations/:id/subscription') @HttpCode(204)
  removeSubscription(@Param('id', Id) id: string) { return this.platform.removeSubscription(id); }

  @Get('log')
  log(@Query('organizationId') organizationId?: string) {
    return this.platform.log(organizationId && uuidSchema.safeParse(organizationId).success ? organizationId : undefined);
  }
}

/** The organization's own plan, limits and the plans it can move to. */
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  @RequirePermissions('org.settings.read')
  overview() { return this.billing.overview(currentMember().tenantId); }
}
