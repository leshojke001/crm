import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { contractListQuerySchema, createContractSchema, updateContractSchema, uuidSchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { ContractsService } from './contracts.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

@Controller('contracts')
export class ContractsController {
  constructor(private readonly contracts: ContractsService) {}

  @Get() @RequirePermissions('crm.client.read')
  list(@Query(new ZodPipe(contractListQuerySchema)) q: O<typeof contractListQuerySchema>) { return this.contracts.list(q); }

  @Get(':id') @RequirePermissions('crm.client.read')
  get(@Param('id', Id) id: string) { return this.contracts.get(id); }

  @Post() @RequirePermissions('crm.contract.manage')
  create(@Body(new ZodPipe(createContractSchema)) b: O<typeof createContractSchema>) { return this.contracts.create(b); }

  @Patch(':id') @RequirePermissions('crm.contract.manage')
  update(@Param('id', Id) id: string, @Body(new ZodPipe(updateContractSchema)) b: O<typeof updateContractSchema>) { return this.contracts.update(id, b); }

  @Delete(':id') @RequirePermissions('crm.contract.manage') @HttpCode(204)
  async remove(@Param('id', Id) id: string) { await this.contracts.remove(id); }
}
