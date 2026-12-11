import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { PaymentCallbacksController, PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

@Module({
  imports: [FinanceModule],
  controllers: [PaymentsController, PaymentCallbacksController],
  providers: [PaymentsService],
})
export class PaymentsModule {}
