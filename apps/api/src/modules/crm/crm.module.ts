import { Module } from '@nestjs/common';
import { CompaniesService } from './companies.service';
import { ContactsService } from './contacts.service';
import { CrmController } from './crm.controller';
import { CustomFieldsService } from './custom-fields.service';
import { TagsService } from './tags.service';
import { TimelineService } from './timeline.service';

@Module({
  controllers: [CrmController],
  providers: [CompaniesService, ContactsService, CustomFieldsService, TagsService, TimelineService],
})
export class CrmModule {}
