import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import { createOrganizationSchema, updateOrganizationSchema } from '@crm/shared';
import { NoTenant, RequirePermissions } from '../../common/decorators';
import { currentAuth, currentMember } from '../../common/request-context';
import { ZodPipe } from '../../common/zod.pipe';
import { OrganizationsService } from './organizations.service';

@Controller()
export class OrganizationsController {
  constructor(private readonly orgs: OrganizationsService) {}

  /** Organizations the current user belongs to. */
  @Get('organizations')
  @NoTenant()
  listMine() {
    return this.orgs.listMine(currentAuth().userId);
  }

  /** Creates a new organization owned by the current user. Call /auth/switch-organization to work in it. */
  @Post('organizations')
  @NoTenant()
  create(@Body(new ZodPipe(createOrganizationSchema)) body: z.output<typeof createOrganizationSchema>) {
    return this.orgs.create(currentAuth().userId, body);
  }

  @Get('organization')
  @RequirePermissions('org.settings.read')
  current() {
    return this.orgs.getCurrent(currentMember().tenantId);
  }

  @Patch('organization')
  @RequirePermissions('org.settings.update')
  update(@Body(new ZodPipe(updateOrganizationSchema)) body: z.output<typeof updateOrganizationSchema>) {
    return this.orgs.update(currentMember().tenantId, body);
  }
}
