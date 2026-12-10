import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import type { z } from 'zod';
import { createImportSchema, importBatchSchema, importPreviewSchema, uuidSchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { ImportService } from './import.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

/** Import of companies and contacts from CSV / Excel (the browser reads the file and sends mapped rows). */
@Controller('imports')
@RequirePermissions('crm.client.import', 'crm.client.create')
export class ImportController {
  constructor(private readonly imports: ImportService) {}

  @Get()
  list() { return this.imports.list(); }

  @Post('preview') @HttpCode(200)
  preview(@Body(new ZodPipe(importPreviewSchema)) b: O<typeof importPreviewSchema>) { return this.imports.preview(b); }

  @Post()
  create(@Body(new ZodPipe(createImportSchema)) b: O<typeof createImportSchema>) { return this.imports.create(b); }

  @Get(':id')
  get(@Param('id', Id) id: string) { return this.imports.get(id); }

  @Post(':id/rows') @HttpCode(200)
  batch(@Param('id', Id) id: string, @Body(new ZodPipe(importBatchSchema)) b: O<typeof importBatchSchema>) { return this.imports.batch(id, b); }

  @Post(':id/finish') @HttpCode(200)
  finish(@Param('id', Id) id: string) { return this.imports.finish(id); }

  @Post(':id/undo') @HttpCode(200)
  undo(@Param('id', Id) id: string) { return this.imports.undo(id); }
}
