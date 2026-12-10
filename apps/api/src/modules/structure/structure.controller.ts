import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import {
  createBranchSchema, createDepartmentSchema, createLegalEntitySchema,
  updateBranchSchema, updateDepartmentSchema, updateLegalEntitySchema, uuidSchema,
} from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { StructureService } from './structure.service';

const Id = new ZodPipe(uuidSchema);

@Controller()
export class StructureController {
  constructor(private readonly s: StructureService) {}

  @Get('legal-entities') @RequirePermissions('org.settings.read')
  listLegalEntities() { return this.s.listLegalEntities(); }

  @Post('legal-entities') @RequirePermissions('org.structure.manage')
  createLegalEntity(@Body(new ZodPipe(createLegalEntitySchema)) b: z.output<typeof createLegalEntitySchema>) { return this.s.createLegalEntity(b); }

  @Patch('legal-entities/:id') @RequirePermissions('org.structure.manage')
  updateLegalEntity(@Param('id', Id) id: string, @Body(new ZodPipe(updateLegalEntitySchema)) b: z.output<typeof updateLegalEntitySchema>) { return this.s.updateLegalEntity(id, b); }

  @Delete('legal-entities/:id') @RequirePermissions('org.structure.manage') @HttpCode(204)
  async archiveLegalEntity(@Param('id', Id) id: string) { await this.s.archiveLegalEntity(id); }

  @Get('branches') @RequirePermissions('org.settings.read')
  listBranches() { return this.s.listBranches(); }

  @Post('branches') @RequirePermissions('org.structure.manage')
  createBranch(@Body(new ZodPipe(createBranchSchema)) b: z.output<typeof createBranchSchema>) { return this.s.createBranch(b); }

  @Patch('branches/:id') @RequirePermissions('org.structure.manage')
  updateBranch(@Param('id', Id) id: string, @Body(new ZodPipe(updateBranchSchema)) b: z.output<typeof updateBranchSchema>) { return this.s.updateBranch(id, b); }

  @Delete('branches/:id') @RequirePermissions('org.structure.manage') @HttpCode(204)
  async archiveBranch(@Param('id', Id) id: string) { await this.s.archiveBranch(id); }

  @Get('departments') @RequirePermissions('org.settings.read')
  listDepartments() { return this.s.listDepartments(); }

  @Post('departments') @RequirePermissions('org.structure.manage')
  createDepartment(@Body(new ZodPipe(createDepartmentSchema)) b: z.output<typeof createDepartmentSchema>) { return this.s.createDepartment(b); }

  @Patch('departments/:id') @RequirePermissions('org.structure.manage')
  updateDepartment(@Param('id', Id) id: string, @Body(new ZodPipe(updateDepartmentSchema)) b: z.output<typeof updateDepartmentSchema>) { return this.s.updateDepartment(id, b); }

  @Delete('departments/:id') @RequirePermissions('org.structure.manage') @HttpCode(204)
  async archiveDepartment(@Param('id', Id) id: string) { await this.s.archiveDepartment(id); }
}
