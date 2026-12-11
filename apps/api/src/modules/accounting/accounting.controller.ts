import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { z as zod } from 'zod';
import {
  accountCardQuerySchema, createAccountSchema, createJournalEntrySchema, journalQuerySchema, periodSchema, postingSettingsSchema, cancelTaxInvoiceSchema, registerTaxInvoiceSchema, taxInvoiceQuerySchema, vatSettingsSchema, trialBalanceQuerySchema, updateAccountSchema, uuidSchema,
} from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { AccountingService } from './accounting.service';
import { PostingService } from './posting.service';
import { VatService } from './vat.service';

const Id = new ZodPipe(uuidSchema);
const reverseSchema = zod.object({ date: zod.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date_invalid').optional() });
type O<T extends z.ZodType> = z.output<T>;

/** Chart of accounts, journal, periods and reports of a legal entity. */
@Controller('accounting')
export class AccountingController {
  constructor(private readonly accounting: AccountingService, private readonly postings: PostingService, private readonly vat: VatService) {}

  @Get('entities') @RequirePermissions('accounting.journal.read')
  entities() { return this.accounting.entities(); }

  @Post('entities/:id/enable') @RequirePermissions('accounting.journal.manage')
  enable(@Param('id', Id) id: string) { return this.accounting.enable(id); }

  @Get('entities/:id/accounts') @RequirePermissions('accounting.journal.read')
  accounts(@Param('id', Id) id: string) { return this.accounting.accounts(id); }

  @Post('entities/:id/accounts') @RequirePermissions('accounting.journal.manage')
  createAccount(@Param('id', Id) id: string, @Body(new ZodPipe(createAccountSchema)) body: O<typeof createAccountSchema>) { return this.accounting.createAccount(id, body); }

  @Patch('accounts/:id') @RequirePermissions('accounting.journal.manage')
  updateAccount(@Param('id', Id) id: string, @Body(new ZodPipe(updateAccountSchema)) body: O<typeof updateAccountSchema>) { return this.accounting.updateAccount(id, body); }

  @Get('journal') @RequirePermissions('accounting.journal.read')
  journal(@Query(new ZodPipe(journalQuerySchema)) q: O<typeof journalQuerySchema>) { return this.accounting.journal(q); }

  @Post('journal') @RequirePermissions('accounting.journal.manage')
  post(@Body(new ZodPipe(createJournalEntrySchema)) body: O<typeof createJournalEntrySchema>) { return this.accounting.createEntry(body); }

  @Get('journal/:id') @RequirePermissions('accounting.journal.read')
  entry(@Param('id', Id) id: string) { return this.accounting.getEntry(id); }

  @Post('journal/:id/reverse') @RequirePermissions('accounting.journal.manage')
  reverse(@Param('id', Id) id: string, @Body(new ZodPipe(reverseSchema)) body: O<typeof reverseSchema>) { return this.accounting.reverse(id, body.date); }

  @Get('trial-balance') @RequirePermissions('accounting.journal.read')
  trialBalance(@Query(new ZodPipe(trialBalanceQuerySchema)) q: O<typeof trialBalanceQuerySchema>) { return this.accounting.trialBalance(q); }

  @Get('account-card') @RequirePermissions('accounting.journal.read')
  accountCard(@Query(new ZodPipe(accountCardQuerySchema)) q: O<typeof accountCardQuerySchema>) { return this.accounting.accountCard(q); }

  @Get('entities/:id/periods') @RequirePermissions('accounting.journal.read')
  periods(@Param('id', Id) id: string) { return this.accounting.periods(id); }

  @Put('periods') @RequirePermissions('accounting.period.manage')
  setPeriod(@Body(new ZodPipe(periodSchema)) body: O<typeof periodSchema>) { return this.accounting.setPeriod(body); }

  @Get('entities/:id/postings') @RequirePermissions('accounting.journal.read')
  postingSettings(@Param('id', Id) id: string) { return this.postings.settings(id); }

  @Put('entities/:id/postings') @RequirePermissions('accounting.journal.manage')
  savePostings(@Param('id', Id) id: string, @Body(new ZodPipe(postingSettingsSchema)) body: O<typeof postingSettingsSchema>) { return this.postings.saveSettings(id, body); }

  @Post('entities/:id/postings/sync') @RequirePermissions('accounting.journal.manage')
  syncPostings(@Param('id', Id) id: string) { return this.postings.sync(id); }

  @Get('entities/:id/vat') @RequirePermissions('accounting.journal.read')
  vatSettings(@Param('id', Id) id: string) { return this.vat.settings(id); }

  @Put('entities/:id/vat') @RequirePermissions('accounting.vat.manage')
  saveVat(@Param('id', Id) id: string, @Body(new ZodPipe(vatSettingsSchema)) body: O<typeof vatSettingsSchema>) { return this.vat.saveSettings(id, body); }

  @Post('entities/:id/vat/sync') @RequirePermissions('accounting.vat.manage')
  syncVat(@Param('id', Id) id: string) { return this.vat.sync(id); }

  @Get('tax-invoices') @RequirePermissions('accounting.journal.read')
  taxInvoices(@Query(new ZodPipe(taxInvoiceQuerySchema)) q: O<typeof taxInvoiceQuerySchema>) { return this.vat.list(q); }

  @Get('tax-invoices/due') @RequirePermissions('accounting.journal.read')
  taxInvoicesDue() { return this.vat.due(); }

  @Get('tax-invoices/:id') @RequirePermissions('accounting.journal.read')
  taxInvoice(@Param('id', Id) id: string) { return this.vat.get(id); }

  @Post('tax-invoices/:id/register') @RequirePermissions('accounting.vat.manage')
  registerTaxInvoice(@Param('id', Id) id: string, @Body(new ZodPipe(registerTaxInvoiceSchema)) body: O<typeof registerTaxInvoiceSchema>) { return this.vat.register(id, body); }

  @Post('tax-invoices/:id/cancel') @RequirePermissions('accounting.vat.manage')
  cancelTaxInvoice(@Param('id', Id) id: string, @Body(new ZodPipe(cancelTaxInvoiceSchema)) body: O<typeof cancelTaxInvoiceSchema>) { return this.vat.cancel(id, body); }
}
