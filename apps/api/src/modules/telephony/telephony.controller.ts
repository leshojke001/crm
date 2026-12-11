import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { z as zod } from 'zod';
import { callsQuerySchema, clickToCallSchema, phoneExtensionsSchema, TELEPHONY_PROVIDERS, telephonyProviderSchema, uuidSchema } from '@crm/shared';
import { ManualTransaction, Public, RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { TelephonyService } from './telephony.service';

const Id = new ZodPipe(uuidSchema);
const Kind = new ZodPipe(zod.enum(TELEPHONY_PROVIDERS));
type O<T extends z.ZodType> = z.output<T>;

/** PBX accounts, employees' lines, the call log and click-to-call. */
@Controller()
export class TelephonyController {
  constructor(private readonly telephony: TelephonyService) {}

  @Get('telephony/providers') @RequirePermissions('integration.telephony.manage')
  providers() { return this.telephony.providers(); }

  @Put('telephony/providers') @RequirePermissions('integration.telephony.manage')
  save(@Body(new ZodPipe(telephonyProviderSchema)) b: O<typeof telephonyProviderSchema>) { return this.telephony.saveProvider(b); }

  @Delete('telephony/providers/:kind') @RequirePermissions('integration.telephony.manage') @HttpCode(204)
  async remove(@Param('kind', Kind) kind: O<typeof Kind.schema>) { await this.telephony.removeProvider(kind); }

  @Get('telephony/extensions') @RequirePermissions('integration.telephony.manage')
  extensions() { return this.telephony.extensions(); }

  @Put('telephony/extensions') @RequirePermissions('integration.telephony.manage')
  saveExtensions(@Body(new ZodPipe(phoneExtensionsSchema)) b: O<typeof phoneExtensionsSchema>) { return this.telephony.saveExtensions(b); }

  /** Whether calls can be made and the current employee's line. */
  @Get('telephony/available')
  available() { return this.telephony.available(); }

  @Get('calls') @RequirePermissions('crm.client.read')
  list(@Query(new ZodPipe(callsQuerySchema)) q: O<typeof callsQuerySchema>) { return this.telephony.list(q); }

  @Get('calls/ringing') @RequirePermissions('crm.client.read')
  ringing() { return this.telephony.ringing(); }

  @Post('calls') @RequirePermissions('crm.client.read')
  call(@Body(new ZodPipe(clickToCallSchema)) b: O<typeof clickToCallSchema>) { return this.telephony.clickToCall(b); }

  @Get('calls/:id') @RequirePermissions('crm.client.read')
  get(@Param('id', Id) id: string) { return this.telephony.get(id); }

  @Get('calls/:id/recording') @RequirePermissions('crm.client.read')
  recording(@Param('id', Id) id: string) { return this.telephony.recording(id); }
}

/** Call events from the PBX; the secret token in the address identifies the organization. */
@Controller('telephony/webhook')
@Public()
@ManualTransaction()
@Throttle({ default: { ttl: 60_000, limit: 600 } })
export class TelephonyWebhookController {
  constructor(private readonly telephony: TelephonyService) {}

  @Post(':token') @HttpCode(200)
  hook(@Param('token') token: string, @Body() b: unknown) {
    return this.telephony.webhook(token, b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
  }
}
