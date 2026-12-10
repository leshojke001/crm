import type { PermissionCode } from '@crm/shared';

export interface Organization {
  id: string;
  slug: string;
  name: string;
  status: 'trial' | 'active' | 'past_due' | 'suspended' | 'closed';
  baseCurrency: string;
  defaultLocale: string;
  timezone: string;
  countryCode: string | null;
  createdAt: string;
  isOwner?: boolean;
}

export interface Me {
  user: { id: string; email: string; fullName: string; phone: string | null; locale: string; emailVerified: boolean; createdAt: string };
  organizations: Organization[];
  current: { organization: Organization; memberId: string; isOwner: boolean; permissions: PermissionCode[] } | null;
}

export interface RoleRef { id: string; name: string; systemKey: 'admin' | 'employee' | null }

export interface Member {
  id: string;
  userId: string;
  status: 'invited' | 'active' | 'disabled';
  isOwner: boolean;
  position: string | null;
  branchId: string | null;
  departmentId: string | null;
  joinedAt: string | null;
  fullName: string;
  email: string;
  phone: string | null;
  roles: RoleRef[];
}

export interface Role extends RoleRef {
  description: string | null;
  permissions: PermissionCode[];
  memberCount: number;
  createdAt: string;
}

export interface Invitation {
  id: string;
  email: string;
  roleIds: string[];
  position: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface AuditItem {
  id: string;
  occurredAt: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  changes: Record<string, unknown> | null;
  ip: string | null;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
}

export interface LegalEntity {
  id: string;
  kind: 'company' | 'fop';
  name: string;
  shortName: string | null;
  taxId: string | null;
  vatPayer: boolean;
  vatNumber: string | null;
  countryCode: string;
  currency: string;
  legalAddress: string | null;
  iban: string | null;
  bankName: string | null;
  directorName: string | null;
  isDefault: boolean;
}

export interface Branch {
  id: string;
  name: string;
  code: string | null;
  legalEntityId: string | null;
  isMain: boolean;
  timezone: string | null;
  address: string | null;
  phone: string | null;
  memberCount: number;
}

export interface Department {
  id: string;
  name: string;
  branchId: string | null;
  parentId: string | null;
  headMemberId: string | null;
  memberCount: number;
}
