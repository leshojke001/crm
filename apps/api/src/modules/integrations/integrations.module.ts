import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { ShopController } from './shop.controller';

@Module({
  imports: [OrdersModule],
  controllers: [IntegrationsController, ShopController],
  providers: [IntegrationsService],
})
export class IntegrationsModule {}
