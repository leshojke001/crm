import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CreditCard, Users } from 'lucide-react';
import { Alert, Badge, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { BillingOverview } from '@/lib/types';
import { cn } from '@/lib/utils';
import { FeatureList, PlanPrice, SubscriptionBadge, useDate } from './common';

/** The organization's plan, what it includes, its limits, and the plans offered by the platform. */
export function BillingPage() {
  const { t } = useTranslation();
  const date = useDate();
  const q = useQuery({ queryKey: ['billing'], queryFn: () => api.get<BillingOverview>('/billing') });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const { subscription: sub, plans, usage, features } = q.data;
  const others = plans.filter((p) => p.id !== sub?.plan.id);
  return (
    <>
      <PageHeader title={t('billing.title')} subtitle={t('billing.subtitle')} />
      <Card className="p-6" data-testid="current-plan">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><CreditCard className="h-5 w-5" /></span>
            <div>
              <div className="text-sm text-slate-500">{t('billing.currentPlan')}</div>
              {sub ? (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-lg font-semibold text-slate-900">{sub.plan.name}<SubscriptionBadge status={sub.status} /></div>
                  <PlanPrice plan={sub.plan} className="text-sm text-slate-700" />
                  <p className="mt-1 text-sm text-slate-600">
                    {sub.paidUntil ? t(sub.status === 'trial' ? 'billing.trialUntil' : 'billing.paidUntil', { date: date(sub.paidUntil) }) : t('billing.openEnded')}
                    {' · '}{t(`billing.period_${sub.period}`)}
                  </p>
                </>
              ) : (
                <>
                  <div className="text-lg font-semibold text-slate-900">{t('billing.noPlan')}</div>
                  <p className="mt-1 text-sm text-slate-600">{t('billing.noPlanHint')}</p>
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-4 py-2 text-sm text-slate-700" data-testid="members-usage">
            <Users className="h-4 w-4 text-slate-500" />
            {usage.maxMembers ? t('billing.membersOf', { n: usage.members, max: usage.maxMembers }) : t('billing.membersUnlimited', { n: usage.members })}
          </div>
        </div>
        <h3 className="mb-2 mt-6 text-sm font-semibold text-slate-900">{t('billing.included')}</h3>
        <FeatureList features={features} />
        <p className="mt-3 text-xs text-slate-500">{t('billing.coreAlways')}</p>
      </Card>

      {others.length > 0 && (
        <>
          <h2 className="mb-3 mt-8 text-base font-semibold text-slate-900">{t('billing.otherPlans')}</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {others.map((p) => (
              <Card key={p.id} className={cn('flex flex-col p-5')} data-testid="offered-plan">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">{p.name}</span>
                  {p.trialDays > 0 && <Badge tone="brand">{t('billing.trialDays', { n: p.trialDays })}</Badge>}
                </div>
                <PlanPrice plan={p} className="mt-1 text-lg font-semibold text-slate-900" />
                {p.description && <p className="mt-1 text-sm text-slate-600">{p.description}</p>}
                <p className="mt-2 text-sm text-slate-600">{p.maxMembers ? t('billing.upToMembers', { n: p.maxMembers }) : t('billing.anyMembers')}</p>
                <FeatureList features={p.features} className="mt-3 sm:grid-cols-1" />
              </Card>
            ))}
          </div>
          <p className="mt-4 text-sm text-slate-600">{t('billing.changeHint')}</p>
        </>
      )}
    </>
  );
}
