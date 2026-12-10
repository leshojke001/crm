import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import type { z } from 'zod';
import { listQuerySchema, updateMemberSchema, uuidSchema } from '@crm/shared';
import { RequirePermissions } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { MembersService } from './members.service';

const memberListSchema = listQuerySchema.extend({ branchId: uuidSchema.optional(), departmentId: uuidSchema.optional() });

@Controller('members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermissions('team.member.read')
  list(@Query(new ZodPipe(memberListSchema)) q: z.output<typeof memberListSchema>) {
    return this.members.list(q.q, undefined, { branchId: q.branchId, departmentId: q.departmentId });
  }

  @Get(':id')
  @RequirePermissions('team.member.read')
  get(@Param('id', new ZodPipe(uuidSchema)) id: string) {
    return this.members.get(id);
  }

  @Patch(':id')
  @RequirePermissions('team.member.update')
  update(@Param('id', new ZodPipe(uuidSchema)) id: string, @Body(new ZodPipe(updateMemberSchema)) body: z.output<typeof updateMemberSchema>) {
    return this.members.update(id, body);
  }
}
