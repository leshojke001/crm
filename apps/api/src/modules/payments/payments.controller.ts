import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { z } from 'zod';
import { createOnlinePaymentSchema, PAYMENT_PROVIDERS, paymentProviderSchema, uuidSchema } from '@crm/shared';
import { z as zod } from 'zod';
import { ManualTransaction, Public, RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { PaymentsService } from './payments.service';

const Id = new ZodPipe(uuidSchema);
const Kind = new ZodPipe(zod.enum(PAYMENT_PROVIDERS));
type O<T extends z.ZodType> = z.output<T>;

/** Payment providers of the organization and payment links of invoices. */
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('payment-providers') @RequirePermissions('finance.provider.manage')
  providers() { return this.payments.providers(); }

  @Put('payment-providers') @RequirePermissions('finance.provider.manage')
  save(@Body(new ZodPipe(paymentProviderSchema)) b: O<typeof paymentProviderSchema>) { return this.payments.saveProvider(b); }

  @Delete('payment-providers/:kind') @RequirePermissions('finance.provider.manage') @HttpCode(204)
  async remove(@Param('kind', Kind) kind: O<typeof Kind.schema>) { await this.payments.removeProvider(kind); }

  /** Which providers can take payments (for the invoice page; no secrets). */
  @Get('payment-providers/available') @RequirePermissions('finance.invoice.read')
  async available() { return (await this.payments.providers()).filter((p) => p.isActive).map((p) => ({ kind: p.kind, isTest: p.isTest })); }

  @Get('invoices/:id/online-payments') @RequirePermissions('finance.invoice.read')
  list(@Param('id', Id) id: string) { return this.payments.list(id); }

  @Post('invoices/:id/online-payments') @RequirePermissions('finance.invoice.manage')
  create(@Param('id', Id) id: string, @Body(new ZodPipe(createOnlinePaymentSchema)) b: O<typeof createOnlinePaymentSchema>) { return this.payments.createLink(id, b.provider); }
}

/** Called by LiqPay / Monobank (signed); the customer returns to /payments/return after paying. */
@Controller('payments')
@Public()
@ManualTransaction()
@Throttle({ default: { ttl: 60_000, limit: 300 } })
export class PaymentCallbacksController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('liqpay/callback') @HttpCode(200)
  liqpay(@Body() b: { data?: string; signature?: string }) {
    return this.payments.liqpayCallback(typeof b?.data === 'string' ? b.data : undefined, typeof b?.signature === 'string' ? b.signature : undefined);
  }

  @Post('monobank/callback/:id') @HttpCode(200)
  monobank(@Param('id') id: string, @Req() req: Request & { rawBody?: Buffer }) {
    return this.payments.monobankCallback(id, req.rawBody, req.header('x-sign'));
  }

  @Get('return') @Header('Content-Type', 'text/html; charset=utf-8')
  done() {
    return `<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>andQ</title>
<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#0f172a">
<div style="text-align:center;max-width:28rem;padding:1rem"><h1 style="font-size:1.4rem">Дякуємо!</h1>
<p>Платіж обробляється банком. Підтвердження надійде продавцю автоматично — цю сторінку можна закрити.</p>
<p style="color:#64748b">Thank you! The bank is processing the payment; the seller is notified automatically. You can close this page.</p></div></body></html>`;
  }
}
