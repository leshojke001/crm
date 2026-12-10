import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import { createRoleSchema, updateRoleSchema, uuidSchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { RolesService } from './roles.service';

const IdPipe = new ZodPipe(uuidSchema);

@Controller()
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('permissions')
  @RequirePermissions('team.role.read')
  catalog() {
    return this.roles.catalog();
  }

  @Get('roles')
  @RequirePermissions('team.role.read')
  list() {
    return this.roles.list();
  }

  @Get('roles/:id')
  @RequirePermissions('team.role.read')
  get(@Param('id', IdPipe) id: string) {
    return this.roles.get(id);
  }

  @Post('roles')
  @RequirePermissions('team.role.manage')
  create(@Body(new ZodPipe(createRoleSchema)) body: z.output<typeof createRoleSchema>) {
    return this.roles.create(body);
  }

  @Patch('roles/:id')
  @RequirePermissions('team.role.manage')
  update(@Param('id', IdPipe) id: string, @Body(new ZodPipe(updateRoleSchema)) body: z.output<typeof updateRoleSchema>) {
    return this.roles.update(id, body);
  }

  @Delete('roles/:id')
  @RequirePermissions('team.role.manage')
  @HttpCode(204)
  async remove(@Param('id', IdPipe) id: string) {
    await this.roles.remove(id);
  }
}
