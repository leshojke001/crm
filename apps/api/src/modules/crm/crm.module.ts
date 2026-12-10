import { Module } from '@nestjs/common';
import { CompaniesService } from './companies.service';
import { ContactsService } from './contacts.service';
import { CrmController } from './crm.controller';
import { CustomFieldsService } from './custom-fields.service';
import { TagsService } from './tags.service';
import { TimelineService } from './timeline.service';
import { DealsService } from './deals.service';
import { PipelinesService } from './pipelines.service';
import { SalesController } from './sales.controller';
import { TasksService } from './tasks.service';

@Module({
  controllers: [CrmController, SalesController],
  providers: [CompaniesService, ContactsService, CustomFieldsService, TagsService, TimelineService, PipelinesService, DealsService, TasksService],
})
export class CrmModule {}
