import { Global, Module } from '@nestjs/common';
import { BillingService } from './billing.service';
import { BillingController, PlatformController } from './platform.controller';
import { PlatformAdminService } from './platform-admin.service';
import { PlatformService } from './platform.service';
import { SubscriptionInvoicesService } from './subscription-invoices.service';
import { BalanceService } from './balance.service';

@Global()
@Module({
  controllers: [PlatformController, BillingController],
  providers: [PlatformAdminService, PlatformService, BillingService, SubscriptionInvoicesService, BalanceService],
  exports: [PlatformAdminService, BillingService, BalanceService],
})
export class PlatformModule {}
