import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { CreditCard, FileText, Users, Wallet } from 'lucide-react';
import type { BillingPeriod } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Balance, BillingInvoice, BillingOverview, Plan } from '@/lib/types';
import { cn } from '@/lib/utils';
import { FeatureList, InvoiceStatusBadge, InvoiceSubject, PlanPrice, SubscriptionBadge, useDate, useMoney } from './common';

/** The organization's plan, what it includes, its limits, and the plans offered by the platform. */
export function BillingPage() {
  const { t } = useTranslation();
  const date = useDate();
  const q = useQuery({ queryKey: ['billing'], queryFn: () => api.get<BillingOverview>('/billing') });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const { subscription: sub, plans, usage, features, invoices, status } = q.data;
  const others = plans.filter((p) => p.id !== sub?.plan.id);
  return (
    <>
      <PageHeader title={t('billing.title')} subtitle={t('billing.subtitle')} />
      {status === 'suspended' && <Alert tone="error" className="mb-4">{t('billing.suspendedHint')}</Alert>}
      {status === 'past_due' && <Alert tone="warning" className="mb-4">{t('billing.pastDueHint')}</Alert>}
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
        {sub && <RequestInvoice plan={sub.plan} label={t('billing.renew')} />}
        <h3 className="mb-2 mt-6 text-sm font-semibold text-slate-900">{t('billing.included')}</h3>
        <FeatureList features={features} />
        <p className="mt-3 text-xs text-slate-500">{t('billing.coreAlways')}</p>
      </Card>

      <BalanceCard />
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
                <div className="mt-auto pt-4"><RequestInvoice plan={p} label={t('billing.choose')} /></div>
              </Card>
            ))}
          </div>
          <p className="mt-4 text-sm text-slate-600">{t('billing.changeHint')}</p>
        </>
      )}
      {invoices.length > 0 && <Invoices invoices={invoices} />}
    </>
  );
}

/** Period choice and "Get an invoice": the invoice opens ready to print or pay by bank transfer. */
function RequestInvoice({ plan, label }: { plan: Plan; label: string }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const [period, setPeriod] = useState<BillingPeriod>('month');
  const issue = useMutation({
    mutationFn: () => api.post<BillingInvoice>('/billing/invoices', { planId: plan.id, period }),
    onSuccess: (inv) => void navigate({ to: '/billing/invoices/$id', params: { id: inv.id } }),
  });
  if (!can('org.settings.update') || plan.priceMonth <= 0) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {plan.priceYear != null && (
        <Select value={period} onChange={(e) => setPeriod(e.target.value as BillingPeriod)} aria-label={t('billing.periodLabel')} className="w-auto">
          <option value="month">{t('billing.forMonth')}</option><option value="year">{t('billing.forYear')}</option>
        </Select>
      )}
      <Button variant="secondary" loading={issue.isPending} onClick={() => issue.mutate()}><FileText className="h-4 w-4" />{label}</Button>
      {issue.isError && <span className="text-sm text-red-600">{errorMessage(t, issue.error)}</span>}
    </div>
  );
}

function Invoices({ invoices }: { invoices: BillingInvoice[] }) {
  const { t } = useTranslation();
  const date = useDate();
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const cancel = useMutation({
    mutationFn: (id: string) => api.post(`/billing/invoices/${id}/cancel`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['billing'] }),
    onError: (e) => toast(errorMessage(t, e)),
  });
  return (
    <>
      <h2 className="mb-3 mt-8 text-base font-semibold text-slate-900">{t('billing.invoices')}</h2>
      <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-slate-500">
            <tr className="border-b border-slate-200">
              <th className="px-4 py-2">{t('billing.number')}</th><th className="px-4 py-2">{t('billing.planAndPeriod')}</th>
              <th className="px-4 py-2 text-right">{t('billing.amount')}</th><th className="px-4 py-2">{t('billing.statusCol')}</th><th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {invoices.map((i) => (
              <tr key={i.id} className="border-b border-slate-100 last:border-0" data-testid="billing-invoice-row">
                <td className="px-4 py-3"><Link to="/billing/invoices/$id" params={{ id: i.id }} className="font-medium text-brand-700 hover:underline">{i.number}</Link><div className="text-xs text-slate-500">{date(i.issuedOn)}</div></td>
                <td className="px-4 py-3"><InvoiceSubject invoice={i} /></td>
                <td className="px-4 py-3 text-right tabular-nums"><Amount value={i.amount} currency={i.currency} /></td>
                <td className="px-4 py-3"><InvoiceStatusBadge status={i.status} />{i.status === 'issued' && <div className="text-xs text-slate-500">{t('billing.dueOn', { date: date(i.dueOn) })}</div>}</td>
                <td className="px-4 py-3 text-right">
                  {i.status === 'issued' && can('org.settings.update') && <Button variant="ghost" size="sm" loading={cancel.isPending && cancel.variables === i.id} onClick={() => cancel.mutate(i.id)}>{t('billing.cancelInvoice')}</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}

function Amount({ value, currency }: { value: number; currency: string }) {
  return <>{useMoney(currency)(value)}</>;
}

/** Prepaid balance for paid services (SMS): amount, prices, top-up by invoice, history. */
function BalanceCard() {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['billing', 'balance'], queryFn: () => api.get<Balance>('/billing/balance') });
  const [amount, setAmount] = useState('');
  const topup = useMutation({
    mutationFn: () => api.post<BillingInvoice>('/billing/topups', { amount: amount.replace(/\s/g, '') }),
    onSuccess: (inv) => void navigate({ to: '/billing/invoices/$id', params: { id: inv.id } }),
  });
  const money = useMoney(q.data?.currency ?? 'UAH');
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  if (q.isPending) return null;
  if (q.isError) return <Alert tone="error" className="mt-6">{errorMessage(t, q.error)}</Alert>;
  const b = q.data;
  return (
    <Card className="mt-6 p-6" data-testid="balance-card">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-emerald-50 text-emerald-700"><Wallet className="h-5 w-5" /></span>
          <div>
            <div className="text-sm text-slate-500">{t('billing.balance')}</div>
            <div className={cn('text-2xl font-semibold tabular-nums', b.balance < 0 ? 'text-red-600' : 'text-slate-900')} data-testid="balance-amount">{money(b.balance)}</div>
            <p className="mt-1 text-sm text-slate-600">{t('billing.balanceHint')}</p>
            <p className="text-sm text-slate-600">{b.prices.sms != null ? t('billing.smsPrice', { price: money(b.prices.sms) }) : t('billing.smsNotPriced')}</p>
            {b.overdraftLimit > 0 && <p className="text-sm text-slate-600">{t('billing.overdraft', { amount: money(b.overdraftLimit) })}</p>}
          </div>
        </div>
        {can('org.settings.update') && (
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); topup.mutate(); }}>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder={t('billing.topupPlaceholder', { min: money(b.minTopup) })} aria-label={t('billing.topupAmount')} className="w-44" />
            <Button type="submit" variant="secondary" loading={topup.isPending} disabled={!amount.trim()}><FileText className="h-4 w-4" />{t('billing.topup')}</Button>
            {topup.isError && <span className="w-full text-sm text-red-600">{errorMessage(t, topup.error)}</span>}
          </form>
        )}
      </div>
      {b.transactions.length > 0 && (
        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr className="border-b border-slate-200"><th className="py-2 pr-4">{t('billing.when')}</th><th className="py-2 pr-4">{t('billing.operation')}</th><th className="py-2 text-right">{t('billing.amount')}</th></tr>
            </thead>
            <tbody>
              {b.transactions.map((x) => (
                <tr key={x.id} className="border-b border-slate-100 last:border-0" data-testid="balance-tx">
                  <td className="whitespace-nowrap py-2 pr-4 text-slate-600">{when.format(new Date(x.createdAt))}</td>
                  <td className="py-2 pr-4">{t(`billing.tx_${x.kind}`)} · <span className="text-slate-600">{x.description}</span>{x.quantity != null && x.unitPrice != null && <span className="text-xs text-slate-500"> ({x.quantity} × {money(x.unitPrice)})</span>}</td>
                  <td className={cn('py-2 text-right tabular-nums', x.amount < 0 ? 'text-red-600' : 'text-emerald-700')}>{x.amount > 0 ? '+' : ''}{money(x.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
