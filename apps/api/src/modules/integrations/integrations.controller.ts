import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import { createIntegrationSchema, updateIntegrationSchema, uuidSchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { IntegrationsService } from './integrations.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

/** Connected online shops (administration). */
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get() @RequirePermissions('integration.shop.manage')
  list() { return this.integrations.list(); }

  @Get(':id') @RequirePermissions('integration.shop.manage')
  get(@Param('id', Id) id: string) { return this.integrations.get(id); }

  @Post() @RequirePermissions('integration.shop.manage')
  create(@Body(new ZodPipe(createIntegrationSchema)) b: O<typeof createIntegrationSchema>) { return this.integrations.create(b); }

  @Patch(':id') @RequirePermissions('integration.shop.manage')
  update(@Param('id', Id) id: string, @Body(new ZodPipe(updateIntegrationSchema)) b: O<typeof updateIntegrationSchema>) { return this.integrations.update(id, b); }

  @Post(':id/key') @RequirePermissions('integration.shop.manage') @HttpCode(200)
  rotateKey(@Param('id', Id) id: string) { return this.integrations.rotateKey(id); }

  @Delete(':id') @RequirePermissions('integration.shop.manage') @HttpCode(204)
  async remove(@Param('id', Id) id: string) { await this.integrations.remove(id); }
}
