import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  createInvoiceSchema, createPaymentSchema, invoiceListQuerySchema, paymentListQuerySchema, receivablesQuerySchema, statementQuerySchema, updateInvoiceSchema, uuidSchema, voidInvoiceSchema,
} from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { FinanceService } from './finance.service';
import { ReceivablesService } from './receivables.service';

const Id = new ZodPipe(uuidSchema);
type O<T extends z.ZodType> = z.output<T>;

@Controller()
export class FinanceController {
  constructor(private readonly finance: FinanceService, private readonly receivables: ReceivablesService) {}

  // ---------------------------------------------------------------- receivables
  @Get('receivables') @RequirePermissions('finance.invoice.read')
  receivablesList(@Query(new ZodPipe(receivablesQuerySchema)) q: O<typeof receivablesQuerySchema>) { return this.receivables.list(q); }

  @Get('companies/:id/balance') @RequirePermissions('finance.invoice.read')
  companyBalance(@Param('id', Id) id: string) { return this.receivables.companyBalance(id); }

  /** Act of reconciliation for a period. */
  @Get('companies/:id/statement') @RequirePermissions('finance.invoice.read')
  statement(@Param('id', Id) id: string, @Query(new ZodPipe(statementQuerySchema)) q: O<typeof statementQuerySchema>) { return this.receivables.statement(id, q); }

  @Get('invoices') @RequirePermissions('finance.invoice.read')
  list(@Query(new ZodPipe(invoiceListQuerySchema)) q: O<typeof invoiceListQuerySchema>) { return this.finance.list(q); }

  @Post('invoices') @RequirePermissions('finance.invoice.manage')
  create(@Body(new ZodPipe(createInvoiceSchema)) b: O<typeof createInvoiceSchema>) { return this.finance.create(b); }

  @Get('invoices/:id') @RequirePermissions('finance.invoice.read')
  get(@Param('id', Id) id: string) { return this.finance.get(id); }

  @Patch('invoices/:id') @RequirePermissions('finance.invoice.manage')
  update(@Param('id', Id) id: string, @Body(new ZodPipe(updateInvoiceSchema)) b: O<typeof updateInvoiceSchema>) { return this.finance.update(id, b); }

  @Post('invoices/:id/void') @RequirePermissions('finance.invoice.manage') @HttpCode(200)
  void(@Param('id', Id) id: string, @Body(new ZodPipe(voidInvoiceSchema)) b: O<typeof voidInvoiceSchema>) { return this.finance.void(id, b.reason); }

  @Get('payments') @RequirePermissions('finance.invoice.read')
  payments(@Query(new ZodPipe(paymentListQuerySchema)) q: O<typeof paymentListQuerySchema>) { return this.finance.listPayments(q); }

  @Post('payments') @RequirePermissions('finance.payment.create')
  pay(@Body(new ZodPipe(createPaymentSchema)) b: O<typeof createPaymentSchema>) { return this.finance.createPayment(b); }

  @Delete('payments/:id') @RequirePermissions('finance.payment.delete') @HttpCode(204)
  deletePayment(@Param('id', Id) id: string) { return this.finance.deletePayment(id); }
}
