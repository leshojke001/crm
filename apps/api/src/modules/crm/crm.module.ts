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
import { ImportController } from './import.controller';
import { ImportService } from './import.service';

@Module({
  controllers: [CrmController, SalesController, ImportController],
  providers: [CompaniesService, ContactsService, CustomFieldsService, TagsService, TimelineService, PipelinesService, DealsService, TasksService, ImportService],
})
export class CrmModule {}
