import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { emailSchema } from '@crm/shared';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { useForm } from '@/lib/use-form';
import { useSession } from '@/lib/session';

const schema = z.object({ email: emailSchema, password: z.string().min(1, 'required') });

/** Only same-site relative paths are accepted as a post-login redirect (no open redirects). */
export function safeRedirect(path: unknown): string {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return '/';
  return /^\/(login|register)(\/|\?|$)/.test(path) ? '/' : path;
}

export function LoginPage() {
  const { t } = useTranslation();
  const { login } = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { redirect?: string };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const form = useForm(schema, async (d) => {
    await login(d.email, d.password);
    await navigate({ href: safeRedirect(search.redirect) });
  });

  return (
    <AuthLayout title={t('auth.loginTitle')} subtitle={t('auth.loginSubtitle')}
      footer={<>{t('auth.noAccount')} <Link to="/register" search={search.redirect ? { redirect: search.redirect } : {}} className="font-medium text-brand-600 hover:underline">{t('auth.register')}</Link></>}>
      <form className="space-y-4" noValidate onSubmit={(e) => void form.handle({ email, password }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('auth.email')} error={form.fields.email}>
          {(p) => <Input {...p} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />}
        </Field>
        <Field label={t('auth.password')} error={form.fields.password}>
          {(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <div className="flex justify-end">
          <Link to="/forgot-password" className="text-sm text-brand-600 hover:underline">{t('auth.forgot')}</Link>
        </div>
        <Button type="submit" className="w-full justify-center" loading={form.pending}>{t('auth.login')}</Button>
      </form>
    </AuthLayout>
  );
}
