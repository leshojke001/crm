import { useEffect, useRef, useState } from 'react';
import { Link, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Alert, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';

export function VerifyEmailPage() {
  const { t } = useTranslation();
  const { status, refreshMe } = useSession();
  const { token } = useSearch({ strict: false }) as { token?: string };
  const [state, setState] = useState<{ kind: 'pending' | 'ok' | 'error'; message?: string }>({ kind: 'pending' });
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true; // the token is single-use: never send it twice (React strict mode)
    api.post('/auth/verify-email', { token })
      .then(() => { setState({ kind: 'ok' }); if (status === 'authenticated') void refreshMe(); })
      .catch((e) => setState({ kind: 'error', message: errorMessage(t, e) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per token
  }, [token]);

  const next = status === 'authenticated'
    ? <Link to="/" className="font-medium text-brand-600 hover:underline">{t('auth.toApp')}</Link>
    : <Link to="/login" className="font-medium text-brand-600 hover:underline">{t('auth.toLogin')}</Link>;

  return (
    <AuthLayout title={t('auth.verifyTitle')} footer={next}>
      {!token ? <Alert tone="error">{t('auth.missingToken')}</Alert>
        : state.kind === 'pending' ? <Spinner label={t('auth.verifying')} />
        : state.kind === 'ok' ? <Alert tone="success">{t('auth.verified')}</Alert>
        : <Alert tone="error">{state.message}</Alert>}
    </AuthLayout>
  );
}
