import { Module } from '@nestjs/common';
import { AccountingController } from './accounting.controller';
import { AccountingService } from './accounting.service';
import { PostingService } from './posting.service';
import { VatService } from './vat.service';

@Module({
  controllers: [AccountingController],
  providers: [AccountingService, PostingService, VatService],
  exports: [AccountingService],
})
export class AccountingModule {}
