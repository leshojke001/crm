import { Controller, Get, Query } from '@nestjs/common';
import { listQuerySchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { AuditService } from './audit.service';

@Controller('audit-log')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit.log.read')
  list(@Query(new ZodPipe(listQuerySchema)) q: { limit: number; cursor?: string }) {
    return this.audit.list(q.limit, q.cursor);
  }
}
