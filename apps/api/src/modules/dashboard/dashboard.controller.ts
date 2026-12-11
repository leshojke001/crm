import { Controller, Get, Query } from '@nestjs/common';
import type { z } from 'zod';
import { dashboardQuerySchema } from '@crm/shared';
import { ZodPipe } from '../../common/zod.pipe';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  /** No permission of its own: every block checks the permission of its module. */
  @Get()
  get(@Query(new ZodPipe(dashboardQuerySchema)) q: z.output<typeof dashboardQuerySchema>) { return this.dashboard.get(q.period); }
}
