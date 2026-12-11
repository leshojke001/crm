import { Global, Module } from '@nestjs/common';
import { BillingService } from './billing.service';
import { BillingController, PlatformController } from './platform.controller';
import { PlatformAdminService } from './platform-admin.service';
import { PlatformService } from './platform.service';

@Global()
@Module({
  controllers: [PlatformController, BillingController],
  providers: [PlatformAdminService, PlatformService, BillingService],
  exports: [PlatformAdminService, BillingService],
})
export class PlatformModule {}
