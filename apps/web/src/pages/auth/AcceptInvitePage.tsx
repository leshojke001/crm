import { useState } from 'react';
import { Link, useNavigate, useRouterState, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { Alert, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/ui/toast';

interface Preview { organizationName: string; email: string; status: 'valid' | 'expired' | 'accepted' | 'revoked'; accountExists: boolean }

export function AcceptInvitePage() {
  const { t } = useTranslation();
  const toast = useToast();
  const { status, me, switchOrganization, logout } = useSession();
  const navigate = useNavigate();
  const href = useRouterState({ select: (s) => s.location.href });
  const { org, token } = useSearch({ strict: false }) as { org?: string; token?: string };
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  const preview = useQuery({
    queryKey: ['invite-preview', org, token],
    queryFn: () => api.get<Preview>(`/invitations/preview?org=${encodeURIComponent(org!)}&token=${encodeURIComponent(token!)}`),
    enabled: !!org && !!token,
    retry: false,
  });

  async function accept() {
    setPending(true);
    setError(undefined);
    try {
      await api.post('/invitations/accept', { tenantId: org, token });
      await switchOrganization(org!);
      toast(t('auth.inviteAccepted', { org: preview.data?.organizationName }));
      await navigate({ to: '/' });
    } catch (e) {
      setError(errorMessage(t, e));
    } finally {
      setPending(false);
    }
  }

  let body;
  if (!org || !token) body = <Alert tone="error">{t('auth.missingToken')}</Alert>;
  else if (preview.isPending || status === 'loading') body = <Spinner />;
  else if (preview.isError) body = <Alert tone="error">{errorMessage(t, preview.error)}</Alert>;
  else {
    const p = preview.data!;
    if (p.status !== 'valid') body = <Alert tone="warning">{t(`auth.inviteStatus_${p.status}`)}</Alert>;
    else if (status === 'anonymous') {
      body = (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">{t('auth.inviteText', { org: p.organizationName, email: p.email })}</p>
          <Alert tone="info">{t('auth.inviteLoginFirst', { email: p.email })}</Alert>
          <div className="flex gap-2">
            <Link to="/login" search={{ redirect: href }} className="flex-1"><Button variant={p.accountExists ? 'primary' : 'secondary'} className="w-full justify-center">{t('auth.login')}</Button></Link>
            <Link to="/register" search={{ redirect: href, email: p.email }} className="flex-1"><Button variant={p.accountExists ? 'secondary' : 'primary'} className="w-full justify-center">{t('auth.register')}</Button></Link>
          </div>
        </div>
      );
    } else if (me && me.user.email.toLowerCase() !== p.email.toLowerCase()) {
      body = (
        <div className="space-y-4">
          <Alert tone="warning">{t('auth.inviteWrongAccount', { current: me.user.email, email: p.email })}</Alert>
          <Button variant="secondary" onClick={() => void logout()}>{t('nav.logout')}</Button>
        </div>
      );
    } else {
      body = (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">{t('auth.inviteText', { org: p.organizationName, email: p.email })}</p>
          {error && <Alert tone="error">{error}</Alert>}
          <Button className="w-full justify-center" loading={pending} onClick={() => void accept()}>{t('auth.inviteAccept')}</Button>
        </div>
      );
    }
  }
  return <AuthLayout title={t('auth.inviteTitle')}>{body}</AuthLayout>;
}
