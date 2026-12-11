import { SetMetadata } from '@nestjs/common';
import type { Feature, PermissionCode } from '@crm/shared';

export const IS_PUBLIC = 'crm:public';
export const NO_TENANT = 'crm:no-tenant';
export const MANUAL_TX = 'crm:manual-tx';
export const PERMISSIONS_KEY = 'crm:permissions';
export const PLATFORM_ADMIN = 'crm:platform-admin';
export const FEATURE_KEY = 'crm:feature';
export const ALLOW_SUSPENDED = 'crm:allow-suspended';

/** No access token required. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Authenticated, but works without a selected organization (profile, list of organizations). */
export const NoTenant = () => SetMetadata(NO_TENANT, true);
/** The handler manages its own transactions (e.g. login must persist failed attempts even when it fails). */
export const ManualTransaction = () => SetMetadata(MANUAL_TX, true);
/** All listed permissions are required in the current organization. */
export const RequirePermissions = (...codes: PermissionCode[]) => SetMetadata(PERMISSIONS_KEY, codes);
/** Platform owner's panel: no organization, the user must be a platform admin. */
export const PlatformAdmin = () => SetMetadata(PLATFORM_ADMIN, true);
/** The organization's plan must include this feature (for routes not covered by a feature's permissions). */
export const RequireFeature = (feature: Feature) => SetMetadata(FEATURE_KEY, feature);
/** Allowed to change data while the organization is suspended (read-only), e.g. paying for the subscription. */
export const AllowWhenSuspended = () => SetMetadata(ALLOW_SUSPENDED, true);
