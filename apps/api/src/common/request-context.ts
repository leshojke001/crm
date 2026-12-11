import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Feature, Scope } from '@crm/shared';

export interface RequestContext {
  requestId: string;
  ip?: string;
  userAgent?: string;
  /** Set by the auth guard. */
  auth?: AuthInfo;
  /** Set by the tenant interceptor when the request runs inside an organization. */
  member?: MemberInfo;
}

export interface AuthInfo {
  userId: string;
  tenantId: string | null;
  sessionId: string;
}

export interface MemberInfo {
  id: string;
  tenantId: string;
  isOwner: boolean;
  branchId: string | null;
  departmentId: string | null;
  permissions: Set<string>;
  /** Data scope of each held record-level permission (owner/admin: 'all'). */
  scopes: Map<string, Scope>;
  /** Features of the organization's plan (all when it has no plan). */
  features: Set<Feature>;
  /** trial | active | past_due | suspended (read-only) | closed. */
  tenantStatus: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header('x-request-id');
  const requestId = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('x-request-id', requestId);
  requestContext.run({ requestId, ip: req.ip, userAgent: req.header('user-agent')?.slice(0, 500) }, next);
}

export function currentContext(): RequestContext {
  const ctx = requestContext.getStore();
  if (!ctx) throw new Error('No request context');
  return ctx;
}

export function currentMember(): MemberInfo {
  const m = currentContext().member;
  if (!m) throw new Error('No organization member in this request');
  return m;
}

export function currentAuth(): AuthInfo {
  const a = currentContext().auth;
  if (!a) throw new Error('Request is not authenticated');
  return a;
}
