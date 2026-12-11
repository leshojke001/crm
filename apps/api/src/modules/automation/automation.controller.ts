import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import { createAutomationRuleSchema, updateAutomationRuleSchema, uuidSchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { AutomationService } from './automation.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

/** Automation rules: event → task. */
@Controller('automation-rules')
@RequirePermissions('automation.rule.manage')
export class AutomationController {
  constructor(private readonly automation: AutomationService) {}

  @Get()
  list() { return this.automation.list(); }

  @Post()
  create(@Body(new ZodPipe(createAutomationRuleSchema)) body: O<typeof createAutomationRuleSchema>) { return this.automation.create(body); }

  @Get(':id')
  get(@Param('id', Id) id: string) { return this.automation.get(id); }

  @Patch(':id')
  update(@Param('id', Id) id: string, @Body(new ZodPipe(updateAutomationRuleSchema)) body: O<typeof updateAutomationRuleSchema>) { return this.automation.update(id, body); }

  @Delete(':id') @HttpCode(204)
  remove(@Param('id', Id) id: string) { return this.automation.remove(id); }
}
