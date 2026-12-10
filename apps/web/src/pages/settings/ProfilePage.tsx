import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { passwordSchema, SUPPORTED_LOCALES, updateProfileSchema, type Locale } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, PageHeader } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { LOCALE_NAMES, setLocale } from '@/i18n';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useForm } from '@/lib/use-form';

export function ProfilePage() {
  const { t } = useTranslation();
  const { me, refreshMe } = useSession();
  const toast = useToast();
  const u = me!.user;
  const [v, setV] = useState({ fullName: u.fullName, phone: u.phone ?? '', locale: u.locale });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });

  const profile = useForm(updateProfileSchema, async (d) => {
    await api.patch('/me', d);
    if (d.locale) await setLocale(d.locale as Locale);
    await refreshMe();
    toast(t('common.saved'));
  });
  const password = useForm(z.object({ currentPassword: z.string().min(1, 'required'), newPassword: passwordSchema }), async (d) => {
    await api.post('/auth/change-password', d);
    setPw({ currentPassword: '', newPassword: '' });
    toast(t('profile.passwordChanged'));
  });

  return (
    <>
      <PageHeader title={t('profile.title')} subtitle={t('profile.subtitle')} />
      <div className="grid max-w-4xl gap-6 lg:grid-cols-2">
        <Card className="p-6">
          <form className="space-y-4" noValidate onSubmit={(e) => void profile.handle({ fullName: v.fullName, locale: v.locale, phone: v.phone.trim() || null }, e)}>
            {profile.error && <Alert tone="error">{profile.error}</Alert>}
            <div className="text-sm">
              <div className="text-slate-500">{t('auth.email')}</div>
              <div className="flex items-center gap-2 font-medium">{u.email}
                <Badge tone={u.emailVerified ? 'green' : 'amber'}>{u.emailVerified ? t('profile.emailVerified') : t('profile.emailNotVerified')}</Badge>
              </div>
            </div>
            <Field label={t('auth.fullName')} error={profile.fields.fullName}>
              {(p) => <Input {...p} value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} />}
            </Field>
            <Field label={t('profile.phone')} optional={t('common.optional')} error={profile.fields.phone}>
              {(p) => <Input {...p} type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} />}
            </Field>
            <Field label={t('profile.language')}>
              {(p) => <Select {...p} value={v.locale} onChange={(e) => setV({ ...v, locale: e.target.value })}>
                {SUPPORTED_LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
              </Select>}
            </Field>
            <div className="flex justify-end"><Button type="submit" loading={profile.pending}>{t('common.save')}</Button></div>
          </form>
        </Card>
        <Card className="p-6">
          <h2 className="mb-4 font-semibold text-slate-900">{t('profile.passwordTitle')}</h2>
          <form className="space-y-4" noValidate onSubmit={(e) => void password.handle(pw, e)}>
            {password.error && <Alert tone="error">{password.error}</Alert>}
            <Field label={t('profile.currentPassword')} error={password.fields.currentPassword}>
              {(p) => <Input {...p} type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />}
            </Field>
            <Field label={t('auth.newPassword')} hint={t('auth.passwordHint')} error={password.fields.newPassword}>
              {(p) => <Input {...p} type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />}
            </Field>
            <div className="flex justify-end"><Button type="submit" loading={password.pending}>{t('common.save')}</Button></div>
          </form>
        </Card>
      </div>
    </>
  );
}
