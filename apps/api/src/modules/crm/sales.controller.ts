import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  boardQuerySchema, createDealSchema, createPipelineSchema, createTaskSchema, dealListQuerySchema, moveDealSchema,
  taskListQuerySchema, updateDealSchema, updatePipelineSchema, updateTaskSchema, uuidSchema,
} from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { DealsService } from './deals.service';
import { PipelinesService } from './pipelines.service';
import { TasksService } from './tasks.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

@Controller()
export class SalesController {
  constructor(private readonly pipelines: PipelinesService, private readonly deals: DealsService, private readonly tasks: TasksService) {}

  // ---------------------------------------------------------------- pipelines
  @Get('pipelines') @RequirePermissions('crm.deal.read')
  listPipelines() { return this.pipelines.list(); }

  @Post('pipelines') @RequirePermissions('crm.pipeline.manage')
  createPipeline(@Body(new ZodPipe(createPipelineSchema)) b: O<typeof createPipelineSchema>) { return this.pipelines.create(b); }

  @Patch('pipelines/:id') @RequirePermissions('crm.pipeline.manage')
  updatePipeline(@Param('id', Id) id: string, @Body(new ZodPipe(updatePipelineSchema)) b: O<typeof updatePipelineSchema>) { return this.pipelines.update(id, b); }

  @Delete('pipelines/:id') @RequirePermissions('crm.pipeline.manage') @HttpCode(204)
  async removePipeline(@Param('id', Id) id: string) { await this.pipelines.remove(id); }

  // ---------------------------------------------------------------- deals
  @Get('deals') @RequirePermissions('crm.deal.read')
  listDeals(@Query(new ZodPipe(dealListQuerySchema)) q: O<typeof dealListQuerySchema>) { return this.deals.list(q); }

  @Get('deals/board') @RequirePermissions('crm.deal.read')
  board(@Query(new ZodPipe(boardQuerySchema)) q: O<typeof boardQuerySchema>) { return this.deals.board(q); }

  @Post('deals') @RequirePermissions('crm.deal.create')
  createDeal(@Body(new ZodPipe(createDealSchema)) b: O<typeof createDealSchema>) { return this.deals.create(b); }

  @Get('deals/:id') @RequirePermissions('crm.deal.read')
  getDeal(@Param('id', Id) id: string) { return this.deals.get(id); }

  @Patch('deals/:id') @RequirePermissions('crm.deal.update')
  updateDeal(@Param('id', Id) id: string, @Body(new ZodPipe(updateDealSchema)) b: O<typeof updateDealSchema>) { return this.deals.update(id, b); }

  @Post('deals/:id/move') @RequirePermissions('crm.deal.update') @HttpCode(200)
  moveDeal(@Param('id', Id) id: string, @Body(new ZodPipe(moveDealSchema)) b: O<typeof moveDealSchema>) { return this.deals.move(id, b); }

  @Delete('deals/:id') @RequirePermissions('crm.deal.delete') @HttpCode(204)
  async removeDeal(@Param('id', Id) id: string) { await this.deals.remove(id); }

  // ---------------------------------------------------------------- tasks
  @Get('tasks') @RequirePermissions('task.task.read')
  listTasks(@Query(new ZodPipe(taskListQuerySchema)) q: O<typeof taskListQuerySchema>) { return this.tasks.list(q); }

  /** Reminders and counters for the current member; available to everyone in the organization. */
  @Get('tasks/reminders')
  reminders() { return this.tasks.reminders(); }

  @Post('tasks') @RequirePermissions('task.task.create')
  createTask(@Body(new ZodPipe(createTaskSchema)) b: O<typeof createTaskSchema>) { return this.tasks.create(b); }

  @Get('tasks/:id') @RequirePermissions('task.task.read')
  getTask(@Param('id', Id) id: string) { return this.tasks.get(id); }

  @Patch('tasks/:id') @RequirePermissions('task.task.update')
  updateTask(@Param('id', Id) id: string, @Body(new ZodPipe(updateTaskSchema)) b: O<typeof updateTaskSchema>) { return this.tasks.update(id, b); }

  @Post('tasks/:id/dismiss-reminder') @HttpCode(204)
  async dismiss(@Param('id', Id) id: string) { await this.tasks.dismissReminder(id); }

  @Delete('tasks/:id') @RequirePermissions('task.task.delete') @HttpCode(204)
  async removeTask(@Param('id', Id) id: string) { await this.tasks.remove(id); }
}
