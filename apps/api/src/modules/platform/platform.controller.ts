import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { balanceAdjustmentSchema, billingInvoiceQuerySchema, overdraftSchema, requestTopupSchema, createPlanSchema, payBillingInvoiceSchema, platformSettingsSchema, platformTenantQuerySchema, requestBillingInvoiceSchema, setSubscriptionSchema, tenantStatusSchema, updatePlanSchema, uuidSchema } from '@crm/shared';
import { AllowWhenSuspended, PlatformAdmin, RequirePermissions } from '../../common/decorators';
import { currentAuth, currentMember } from '../../common/request-context';
import { ZodPipe } from '../../common/zod.pipe';
import { BillingService } from './billing.service';
import { PlatformService } from './platform.service';
import { SubscriptionInvoicesService } from './subscription-invoices.service';
import { BalanceService } from './balance.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

/** Platform owner's panel (users flagged as platform admins only). */
@Controller('platform')
@PlatformAdmin()
export class PlatformController {
  constructor(private readonly platform: PlatformService, private readonly invoices: SubscriptionInvoicesService, private readonly balances: BalanceService) {}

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

  @Patch('organizations/:id')
  async setStatus(@Param('id', Id) id: string, @Body(new ZodPipe(tenantStatusSchema)) body: O<typeof tenantStatusSchema>) {
    await this.invoices.setTenantStatus(id, body.status);
    return { ok: true };
  }

  @Post('organizations/:id/invoices')
  issue(@Param('id', Id) id: string, @Body(new ZodPipe(requestBillingInvoiceSchema)) body: O<typeof requestBillingInvoiceSchema>) {
    return this.invoices.issue(id, body, currentAuth().userId, true);
  }

  @Get('organizations/:id/balance')
  balance(@Param('id', Id) id: string) { return this.balances.of(id); }

  @Post('organizations/:id/balance/adjustments')
  adjust(@Param('id', Id) id: string, @Body(new ZodPipe(balanceAdjustmentSchema)) body: O<typeof balanceAdjustmentSchema>) {
    return this.balances.adjust(id, body.amount, body.description, currentAuth().userId);
  }

  @Put('organizations/:id/balance/overdraft')
  overdraft(@Param('id', Id) id: string, @Body(new ZodPipe(overdraftSchema)) body: O<typeof overdraftSchema>) {
    return this.balances.setOverdraft(id, body.overdraftLimit);
  }

  @Post('organizations/:id/topups')
  topup(@Param('id', Id) id: string, @Body(new ZodPipe(requestTopupSchema)) body: O<typeof requestTopupSchema>) {
    return this.invoices.issueTopup(id, body.amount, currentAuth().userId, true);
  }

  @Get('invoices')
  listInvoices(@Query(new ZodPipe(billingInvoiceQuerySchema)) q: O<typeof billingInvoiceQuerySchema>) { return this.invoices.list(q); }

  @Get('invoices/:id')
  invoice(@Param('id', Id) id: string) { return this.invoices.get(id); }

  @Post('invoices/:id/pay') @HttpCode(200)
  pay(@Param('id', Id) id: string, @Body(new ZodPipe(payBillingInvoiceSchema)) body: O<typeof payBillingInvoiceSchema>) {
    return this.invoices.pay(id, body, currentAuth().userId);
  }

  @Post('invoices/:id/cancel') @HttpCode(200)
  cancelInvoice(@Param('id', Id) id: string) { return this.invoices.cancel(id); }

  /** Runs the overdue check now (it also runs hourly). */
  @Post('billing/check') @HttpCode(200)
  check() { return this.invoices.checkOverdue(true); }

  @Get('settings')
  settings() { return this.invoices.settings(); }

  @Put('settings')
  saveSettings(@Body(new ZodPipe(platformSettingsSchema)) body: O<typeof platformSettingsSchema>) { return this.invoices.saveSettings(body); }

  @Get('log')
  log(@Query('organizationId') organizationId?: string) {
    return this.platform.log(organizationId && uuidSchema.safeParse(organizationId).success ? organizationId : undefined);
  }
}

/** The organization's own plan, limits and the plans it can move to. */
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService, private readonly invoices: SubscriptionInvoicesService, private readonly balances: BalanceService) {}

  /** Prepaid balance for paid services, its prices and history. */
  @Get('balance')
  @RequirePermissions('org.settings.read')
  balance() { return this.balances.of(currentMember().tenantId); }

  /** An invoice to top up the balance. */
  @Post('topups')
  @RequirePermissions('org.settings.update')
  @AllowWhenSuspended()
  topup(@Body(new ZodPipe(requestTopupSchema)) body: O<typeof requestTopupSchema>) {
    return this.invoices.issueTopup(currentMember().tenantId, body.amount, currentAuth().userId, false);
  }

  @Get()
  @RequirePermissions('org.settings.read')
  async overview() {
    const tenantId = currentMember().tenantId;
    return { ...(await this.billing.overview(tenantId)), invoices: await this.invoices.listForTenant(tenantId), status: currentMember().tenantStatus };
  }

  /** An invoice for a plan and period, to pay by bank transfer. */
  @Post('invoices')
  @RequirePermissions('org.settings.update')
  @AllowWhenSuspended()
  issue(@Body(new ZodPipe(requestBillingInvoiceSchema)) body: O<typeof requestBillingInvoiceSchema>) {
    return this.invoices.issue(currentMember().tenantId, body, currentAuth().userId, false);
  }

  @Get('invoices/:id')
  @RequirePermissions('org.settings.read')
  invoice(@Param('id', Id) id: string) { return this.invoices.get(id, currentMember().tenantId); }

  @Post('invoices/:id/cancel') @HttpCode(200)
  @RequirePermissions('org.settings.update')
  @AllowWhenSuspended()
  cancel(@Param('id', Id) id: string) { return this.invoices.cancel(id, currentMember().tenantId); }
}
