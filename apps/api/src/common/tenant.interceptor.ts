import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, lastValueFrom, Observable } from 'rxjs';
import { DatabaseService } from '../db/database.service';
import { AccessService } from '../modules/roles/access.service';
import { FEATURE_CODES, permissionsOfFeatures, type Feature, type PermissionCode } from '@crm/shared';
import { ALLOW_SUSPENDED, FEATURE_KEY, IS_PUBLIC, MANUAL_TX, NO_TENANT, PERMISSIONS_KEY, PLATFORM_ADMIN } from './decorators';
import { PlatformAdminService } from '../modules/platform/platform-admin.service';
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
    private readonly platformAdmins: PlatformAdminService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(MANUAL_TX, targets)) return next.handle();

    const ctx = requestContext.getStore();
    const auth = ctx?.auth;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const platformAdmin = this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN, targets);
    const noTenant = platformAdmin || this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets);
    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets) ?? [];
    const feature = this.reflector.getAllAndOverride<Feature | undefined>(FEATURE_KEY, targets);
    const needsTenant = !isPublic && !noTenant;

    return from(
      this.db.transaction({ tenantId: needsTenant ? auth?.tenantId : null, userId: auth?.userId }, async (tx) => {
        if (platformAdmin) {
          if (!auth || !(await this.platformAdmins.isAdmin(auth.userId))) throw Errors.forbidden('platform_admin_required');
          await this.db.setContext(tx, { tenantId: null, userId: auth.userId, platformAdmin: true });
        }
        if (needsTenant) {
          if (!auth?.tenantId) throw Errors.forbidden('organization_required');
          const member = await this.access.loadMember(auth.userId, auth.tenantId);
          if (!member) throw Errors.forbidden('membership_inactive');
          if (ctx) ctx.member = member;
          if (member.tenantStatus === 'suspended' && context.switchToHttp().getRequest<{ method: string }>().method !== 'GET'
            && !this.reflector.getAllAndOverride<boolean>(ALLOW_SUSPENDED, targets)) throw Errors.forbidden('organization_suspended');
          if (feature && !member.features.has(feature)) throw Errors.forbidden('feature_not_in_plan');
          const missing = required.filter((p) => !member.permissions.has(p));
          if (missing.length) {
            const closed = permissionsOfFeatures(FEATURE_CODES.filter((f) => !member.features.has(f)));
            throw Errors.forbidden(missing.some((p) => closed.has(p as PermissionCode)) ? 'feature_not_in_plan' : 'permission_denied');
          }
        }
        return lastValueFrom(next.handle(), { defaultValue: undefined });
      }),
    );
  }
}
