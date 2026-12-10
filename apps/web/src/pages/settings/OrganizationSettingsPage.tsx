import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { updateOrganizationSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Organization } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { OrgFields, type OrgValues } from '../OrgForm';

export function OrganizationSettingsPage() {
  const { t } = useTranslation();
  const { can, refreshMe } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const org = useQuery({ queryKey: ['organization'], queryFn: () => api.get<Organization>('/organization') });
  const [v, setV] = useState<OrgValues | null>(null);
  useEffect(() => { if (org.data) setV({ name: org.data.name, baseCurrency: org.data.baseCurrency, defaultLocale: org.data.defaultLocale, timezone: org.data.timezone }); }, [org.data]);
  const editable = can('org.settings.update');
  const form = useForm(updateOrganizationSchema, async (d) => {
    await api.patch('/organization', d);
    await Promise.all([qc.invalidateQueries({ queryKey: ['organization'] }), refreshMe()]);
    toast(t('common.saved'));
  });

  return (
    <>
      <PageHeader title={t('org.settingsTitle')} subtitle={t('org.settingsSubtitle')} />
      <Card className="max-w-2xl p-6">
        {!v ? <Spinner /> : (
          <form className="space-y-5" noValidate onSubmit={(e) => void form.handle(v, e)}>
            {form.error && <Alert tone="error">{form.error}</Alert>}
            <OrgFields v={v} set={(k, value) => setV({ ...v, [k]: value })} errors={form.fields} disabled={!editable} />
            <div className="text-sm text-slate-500">{t('org.slug')}: <span className="font-mono text-slate-700">{org.data?.slug}</span></div>
            {editable && <div className="flex justify-end"><Button type="submit" loading={form.pending}>{t('common.save')}</Button></div>}
          </form>
        )}
      </Card>
    </>
  );
}
