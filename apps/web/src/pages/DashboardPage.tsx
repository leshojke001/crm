import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Building2, MailPlus, ShieldCheck, Users } from 'lucide-react';
import { DASHBOARD_PERIODS, type DashboardPeriod } from '@crm/shared';
import { Alert, Badge, Card, PageHeader } from '@/components/ui/misc';
import { Select } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Dashboard, Invitation, Member, Role } from '@/lib/types';
import { Kpi } from './dashboard/Kpi';
import { LOCALE_NAMES } from '@/i18n';
import type { Locale } from '@crm/shared';

function Stat({ label, value, icon: Icon, to }: { label: string; value: number | undefined; icon: typeof Users; to: string }) {
  return (
    <Link to={to} className="group">
      <Card className="flex items-center gap-4 p-5 transition-shadow group-hover:shadow-md">
        <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-brand-50 text-brand-600"><Icon className="h-5 w-5" /></span>
        <div>
          <div className="text-2xl font-semibold text-slate-900">{value ?? '…'}</div>
          <div className="text-sm text-slate-500">{label}</div>
        </div>
      </Card>
    </Link>
  );
}

export function DashboardPage() {
  const { t, i18n } = useTranslation();
  const { me, can } = useSession();
  const [resent, setResent] = useState(false);
  const [period, setPeriod] = useState<DashboardPeriod>(() => (localStorage.getItem('dashboard.period') as DashboardPeriod | null) ?? '30d');
  const kpi = useQuery({ queryKey: ['dashboard', period], queryFn: () => api.get<Dashboard>(`/dashboard?period=${period}`), placeholderData: (prev) => prev });
  const members = useQuery({ queryKey: ['members', ''], queryFn: () => api.get<Member[]>('/members'), enabled: can('team.member.read') });
  const invites = useQuery({ queryKey: ['invitations'], queryFn: () => api.get<Invitation[]>('/invitations'), enabled: can('team.member.invite') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<Role[]>('/roles'), enabled: can('team.role.read') });
  const org = me!.current!.organization;
  const fmt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });

  return (
    <>
      <PageHeader
        title={t('dashboard.hello', { name: me!.user.fullName.split(' ')[0] })} subtitle={org.name}
        actions={
          <label className="flex items-center gap-2 text-sm text-slate-500">
            {t('dashboard.period')}
            <Select className="w-44" value={period} onChange={(e) => { const p = e.target.value as DashboardPeriod; setPeriod(p); localStorage.setItem('dashboard.period', p); }}>
              {DASHBOARD_PERIODS.map((p) => <option key={p} value={p}>{t(`dashboard.period_${p}`)}</option>)}
            </Select>
          </label>
        }
      />
      {!me!.user.emailVerified && (
        <Alert tone="warning" className="mb-6">
          <span>{resent ? t('dashboard.resent') : t('dashboard.verifyBanner', { email: me!.user.email })}</span>
          {!resent && <button className="ml-2 font-medium underline" onClick={() => void api.post('/auth/resend-verification').then(() => setResent(true))}>{t('dashboard.resend')}</button>}
        </Alert>
      )}
      {kpi.error ? <Alert tone="error" className="mb-6">{errorMessage(t, kpi.error)}</Alert> : <Kpi data={kpi.data} />}

      <h2 className="mb-3 mt-8 text-sm font-semibold uppercase tracking-wide text-slate-500">{t('dashboard.teamAndOrg')}</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {can('team.member.read') && <Stat label={t('dashboard.activeMembers')} value={members.data?.filter((m) => m.status === 'active').length} icon={Users} to="/team" />}
        {can('team.member.invite') && <Stat label={t('dashboard.pendingInvites')} value={invites.data?.length} icon={MailPlus} to="/team" />}
        {can('team.role.read') && <Stat label={t('dashboard.roles')} value={roles.data?.length} icon={ShieldCheck} to="/roles" />}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <h2 className="mb-4 flex items-center gap-2 font-semibold text-slate-900"><Building2 className="h-5 w-5 text-slate-400" /> {t('dashboard.organization')}</h2>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <div><dt className="text-slate-500">{t('org.name')}</dt><dd className="font-medium">{org.name}</dd></div>
            <div><dt className="text-slate-500">{t('org.status')}</dt><dd><Badge tone={org.status === 'active' ? 'green' : 'brand'}>{t(`org.status_${org.status}`)}</Badge></dd></div>
            <div><dt className="text-slate-500">{t('org.baseCurrency')}</dt><dd className="font-medium">{org.baseCurrency}</dd></div>
            <div><dt className="text-slate-500">{t('org.defaultLocale')}</dt><dd className="font-medium">{LOCALE_NAMES[org.defaultLocale as Locale] ?? org.defaultLocale}</dd></div>
            <div><dt className="text-slate-500">{t('org.timezone')}</dt><dd className="font-medium">{org.timezone}</dd></div>
            <div><dt className="text-slate-500">{t('org.created')}</dt><dd className="font-medium">{fmt.format(new Date(org.createdAt))}</dd></div>
          </dl>
        </Card>
        <Card className="p-5">
          <h2 className="mb-3 font-semibold text-slate-900">{t('dashboard.quick')}</h2>
          <div className="flex flex-col gap-1">
            {can('team.member.invite') && <QuickLink to="/team" search={{ invite: true }} label={t('dashboard.inviteSomeone')} />}
            {can('team.role.manage') && <QuickLink to="/roles" label={t('dashboard.setupRoles')} />}
            {can('org.settings.update') && <QuickLink to="/settings" label={t('dashboard.editOrg')} />}
            <QuickLink to="/profile" label={t('nav.profile')} />
          </div>
        </Card>
      </div>
    </>
  );
}

function QuickLink({ to, label, search }: { to: string; label: string; search?: Record<string, unknown> }) {
  return (
    <Link to={to} search={search} className="flex items-center justify-between rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">
      {label} <ArrowRight className="h-4 w-4 text-slate-400" />
    </Link>
  );
}
