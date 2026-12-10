import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { emailSchema, passwordSchema, type Locale } from '@crm/shared';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { useForm } from '@/lib/use-form';
import { useSession } from '@/lib/session';
import { safeRedirect } from './LoginPage';

export function RegisterPage() {
  const { t, i18n } = useTranslation();
  const { register } = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { redirect?: string; email?: string };
  // Joining by invitation: the company is created later (or not at all).
  const joining = safeRedirect(search.redirect).startsWith('/invite');
  const [v, setV] = useState({ fullName: '', email: search.email ?? '', password: '', company: '' });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  const schema = z.object({
    fullName: z.string().trim().min(2, 'too_short'),
    email: emailSchema,
    password: passwordSchema,
    company: joining ? z.string().optional() : z.string().trim().min(2, 'too_short'),
  });
  const form = useForm(schema, async (d) => {
    await register({
      fullName: d.fullName, email: d.email, password: d.password, locale: i18n.language as Locale,
      ...(d.company ? { organization: { name: d.company, defaultLocale: i18n.language as Locale } } : {}),
    });
    await navigate({ href: safeRedirect(search.redirect) });
  });
  const err = (k: string) => form.fields[k] ?? form.fields[k === 'company' ? 'organization.name' : k];

  return (
    <AuthLayout title={t('auth.registerTitle')} subtitle={joining ? undefined : t('auth.registerSubtitle')}
      footer={<>{t('auth.haveAccount')} <Link to="/login" search={search.redirect ? { redirect: search.redirect } : {}} className="font-medium text-brand-600 hover:underline">{t('auth.login')}</Link></>}>
      <form className="space-y-4" noValidate onSubmit={(e) => void form.handle(v, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('auth.fullName')} error={err('fullName')}>
          {(p) => <Input {...p} autoComplete="name" value={v.fullName} onChange={set('fullName')} autoFocus />}
        </Field>
        <Field label={t('auth.email')} error={err('email')}>
          {(p) => <Input {...p} type="email" autoComplete="email" value={v.email} onChange={set('email')} readOnly={joining && !!search.email} />}
        </Field>
        <Field label={t('auth.password')} hint={t('auth.passwordHint')} error={err('password')}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" value={v.password} onChange={set('password')} />}
        </Field>
        {!joining && (
          <Field label={t('auth.company')} hint={t('auth.companyHint')} error={err('company')}>
            {(p) => <Input {...p} autoComplete="organization" value={v.company} onChange={set('company')} />}
          </Field>
        )}
        <Button type="submit" className="w-full justify-center" loading={form.pending}>{t('auth.register')}</Button>
      </form>
    </AuthLayout>
  );
}
