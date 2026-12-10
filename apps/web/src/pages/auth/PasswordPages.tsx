import { useState } from 'react';
import { Link, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { emailSchema, passwordSchema } from '@crm/shared';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { useForm } from '@/lib/use-form';

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const form = useForm(z.object({ email: emailSchema }), async (d) => {
    await api.post('/auth/forgot-password', d);
    setSent(true);
  });
  return (
    <AuthLayout title={t('auth.forgotTitle')} subtitle={t('auth.forgotSubtitle')}
      footer={<Link to="/login" className="font-medium text-brand-600 hover:underline">{t('auth.toLogin')}</Link>}>
      {sent ? <Alert tone="success">{t('auth.forgotSent')}</Alert> : (
        <form className="space-y-4" noValidate onSubmit={(e) => void form.handle({ email }, e)}>
          {form.error && <Alert tone="error">{form.error}</Alert>}
          <Field label={t('auth.email')} error={form.fields.email}>
            {(p) => <Input {...p} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />}
          </Field>
          <Button type="submit" className="w-full justify-center" loading={form.pending}>{t('auth.sendLink')}</Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const { token } = useSearch({ strict: false }) as { token?: string };
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const form = useForm(z.object({ password: passwordSchema }), async (d) => {
    await api.post('/auth/reset-password', { token, password: d.password });
    setDone(true);
  });
  return (
    <AuthLayout title={t('auth.resetTitle')}
      footer={<Link to="/login" className="font-medium text-brand-600 hover:underline">{t('auth.toLogin')}</Link>}>
      {!token ? <Alert tone="error">{t('auth.missingToken')}</Alert> : done ? <Alert tone="success">{t('auth.resetDone')}</Alert> : (
        <form className="space-y-4" noValidate onSubmit={(e) => void form.handle({ password }, e)}>
          {form.error && <Alert tone="error">{form.error}</Alert>}
          <Field label={t('auth.newPassword')} hint={t('auth.passwordHint')} error={form.fields.password}>
            {(p) => <Input {...p} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />}
          </Field>
          <Button type="submit" className="w-full justify-center" loading={form.pending}>{t('common.save')}</Button>
        </form>
      )}
    </AuthLayout>
  );
}
