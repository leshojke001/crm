import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isLocale, type Feature, type PermissionCode, type RegisterInput } from '@crm/shared';
import i18n, { setLocale } from '@/i18n';
import { api, onSessionExpired, refreshSession } from './api';
import type { Me } from './types';

type Status = 'loading' | 'authenticated' | 'anonymous';

interface SessionValue {
  status: Status;
  me: Me | undefined;
  login(email: string, password: string): Promise<void>;
  register(input: RegisterInput): Promise<void>;
  logout(): Promise<void>;
  switchOrganization(tenantId: string): Promise<void>;
  /** Re-reads profile, organizations and permissions (after changing them). */
  refreshMe(): Promise<void>;
  can(permission: PermissionCode): boolean;
  /** The organization's plan includes the feature. */
  hasFeature(feature: Feature): boolean;
}

const Ctx = createContext<SessionValue | null>(null);

/**
 * Holds who is signed in and in which organization. Kept in React state (not only in the query cache)
 * so that a change of organization is visible to the very next render, before any redirect logic runs.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<Me>();

  const signedOut = useCallback(() => {
    qc.clear();
    setMe(undefined);
    setStatus('anonymous');
  }, [qc]);

  /** Loads the new context and drops data cached for the previous one. */
  const start = useCallback(async () => {
    const fresh = await api.get<Me>('/me');
    qc.clear();
    setMe(fresh);
    setStatus('authenticated');
  }, [qc]);

  useEffect(() => {
    void refreshSession().then((ok) => (ok ? start().catch(signedOut) : signedOut()));
    return onSessionExpired(signedOut);
  }, [start, signedOut]);

  // The interface follows the language saved in the user's profile.
  useEffect(() => {
    if (me && isLocale(me.user.locale) && me.user.locale !== i18n.language) void setLocale(me.user.locale);
  }, [me]);

  const value = useMemo<SessionValue>(() => ({
    status,
    me,
    async login(email, password) {
      await api.session('/auth/login', { email, password });
      await start();
    },
    async register(input) {
      await api.session('/auth/register', input);
      await start();
    },
    async logout() {
      await api.logout();
      signedOut();
    },
    async switchOrganization(tenantId) {
      await api.session('/auth/switch-organization', { tenantId });
      await start();
    },
    async refreshMe() {
      setMe(await api.get<Me>('/me'));
    },
    can(permission) {
      return !!me?.current?.permissions.includes(permission);
    },
    hasFeature(feature) {
      return !!me?.current?.features.includes(feature);
    },
  }), [status, me, start, signedOut]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}
