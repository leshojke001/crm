import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, lastValueFrom, Observable } from 'rxjs';
import { DatabaseService } from '../db/database.service';
import { AccessService } from '../modules/roles/access.service';
import { IS_PUBLIC, MANUAL_TX, NO_TENANT, PERMISSIONS_KEY } from './decorators';
import { Errors } from './errors';
import { requestContext } from './request-context';

/**
 * Wraps every request in one database transaction with the caller's tenant context,
 * loads the caller's membership and permissions, and enforces @RequirePermissions.
 * The whole request is atomic: an error rolls back every change it made.
 */
@Injectable()
export class TenantInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DatabaseService,
    private readonly access: AccessService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(MANUAL_TX, targets)) return next.handle();

    const ctx = requestContext.getStore();
    const auth = ctx?.auth;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const noTenant = this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets);
    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets) ?? [];
    const needsTenant = !isPublic && !noTenant;

    return from(
      this.db.transaction({ tenantId: needsTenant ? auth?.tenantId : null, userId: auth?.userId }, async () => {
        if (needsTenant) {
          if (!auth?.tenantId) throw Errors.forbidden('organization_required');
          const member = await this.access.loadMember(auth.userId, auth.tenantId);
          if (!member) throw Errors.forbidden('membership_inactive');
          if (ctx) ctx.member = member;
          if (!required.every((p) => member.permissions.has(p))) throw Errors.forbidden('permission_denied');
        }
        return lastValueFrom(next.handle(), { defaultValue: undefined });
      }),
    );
  }
}
