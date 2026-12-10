import { useEffect, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import { createOrganizationSchema } from '@crm/shared';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { Alert, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Organization } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { OrgFields, type OrgValues } from './OrgForm';

/** Shown when the user has no organization selected: pick one of theirs or create a new one. */
export function OnboardingPage() {
  const { t, i18n } = useTranslation();
  const { status, me, switchOrganization } = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { new?: boolean };
  const [v, setV] = useState<OrgValues>({ name: '', baseCurrency: 'UAH', defaultLocale: i18n.language, timezone: 'Europe/Kyiv' });
  const form = useForm(createOrganizationSchema, async (d) => {
    const org = await api.post<Organization>('/organizations', d);
    await switchOrganization(org.id);
    await navigate({ to: '/' });
  });

  useEffect(() => {
    if (status === 'anonymous') void navigate({ to: '/login', replace: true });
  }, [status, navigate]);
  if (status !== 'authenticated' || !me) return <Spinner className="min-h-full" />;

  const others = me.organizations.filter((o) => o.id !== me.current?.organization.id);
  return (
    <AuthLayout title={t('onboarding.title')} subtitle={t('onboarding.subtitle')}
      footer={me.current ? <button className="font-medium text-brand-600 hover:underline" onClick={() => void navigate({ to: '/' })}>{t('common.back')}</button> : undefined}>
      {!search.new && others.length > 0 && (
        <div className="mb-6">
          <h2 className="mb-2 text-sm font-medium text-slate-700">{t('onboarding.choose')}</h2>
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {others.map((o) => (
              <li key={o.id}>
                <button className="flex w-full items-center justify-between px-4 py-3 text-left text-sm hover:bg-slate-50"
                  onClick={() => void switchOrganization(o.id).then(() => navigate({ to: '/' }))}>
                  <span className="font-medium text-slate-800">{o.name}</span>
                  <ChevronRight className="h-4 w-4 text-slate-400" />
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-center text-xs uppercase tracking-wide text-slate-400">{t('onboarding.or')}</p>
        </div>
      )}
      <form className="space-y-4" noValidate onSubmit={(e) => void form.handle(v, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <OrgFields v={v} set={(k, value) => setV((x) => ({ ...x, [k]: value }))} errors={form.fields} />
        <Button type="submit" className="w-full justify-center" loading={form.pending}>{t('common.create')}</Button>
      </form>
    </AuthLayout>
  );
}
