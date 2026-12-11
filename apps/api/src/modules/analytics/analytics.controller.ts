import { Controller, Get, Query } from '@nestjs/common';
import type { z } from 'zod';
import { clientsReportQuerySchema, salesReportQuerySchema, stockReportQuerySchema, teamReportQuerySchema } from '@crm/shared';
import { RequireFeature, RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { AnalyticsService } from './analytics.service';

/** Reports across modules; each one requires the read permission of its data. */
@Controller('analytics')
@RequireFeature('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('sales') @RequirePermissions('sales.order.read')
  sales(@Query(new ZodPipe(salesReportQuerySchema)) q: z.output<typeof salesReportQuerySchema>) { return this.analytics.sales(q); }

  /** Everyone sees their own KPI; analytics.team.read shows the whole team. */
  @Get('team')
  team(@Query(new ZodPipe(teamReportQuerySchema)) q: z.output<typeof teamReportQuerySchema>) { return this.analytics.team(q); }

  @Get('clients') @RequirePermissions('sales.order.read', 'crm.client.read')
  clients(@Query(new ZodPipe(clientsReportQuerySchema)) q: z.output<typeof clientsReportQuerySchema>) { return this.analytics.clients(q); }

  @Get('stock') @RequirePermissions('inventory.stock.read')
  stock(@Query(new ZodPipe(stockReportQuerySchema)) q: z.output<typeof stockReportQuerySchema>) { return this.analytics.stock(q); }
}
