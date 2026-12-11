import { Module } from '@nestjs/common';
import { FinanceController } from './finance.controller';
import { FinanceService } from './finance.service';
import { ReceivablesService } from './receivables.service';

@Module({
  controllers: [FinanceController],
  providers: [FinanceService, ReceivablesService],
  exports: [FinanceService, ReceivablesService],
})
export class FinanceModule {}
