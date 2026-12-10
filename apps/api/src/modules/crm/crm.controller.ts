import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  clientListQuerySchema, createActivitySchema, createCompanySchema, createContactSchema, createCustomFieldSchema, createNoteSchema,
  createTagSchema, CUSTOM_FIELD_ENTITIES, linkContactSchema, timelineQuerySchema, updateCompanySchema, updateContactSchema,
  updateCustomFieldSchema, updateLinkSchema, updateNoteSchema, updateTagSchema, uuidSchema,
} from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { CompaniesService } from './companies.service';
import { ContactsService } from './contacts.service';
import { CustomFieldsService } from './custom-fields.service';
import { TagsService } from './tags.service';
import { TimelineService } from './timeline.service';

const Id = new ZodPipe(uuidSchema);
const fieldListSchema = z.object({ entityType: z.enum(CUSTOM_FIELD_ENTITIES).optional() });
type O<T extends z.ZodType> = z.output<T>;

@Controller()
export class CrmController {
  constructor(
    private readonly companies: CompaniesService,
    private readonly contacts: ContactsService,
    private readonly tags: TagsService,
    private readonly fields: CustomFieldsService,
    private readonly timeline: TimelineService,
  ) {}

  // ---------------------------------------------------------------- companies
  @Get('companies') @RequirePermissions('crm.client.read')
  listCompanies(@Query(new ZodPipe(clientListQuerySchema)) q: O<typeof clientListQuerySchema>) { return this.companies.list(q); }

  @Post('companies') @RequirePermissions('crm.client.create')
  createCompany(@Body(new ZodPipe(createCompanySchema)) b: O<typeof createCompanySchema>) { return this.companies.create(b); }

  @Get('companies/:id') @RequirePermissions('crm.client.read')
  getCompany(@Param('id', Id) id: string) { return this.companies.get(id); }

  @Patch('companies/:id') @RequirePermissions('crm.client.update')
  updateCompany(@Param('id', Id) id: string, @Body(new ZodPipe(updateCompanySchema)) b: O<typeof updateCompanySchema>) { return this.companies.update(id, b); }

  @Delete('companies/:id') @RequirePermissions('crm.client.delete') @HttpCode(204)
  async removeCompany(@Param('id', Id) id: string) { await this.companies.remove(id); }

  @Post('companies/:id/contacts') @RequirePermissions('crm.client.update')
  link(@Param('id', Id) id: string, @Body(new ZodPipe(linkContactSchema)) b: O<typeof linkContactSchema>) { return this.companies.link(id, b); }

  @Patch('companies/:id/contacts/:contactId') @RequirePermissions('crm.client.update')
  updateLink(@Param('id', Id) id: string, @Param('contactId', Id) contactId: string, @Body(new ZodPipe(updateLinkSchema)) b: O<typeof updateLinkSchema>) {
    return this.companies.updateLink(id, contactId, b);
  }

  @Delete('companies/:id/contacts/:contactId') @RequirePermissions('crm.client.update') @HttpCode(204)
  async unlink(@Param('id', Id) id: string, @Param('contactId', Id) contactId: string) { await this.companies.unlink(id, contactId); }

  // ---------------------------------------------------------------- contacts
  @Get('contacts') @RequirePermissions('crm.client.read')
  listContacts(@Query(new ZodPipe(clientListQuerySchema)) q: O<typeof clientListQuerySchema>) { return this.contacts.list(q); }

  @Post('contacts') @RequirePermissions('crm.client.create')
  createContact(@Body(new ZodPipe(createContactSchema)) b: O<typeof createContactSchema>) { return this.contacts.create(b); }

  @Get('contacts/:id') @RequirePermissions('crm.client.read')
  getContact(@Param('id', Id) id: string) { return this.contacts.get(id); }

  @Patch('contacts/:id') @RequirePermissions('crm.client.update')
  updateContact(@Param('id', Id) id: string, @Body(new ZodPipe(updateContactSchema)) b: O<typeof updateContactSchema>) { return this.contacts.update(id, b); }

  @Delete('contacts/:id') @RequirePermissions('crm.client.delete') @HttpCode(204)
  async removeContact(@Param('id', Id) id: string) { await this.contacts.remove(id); }

  // ---------------------------------------------------------------- notes & activities
  @Get('timeline') /* access is checked against the record */
  getTimeline(@Query(new ZodPipe(timelineQuerySchema)) q: O<typeof timelineQuerySchema>) { return this.timeline.list(q); }

  @Post('notes') /* access is checked against the record */
  createNote(@Body(new ZodPipe(createNoteSchema)) b: O<typeof createNoteSchema>) { return this.timeline.createNote(b); }

  @Patch('notes/:id') /* access is checked against the record */
  updateNote(@Param('id', Id) id: string, @Body(new ZodPipe(updateNoteSchema)) b: O<typeof updateNoteSchema>) { return this.timeline.updateNote(id, b); }

  @Delete('notes/:id') /* access is checked against the record */ @HttpCode(204)
  async removeNote(@Param('id', Id) id: string) { await this.timeline.removeNote(id); }

  @Post('activities') /* access is checked against the record */
  createActivity(@Body(new ZodPipe(createActivitySchema)) b: O<typeof createActivitySchema>) { return this.timeline.createActivity(b); }

  @Delete('activities/:id') /* access is checked against the record */ @HttpCode(204)
  async removeActivity(@Param('id', Id) id: string) { await this.timeline.removeActivity(id); }

  // ---------------------------------------------------------------- tags & custom fields
  @Get('tags') @RequirePermissions('crm.client.read')
  listTags() { return this.tags.list(); }

  @Post('tags') @RequirePermissions('crm.settings.manage')
  createTag(@Body(new ZodPipe(createTagSchema)) b: O<typeof createTagSchema>) { return this.tags.create(b); }

  @Patch('tags/:id') @RequirePermissions('crm.settings.manage')
  updateTag(@Param('id', Id) id: string, @Body(new ZodPipe(updateTagSchema)) b: O<typeof updateTagSchema>) { return this.tags.update(id, b); }

  @Delete('tags/:id') @RequirePermissions('crm.settings.manage') @HttpCode(204)
  async removeTag(@Param('id', Id) id: string) { await this.tags.remove(id); }

  @Get('custom-fields') @RequirePermissions('crm.client.read')
  listFields(@Query(new ZodPipe(fieldListSchema)) q: O<typeof fieldListSchema>) { return this.fields.list(q.entityType); }

  @Post('custom-fields') @RequirePermissions('crm.settings.manage')
  createField(@Body(new ZodPipe(createCustomFieldSchema)) b: O<typeof createCustomFieldSchema>) { return this.fields.create(b); }

  @Patch('custom-fields/:id') @RequirePermissions('crm.settings.manage')
  updateField(@Param('id', Id) id: string, @Body(new ZodPipe(updateCustomFieldSchema)) b: O<typeof updateCustomFieldSchema>) { return this.fields.update(id, b); }

  @Delete('custom-fields/:id') @RequirePermissions('crm.settings.manage') @HttpCode(204)
  async removeField(@Param('id', Id) id: string) { await this.fields.remove(id); }
}
