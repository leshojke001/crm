import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { acceptInvitationSchema, createInvitationSchema, uuidSchema } from '@crm/shared';
import { NoTenant, Public, RequirePermissions } from '../../common/decorators';
import { currentAuth } from '../../common/request-context';
import { ZodPipe } from '../../common/zod.pipe';
import { InvitationsService } from './invitations.service';

const previewSchema = z.object({ org: uuidSchema, token: z.string().min(20).max(200) });

@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  @RequirePermissions('team.member.invite')
  list() {
    return this.invitations.listPending();
  }

  @Post()
  @RequirePermissions('team.member.invite')
  create(@Body(new ZodPipe(createInvitationSchema)) body: z.output<typeof createInvitationSchema>) {
    return this.invitations.create(body);
  }

  @Post(':id/resend')
  @RequirePermissions('team.member.invite')
  @HttpCode(200)
  resend(@Param('id', new ZodPipe(uuidSchema)) id: string) {
    return this.invitations.resend(id);
  }

  @Delete(':id')
  @RequirePermissions('team.member.invite')
  @HttpCode(204)
  async revoke(@Param('id', new ZodPipe(uuidSchema)) id: string) {
    await this.invitations.revoke(id);
  }

  @Get('preview')
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  preview(@Query(new ZodPipe(previewSchema)) q: z.output<typeof previewSchema>) {
    return this.invitations.preview(q.org, q.token);
  }

  @Post('accept')
  @NoTenant()
  @HttpCode(200)
  accept(@Body(new ZodPipe(acceptInvitationSchema)) body: z.output<typeof acceptInvitationSchema>) {
    return this.invitations.accept(currentAuth().userId, body.tenantId, body.token);
  }
}
