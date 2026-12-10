import { Controller, Get } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { ManualTransaction, Public } from '../../common/decorators';
import { DatabaseService } from '../../db/database.service';

@Controller('health')
@Public()
@ManualTransaction()
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async check() {
    await this.db.db.execute(sql`select 1`);
    return { status: 'ok', db: 'ok', time: new Date().toISOString() };
  }
}
