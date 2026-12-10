import { SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '@crm/shared';

export const IS_PUBLIC = 'crm:public';
export const NO_TENANT = 'crm:no-tenant';
export const MANUAL_TX = 'crm:manual-tx';
export const PERMISSIONS_KEY = 'crm:permissions';

/** No access token required. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Authenticated, but works without a selected organization (profile, list of organizations). */
export const NoTenant = () => SetMetadata(NO_TENANT, true);
/** The handler manages its own transactions (e.g. login must persist failed attempts even when it fails). */
export const ManualTransaction = () => SetMetadata(MANUAL_TX, true);
/** All listed permissions are required in the current organization. */
export const RequirePermissions = (...codes: PermissionCode[]) => SetMetadata(PERMISSIONS_KEY, codes);
