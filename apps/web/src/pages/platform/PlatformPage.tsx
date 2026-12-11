import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import { Pencil, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { balanceAdjustmentSchema, BILLING_INVOICE_STATUSES, BILLING_PERIODS, createPlanSchema, FEATURE_CODES, payBillingInvoiceSchema, platformSettingsSchema, SUBSCRIPTION_STATUSES, SUPPORTED_CURRENCIES, setSubscriptionSchema, updatePlanSchema, type BillingInvoiceStatus, type BillingPeriod, type Feature, type PlatformSettings } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Balance, BillingInvoice, Plan, PlatformLogEntry, PlatformOrganization } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { cn } from '@/lib/utils';
import { InvoiceDocument } from '../billing/InvoiceDocument';
import { InvoiceStatusBadge, InvoiceSubject, PlanPrice, SubscriptionBadge, useDate, useMoney } from '../billing/common';

type Tab = 'organizations' | 'invoices' | 'plans' | 'settings' | 'log';
const usePlans = () => useQuery({ queryKey: ['platform', 'plans'], queryFn: () => api.get<Plan[]>('/platform/plans') });

/** The platform owner's panel: plans with their prices and features, and the organizations on them. */
export function PlatformPage() {
  const { t } = useTranslation();
  const { me } = useSession();
  const [tab, setTab] = useState<Tab>('organizations');
  if (!me?.user.platformAdmin) return <Alert tone="warning">{t('errors.platform_admin_required')}</Alert>;
  return (
    <>
      <PageHeader title={t('platform.title')} subtitle={t('platform.subtitle')} />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { id: 'organizations', label: t('platform.organizations') }, { id: 'invoices', label: t('platform.invoices') }, { id: 'plans', label: t('platform.plans') },
        { id: 'settings', label: t('platform.settings') }, { id: 'log', label: t('platform.log') },
      ]} />
      {tab === 'organizations' ? <OrganizationsTab /> : tab === 'invoices' ? <InvoicesTab /> : tab === 'plans' ? <PlansTab /> : tab === 'settings' ? <SettingsTab /> : <LogTab />}
    </>
  );
}

/** A subscription invoice opened from the platform panel. */
export function PlatformInvoice() {
  const { t } = useTranslation();
  const { me } = useSession();
  if (!me?.user.platformAdmin) return <Alert tone="warning">{t('errors.platform_admin_required')}</Alert>;
  return <InvoiceDocument admin />;
}

// ---------------------------------------------------------------- plans
function PlansTab() {
  const { t } = useTranslation();
  const plans = usePlans();
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Plan | null>(null);
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: (p: Plan) => api.delete(`/platform/plans/${p.id}`),
    onSuccess: async () => { setDeleting(null); await qc.invalidateQueries({ queryKey: ['platform'] }); },
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-600">{t('platform.plansHint')}</p>
        <Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />{t('platform.addPlan')}</Button>
      </div>
      {plans.isPending ? <Spinner /> : plans.isError ? <Alert tone="error">{errorMessage(t, plans.error)}</Alert> : !plans.data.length ? <EmptyState>{t('platform.noPlans')}</EmptyState> : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr className="border-b border-slate-200">
                <th className="px-4 py-2">{t('platform.plan')}</th><th className="px-4 py-2">{t('platform.price')}</th>
                <th className="px-4 py-2">{t('platform.features')}</th><th className="px-4 py-2">{t('platform.maxMembers')}</th>
                <th className="px-4 py-2 text-right">{t('platform.subscribers')}</th><th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {plans.data.map((p) => (
                <tr key={p.id} className="border-b border-slate-100 last:border-0" data-testid="plan-row">
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                      {p.name}
                      {p.isDefault && <Badge tone="brand">{t('platform.default')}</Badge>}
                      {!p.isActive && <Badge>{t('platform.archived')}</Badge>}
                      {p.isActive && !p.isPublic && <Badge tone="amber">{t('platform.hidden')}</Badge>}
                    </div>
                    <div className="font-mono text-xs text-slate-500">{p.code}{p.trialDays > 0 && ` · ${t('billing.trialDays', { n: p.trialDays })}`}</div>
                  </td>
                  <td className="px-4 py-3"><PlanPrice plan={p} /></td>
                  <td className="px-4 py-3 text-slate-600">{p.features.length === FEATURE_CODES.length ? t('platform.allFeatures') : p.features.length ? p.features.map((f) => t(`billing.feature_${f}`)).join(', ') : t('platform.coreOnly')}</td>
                  <td className="px-4 py-3 tabular-nums">{p.maxMembers ?? '∞'}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{p.subscribers ?? 0}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    <Button variant="ghost" size="sm" onClick={() => setEditing(p)} aria-label={t('common.edit')}><Pencil className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="sm" onClick={() => setDeleting(p)} disabled={!!p.subscribers} aria-label={t('common.delete')} title={p.subscribers ? t('errors.plan_in_use') : undefined}><Trash2 className="h-4 w-4" /></Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {editing && <PlanDialog plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)} title={t('platform.deletePlan', { name: deleting?.name ?? '' })} confirmLabel={t('common.delete')}
        onConfirm={() => deleting && remove.mutate(deleting)} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} />
    </>
  );
}

function PlanDialog({ plan, onClose }: { plan: Plan | null; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({
    code: plan?.code ?? '', name: plan?.name ?? '', description: plan?.description ?? '', currency: plan?.currency ?? 'UAH',
    priceMonth: plan ? String(plan.priceMonth) : '', priceYear: plan?.priceYear != null ? String(plan.priceYear) : '',
    features: plan?.features ?? [...FEATURE_CODES], maxMembers: plan?.maxMembers != null ? String(plan.maxMembers) : '',
    trialDays: String(plan?.trialDays ?? 0), isPublic: plan?.isPublic ?? true, isActive: plan?.isActive ?? true, isDefault: plan?.isDefault ?? false, sort: String(plan?.sort ?? 100),
  });
  const form = useForm(plan ? updatePlanSchema : createPlanSchema, async (d) => {
    if (plan) await api.patch(`/platform/plans/${plan.id}`, d);
    else await api.post('/platform/plans', d);
    toast(t('common.saved'));
    await qc.invalidateQueries({ queryKey: ['platform'] });
    onClose();
  });
  const f = form.fields;
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const toggle = (code: Feature) => setV({ ...v, features: v.features.includes(code) ? v.features.filter((x) => x !== code) : [...v.features, code] });
  const int = (s: string) => (s.trim() === '' ? null : Number(s));
  const body = {
    ...(plan ? {} : { code: v.code }), name: v.name, description: v.description, currency: v.currency,
    priceMonth: v.priceMonth.replace(/\s/g, ''), priceYear: v.priceYear.trim() === '' ? null : v.priceYear.replace(/\s/g, ''),
    features: FEATURE_CODES.filter((c) => v.features.includes(c)), maxMembers: int(v.maxMembers), trialDays: int(v.trialDays) ?? 0,
    isPublic: v.isPublic, isActive: v.isActive, isDefault: v.isActive && v.isDefault, sort: int(v.sort) ?? 100,
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={plan ? t('platform.editPlan') : t('platform.addPlan')} wide
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="plan-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="plan-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle(body, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('platform.planName')} error={f.name}>{(p) => <Input {...p} name="name" value={v.name} maxLength={80} onChange={set('name')} autoFocus />}</Field>
          <Field label={t('platform.code')} hint={plan ? undefined : t('platform.codeHint')} error={f.code}>{(p) => <Input {...p} name="code" value={v.code} maxLength={40} onChange={set('code')} disabled={!!plan} className="font-mono" />}</Field>
        </div>
        <Field label={t('platform.description')} optional={t('common.optional')} error={f.description}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={v.description} onChange={set('description')} />}</Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('platform.priceMonth')} hint={t('platform.priceHint')} error={f.priceMonth}>{(p) => <Input {...p} name="priceMonth" inputMode="decimal" value={v.priceMonth} onChange={set('priceMonth')} />}</Field>
          <Field label={t('platform.priceYear')} optional={t('common.optional')} error={f.priceYear}>{(p) => <Input {...p} name="priceYear" inputMode="decimal" value={v.priceYear} onChange={set('priceYear')} />}</Field>
          <Field label={t('platform.currency')} error={f.currency}>{(p) => (
            <Select {...p} value={v.currency} onChange={set('currency')}>{SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
          )}</Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('platform.maxMembers')} hint={t('platform.maxMembersHint')} error={f.maxMembers}>{(p) => <Input {...p} name="maxMembers" inputMode="numeric" value={v.maxMembers} onChange={set('maxMembers')} />}</Field>
          <Field label={t('platform.trialDays')} error={f.trialDays}>{(p) => <Input {...p} name="trialDays" inputMode="numeric" value={v.trialDays} onChange={set('trialDays')} />}</Field>
          <Field label={t('platform.sort')} hint={t('platform.sortHint')} error={f.sort}>{(p) => <Input {...p} inputMode="numeric" value={v.sort} onChange={set('sort')} />}</Field>
        </div>
        <div>
          <div className="mb-1 text-sm font-medium text-slate-700">{t('platform.features')}</div>
          <p className="mb-2 text-xs text-slate-500">{t('billing.coreAlways')}</p>
          <div className="grid gap-1 sm:grid-cols-2">
            {FEATURE_CODES.map((c) => <Checkbox key={c} label={t(`billing.feature_${c}`)} checked={v.features.includes(c)} onChange={() => toggle(c)} data-feature={c} />)}
          </div>
        </div>
        <div className="grid gap-1 sm:grid-cols-3">
          <Checkbox label={t('platform.isPublic')} description={t('platform.isPublicHint')} checked={v.isPublic} onChange={(e) => setV({ ...v, isPublic: e.target.checked })} />
          <Checkbox label={t('platform.isActive')} description={t('platform.isActiveHint')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
          <Checkbox label={t('platform.isDefault')} description={t('platform.isDefaultHint')} checked={v.isActive && v.isDefault} disabled={!v.isActive} onChange={(e) => setV({ ...v, isDefault: e.target.checked })} />
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- organizations
function OrganizationsTab() {
  const { t } = useTranslation();
  const date = useDate();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<PlatformOrganization | null>(null);
  const [balanceOf, setBalanceOf] = useState<PlatformOrganization | null>(null);
  const settings = useQuery({ queryKey: ['platform', 'settings'], queryFn: () => api.get<PlatformSettings>('/platform/settings') });
  const balanceCurrency = settings.data?.balanceCurrency ?? 'UAH';
  const q = useQuery({
    queryKey: ['platform', 'organizations', search],
    queryFn: () => api.get<{ total: number; items: PlatformOrganization[] }>(`/platform/organizations?limit=200${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <div className="relative mb-4 max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('platform.searchOrgs')} className="pl-9" aria-label={t('platform.searchOrgs')} />
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : !q.data.items.length ? <EmptyState>{t('platform.noOrgs')}</EmptyState> : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr className="border-b border-slate-200">
                <th className="px-4 py-2">{t('platform.organization')}</th><th className="px-4 py-2">{t('platform.owner')}</th>
                <th className="px-4 py-2 text-right">{t('platform.members')}</th><th className="px-4 py-2">{t('platform.plan')}</th>
                <th className="px-4 py-2">{t('platform.paidUntil')}</th><th className="px-4 py-2 text-right">{t('billing.balance')}</th><th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((o) => (
                <tr key={o.id} className="border-b border-slate-100 last:border-0" data-testid="org-row">
                  <td className="px-4 py-3"><div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">{o.name}{o.status === 'suspended' && <Badge tone="red">{t('platform.suspended')}</Badge>}</div><div className="text-xs text-slate-500">{o.slug} · {date(o.createdAt)}</div></td>
                  <td className="px-4 py-3 text-slate-700">{o.ownerEmail ?? '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{o.members}</td>
                  <td className="px-4 py-3">{o.subscription ? <div className="flex flex-wrap items-center gap-2">{o.subscription.planName}<SubscriptionBadge status={o.subscription.status} /></div> : <span className="text-slate-500">{t('platform.noPlanAll')}</span>}</td>
                  <td className="px-4 py-3 tabular-nums">{o.subscription?.paidUntil ? date(o.subscription.paidUntil) : '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums"><Money value={o.balance} currency={balanceCurrency} /></td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    <Button variant="ghost" size="sm" onClick={() => setEditing(o)}>{t('platform.changePlan')}</Button>
                    <Button variant="ghost" size="sm" onClick={() => setBalanceOf(o)}>{t('billing.balance')}</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {q.data.total > q.data.items.length && <p className="px-4 py-2 text-xs text-slate-500">{t('platform.shownOf', { n: q.data.items.length, total: q.data.total })}</p>}
        </Card>
      )}
      {editing && <SubscriptionDialog org={editing} onClose={() => setEditing(null)} />}
      {balanceOf && <BalanceDialog org={balanceOf} onClose={() => setBalanceOf(null)} />}
    </>
  );
}

function SubscriptionDialog({ org, onClose }: { org: PlatformOrganization; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const plans = usePlans();
  const s = org.subscription;
  const [v, setV] = useState({ planId: s?.planId ?? '', status: s?.status ?? 'active', period: s?.period ?? 'month', paidUntil: s?.paidUntil ?? '' });
  const done = async () => { toast(t('common.saved')); await qc.invalidateQueries({ queryKey: ['platform'] }); onClose(); };
  const form = useForm(setSubscriptionSchema, async (d) => { await api.put(`/platform/organizations/${org.id}/subscription`, d); await done(); });
  const remove = useMutation({ mutationFn: () => api.delete(`/platform/organizations/${org.id}/subscription`), onSuccess: done });
  const suspended = org.status === 'suspended';
  const toggleStatus = useMutation({ mutationFn: () => api.patch(`/platform/organizations/${org.id}`, { status: suspended ? 'active' : 'suspended' }), onSuccess: done });
  const [invPeriod, setInvPeriod] = useState<BillingPeriod>(s?.period ?? 'month');
  const issue = useMutation({
    mutationFn: () => api.post<BillingInvoice>(`/platform/organizations/${org.id}/invoices`, { planId: v.planId, period: invPeriod }),
    onSuccess: async (inv) => { toast(t('platform.invoiceIssued', { number: inv.number })); await qc.invalidateQueries({ queryKey: ['platform'] }); },
  });
  const f = form.fields;
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const choosable = (plans.data ?? []).filter((p) => p.isActive || p.id === s?.planId);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('platform.planOf', { name: org.name })}
      footer={<>
        {s && <Button variant="ghost" className="mr-auto" loading={remove.isPending} onClick={() => remove.mutate()}>{t('platform.removePlan')}</Button>}
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" form="sub-form" loading={form.pending}>{t('common.save')}</Button>
      </>}>
      <form id="sub-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({ ...v, planId: v.planId || undefined, paidUntil: v.paidUntil || null }, e)}>
        {(form.error || remove.error || toggleStatus.error || issue.error) && <Alert tone="error">{form.error ?? errorMessage(t, remove.error ?? toggleStatus.error ?? issue.error)}</Alert>}
        <Field label={t('platform.plan')} error={f.planId}>{(p) => (
          <Select {...p} name="planId" value={v.planId} onChange={set('planId')}>
            <option value="">{t('common.choose')}</option>
            {choosable.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
          </Select>
        )}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('platform.status')} error={f.status}>{(p) => (
            <Select {...p} name="status" value={v.status} onChange={set('status')}>{SUBSCRIPTION_STATUSES.map((x) => <option key={x} value={x}>{t(`billing.status_${x}`)}</option>)}</Select>
          )}</Field>
          <Field label={t('platform.period')} error={f.period}>{(p) => (
            <Select {...p} value={v.period} onChange={set('period')}>{BILLING_PERIODS.map((x) => <option key={x} value={x}>{t(`billing.period_${x}`)}</option>)}</Select>
          )}</Field>
        </div>
        <Field label={t('platform.paidUntil')} hint={t('platform.paidUntilHint')} optional={t('common.optional')} error={f.paidUntil}>{(p) => <Input {...p} name="paidUntil" type="date" value={v.paidUntil} onChange={set('paidUntil')} />}</Field>
        <p className="text-xs text-slate-500">{t('platform.removePlanHint')}</p>
        <div className="space-y-2 rounded-lg border border-slate-200 p-3">
          <div className="text-sm font-medium text-slate-800">{t('platform.issueInvoice')}</div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={invPeriod} onChange={(e) => setInvPeriod(e.target.value as BillingPeriod)} aria-label={t('platform.period')} className="w-auto">
              {BILLING_PERIODS.map((x) => <option key={x} value={x}>{t(`billing.period_${x}`)}</option>)}
            </Select>
            <Button variant="secondary" size="sm" disabled={!v.planId} loading={issue.isPending} onClick={() => issue.mutate()}>{t('platform.issueForPlan')}</Button>
          </div>
          <p className="text-xs text-slate-500">{t('platform.issueInvoiceHint')}</p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3">
          <span className="text-sm text-slate-700">{suspended ? t('platform.isSuspended') : t('platform.suspendHint')}</span>
          <Button variant={suspended ? 'secondary' : 'danger-ghost'} size="sm" loading={toggleStatus.isPending} onClick={() => toggleStatus.mutate()}>{suspended ? t('platform.resume') : t('platform.suspend')}</Button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- log
function LogTab() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['platform', 'log'], queryFn: () => api.get<PlatformLogEntry[]>('/platform/log') });
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  if (!q.data.length) return <EmptyState>{t('platform.logEmpty')}</EmptyState>;
  return (
    <Card className="divide-y divide-slate-100">
      {q.data.map((e) => (
        <div key={e.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm">
          <div>
            <span className="font-medium text-slate-900">{t(`platform.action_${e.action.replace('.', '_')}`)}</span>
            {typeof e.details.code === 'string' && <span className="ml-2 font-mono text-xs text-slate-500">{e.details.code}</span>}
            {typeof e.details.plan === 'string' && <span className="ml-2 font-mono text-xs text-slate-500">{e.details.plan}</span>}
          </div>
          <div className="text-xs text-slate-500">{e.admin ?? t('platform.system')} · {when.format(new Date(e.at))}</div>
        </div>
      ))}
    </Card>
  );
}

// ---------------------------------------------------------------- invoices
function InvoicesTab() {
  const { t } = useTranslation();
  const date = useDate();
  const [status, setStatus] = useState<BillingInvoiceStatus | ''>('issued');
  const [paying, setPaying] = useState<BillingInvoice | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['platform', 'invoices', status], queryFn: () => api.get<BillingInvoice[]>(`/platform/invoices${status ? `?status=${status}` : ''}`) });
  const cancel = useMutation({
    mutationFn: (id: string) => api.post(`/platform/invoices/${id}/cancel`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['platform'] }), onError: (e) => toast(errorMessage(t, e)),
  });
  const check = useMutation({
    mutationFn: () => api.post<{ pastDue: number; suspended: number }>('/platform/billing/check'),
    onSuccess: async (r) => { toast(t('platform.checkDone', r)); await qc.invalidateQueries({ queryKey: ['platform'] }); },
    onError: (e) => toast(errorMessage(t, e)),
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Select value={status} onChange={(e) => setStatus(e.target.value as BillingInvoiceStatus | '')} aria-label={t('platform.status')} className="w-auto">
          <option value="">{t('platform.allInvoices')}</option>
          {BILLING_INVOICE_STATUSES.map((x) => <option key={x} value={x}>{t(`billing.invoice_${x}`)}</option>)}
        </Select>
        <Button variant="secondary" loading={check.isPending} onClick={() => check.mutate()}><RefreshCw className="h-4 w-4" />{t('platform.checkOverdue')}</Button>
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : !q.data.length ? <EmptyState>{t('platform.noInvoices')}</EmptyState> : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr className="border-b border-slate-200">
                <th className="px-4 py-2">{t('billing.number')}</th><th className="px-4 py-2">{t('platform.organization')}</th><th className="px-4 py-2">{t('billing.planAndPeriod')}</th>
                <th className="px-4 py-2 text-right">{t('billing.amount')}</th><th className="px-4 py-2">{t('billing.statusCol')}</th><th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {q.data.map((i) => (
                <tr key={i.id} className="border-b border-slate-100 last:border-0" data-testid="platform-invoice-row">
                  <td className="px-4 py-3"><Link to="/platform/invoices/$id" params={{ id: i.id }} className="font-medium text-brand-700 hover:underline">{i.number}</Link><div className="text-xs text-slate-500">{date(i.issuedOn)}</div></td>
                  <td className="px-4 py-3">{i.organization}</td>
                  <td className="px-4 py-3"><InvoiceSubject invoice={i} /></td>
                  <td className="px-4 py-3 text-right tabular-nums"><Money value={i.amount} currency={i.currency} /></td>
                  <td className="px-4 py-3"><InvoiceStatusBadge status={i.status} /><div className="text-xs text-slate-500">{i.paidOn ? t('billing.paidOn', { date: date(i.paidOn) }) : i.status === 'issued' ? t('billing.dueOn', { date: date(i.dueOn) }) : ''}</div></td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    {i.status === 'issued' && <>
                      <Button size="sm" onClick={() => setPaying(i)}>{t('platform.markPaid')}</Button>
                      <Button variant="ghost" size="sm" loading={cancel.isPending && cancel.variables === i.id} onClick={() => cancel.mutate(i.id)}>{t('billing.cancelInvoice')}</Button>
                    </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {paying && <PayDialog invoice={paying} onClose={() => setPaying(null)} />}
    </>
  );
}

function Money({ value, currency }: { value: number; currency: string }) {
  return <>{useMoney(currency)(value)}</>;
}

function PayDialog({ invoice, onClose }: { invoice: BillingInvoice; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ paidOn: new Date().toISOString().slice(0, 10), note: '' });
  const form = useForm(payBillingInvoiceSchema, async (d) => {
    await api.post(`/platform/invoices/${invoice.id}/pay`, d);
    toast(t('common.saved'));
    await qc.invalidateQueries({ queryKey: ['platform'] });
    onClose();
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('platform.payTitle', { number: invoice.number })}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="pay-form" loading={form.pending}>{t('platform.markPaid')}</Button></>}>
      <form id="pay-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({ paidOn: v.paidOn, note: v.note || null }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <p className="text-sm text-slate-600">{t('platform.payHint', { org: invoice.organization ?? '' })}</p>
        <Field label={t('platform.paidOnLabel')} error={form.fields.paidOn}>{(p) => <Input {...p} type="date" value={v.paidOn} onChange={(e) => setV({ ...v, paidOn: e.target.value })} />}</Field>
        <Field label={t('platform.payNote')} optional={t('common.optional')} error={form.fields.note}>{(p) => <Input {...p} maxLength={300} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- settings
function SettingsTab() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['platform', 'settings'], queryFn: () => api.get<PlatformSettings>('/platform/settings') });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  return <SettingsForm initial={q.data} />;
}

function SettingsForm({ initial }: { initial: PlatformSettings }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [seller, setSeller] = useState(initial.seller);
  const [due, setDue] = useState(String(initial.invoiceDueDays));
  const [grace, setGrace] = useState(initial.graceDays == null ? '' : String(initial.graceDays));
  const [balanceCurrency, setBalanceCurrency] = useState(initial.balanceCurrency);
  const [minTopup, setMinTopup] = useState(String(initial.minTopup));
  const [sms, setSms] = useState(initial.usagePrices.sms == null ? '' : String(initial.usagePrices.sms));
  const num = (v: string) => Number(v.replace(',', '.').replace(/\s/g, ''));
  const form = useForm(platformSettingsSchema, async (d) => {
    await api.put('/platform/settings', d);
    toast(t('common.saved'));
    await qc.invalidateQueries({ queryKey: ['platform', 'settings'] });
  });
  const f = form.fields;
  const field = (k: keyof PlatformSettings['seller'], label: string, max: number) => (
    <Field label={label} optional={t('common.optional')} error={f[`seller.${k}`]}>{(p) => <Input {...p} maxLength={max} value={seller[k]} onChange={(e) => setSeller({ ...seller, [k]: e.target.value })} />}</Field>
  );
  return (
    <Card className="max-w-3xl p-6">
      <form noValidate className="space-y-4" onSubmit={(e) => void form.handle({
        seller, invoiceDueDays: Number(due), graceDays: grace.trim() === '' ? null : Number(grace),
        balanceCurrency, minTopup: num(minTopup), usagePrices: { sms: sms.trim() === '' ? null : num(sms) },
      }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <h3 className="text-sm font-semibold text-slate-900">{t('platform.sellerTitle')}</h3>
        <p className="text-xs text-slate-500">{t('platform.sellerHint')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('name', t('platform.sellerName'), 200)}
          {field('code', t('platform.sellerCode'), 20)}
          {field('iban', 'IBAN', 34)}
          {field('bank', t('platform.sellerBank'), 200)}
        </div>
        {field('address', t('platform.sellerAddress'), 300)}
        <Field label={t('platform.sellerDetails')} hint={t('platform.sellerDetailsHint')} optional={t('common.optional')} error={f['seller.details']}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={seller.details} onChange={(e) => setSeller({ ...seller, details: e.target.value })} />}</Field>
        <h3 className="pt-2 text-sm font-semibold text-slate-900">{t('platform.termsTitle')}</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('platform.invoiceDueDays')} error={f.invoiceDueDays}>{(p) => <Input {...p} inputMode="numeric" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
          <Field label={t('platform.graceDays')} hint={t('platform.graceDaysHint')} optional={t('common.optional')} error={f.graceDays}>{(p) => <Input {...p} inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value)} />}</Field>
        </div>
        <h3 className="pt-2 text-sm font-semibold text-slate-900">{t('platform.balanceTitle')}</h3>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('platform.balanceCurrency')} error={f.balanceCurrency}>{(p) => (
            <Select {...p} value={balanceCurrency} onChange={(e) => setBalanceCurrency(e.target.value as PlatformSettings['balanceCurrency'])}>{SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
          )}</Field>
          <Field label={t('platform.minTopup')} error={f.minTopup}>{(p) => <Input {...p} inputMode="decimal" value={minTopup} onChange={(e) => setMinTopup(e.target.value)} />}</Field>
          <Field label={t('platform.smsPrice')} hint={t('platform.smsPriceHint')} optional={t('common.optional')} error={f['usagePrices.sms']}>{(p) => <Input {...p} inputMode="decimal" value={sms} onChange={(e) => setSms(e.target.value)} />}</Field>
        </div>
        <div className="flex justify-end"><Button type="submit" loading={form.pending}>{t('common.save')}</Button></div>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- balance of an organization
function BalanceDialog({ org, onClose }: { org: PlatformOrganization; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['platform', 'balance', org.id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<Balance>(`/platform/organizations/${org.id}/balance`) });
  const money = useMoney(q.data?.currency ?? 'UAH');
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  const [adj, setAdj] = useState({ amount: '', description: '' });
  const [overdraft, setOverdraft] = useState<string | null>(null);
  const [topup, setTopup] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['platform'] });
  const adjust = useForm(balanceAdjustmentSchema, async (d) => {
    await api.post(`/platform/organizations/${org.id}/balance/adjustments`, d);
    setAdj({ amount: '', description: '' });
    toast(t('common.saved'));
    await refresh();
  });
  const saveOverdraft = useMutation({
    mutationFn: () => api.put(`/platform/organizations/${org.id}/balance/overdraft`, { overdraftLimit: (overdraft ?? '0').replace(',', '.') || '0' }),
    onSuccess: async () => { setOverdraft(null); toast(t('common.saved')); await refresh(); },
  });
  const issue = useMutation({
    mutationFn: () => api.post<BillingInvoice>(`/platform/organizations/${org.id}/topups`, { amount: topup.replace(/\s/g, '') }),
    onSuccess: async (inv) => { setTopup(''); toast(t('platform.invoiceIssued', { number: inv.number })); await refresh(); },
  });
  const err = saveOverdraft.error ?? issue.error;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('platform.balanceOf', { name: org.name })} wide
      footer={<Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>}>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : (
        <div className="space-y-5">
          <div className="text-2xl font-semibold tabular-nums" data-testid="admin-balance">{money(q.data.balance)}</div>
          {err && <Alert tone="error">{errorMessage(t, err)}</Alert>}
          <form noValidate className="grid gap-3 sm:grid-cols-[10rem_1fr_auto] sm:items-end" onSubmit={(e) => void adjust.handle({ amount: adj.amount.replace(/\s/g, ''), description: adj.description }, e)}>
            <Field label={t('platform.adjustAmount')} hint={t('platform.adjustHint')} error={adjust.fields.amount}>{(p) => <Input {...p} inputMode="decimal" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} />}</Field>
            <Field label={t('platform.adjustReason')} error={adjust.fields.description}>{(p) => <Input {...p} maxLength={300} value={adj.description} onChange={(e) => setAdj({ ...adj, description: e.target.value })} />}</Field>
            <Button type="submit" variant="secondary" loading={adjust.pending}>{t('platform.adjust')}</Button>
            {adjust.error && <Alert tone="error" className="sm:col-span-3">{adjust.error}</Alert>}
          </form>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-end gap-2">
              <Field label={t('platform.overdraftLimit')} hint={t('platform.overdraftHint')}>{(p) => <Input {...p} inputMode="decimal" value={overdraft ?? String(q.data.overdraftLimit)} onChange={(e) => setOverdraft(e.target.value)} />}</Field>
              <Button variant="secondary" disabled={overdraft === null} loading={saveOverdraft.isPending} onClick={() => saveOverdraft.mutate()}>{t('common.save')}</Button>
            </div>
            <div className="flex items-end gap-2">
              <Field label={t('platform.topupInvoice')}>{(p) => <Input {...p} inputMode="decimal" value={topup} onChange={(e) => setTopup(e.target.value)} />}</Field>
              <Button variant="secondary" disabled={!topup.trim()} loading={issue.isPending} onClick={() => issue.mutate()}>{t('platform.issueForPlan')}</Button>
            </div>
          </div>
          {q.data.transactions.length > 0 && (
            <table className="w-full text-left text-sm">
              <tbody>
                {q.data.transactions.map((x) => (
                  <tr key={x.id} className="border-b border-slate-100 last:border-0">
                    <td className="whitespace-nowrap py-1.5 pr-3 text-slate-500">{when.format(new Date(x.createdAt))}</td>
                    <td className="py-1.5 pr-3">{t(`billing.tx_${x.kind}`)} · {x.description}</td>
                    <td className={cn('py-1.5 text-right tabular-nums', x.amount < 0 ? 'text-red-600' : 'text-emerald-700')}>{money(x.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </Dialog>
  );
}
