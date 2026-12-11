import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { BILLING_PERIODS, createPlanSchema, FEATURE_CODES, SUBSCRIPTION_STATUSES, SUPPORTED_CURRENCIES, setSubscriptionSchema, updatePlanSchema, type Feature } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Plan, PlatformLogEntry, PlatformOrganization } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { PlanPrice, SubscriptionBadge, useDate } from '../billing/common';

type Tab = 'organizations' | 'plans' | 'log';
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
        { id: 'organizations', label: t('platform.organizations') }, { id: 'plans', label: t('platform.plans') }, { id: 'log', label: t('platform.log') },
      ]} />
      {tab === 'organizations' ? <OrganizationsTab /> : tab === 'plans' ? <PlansTab /> : <LogTab />}
    </>
  );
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
                <th className="px-4 py-2">{t('platform.paidUntil')}</th><th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((o) => (
                <tr key={o.id} className="border-b border-slate-100 last:border-0" data-testid="org-row">
                  <td className="px-4 py-3"><div className="font-medium text-slate-900">{o.name}</div><div className="text-xs text-slate-500">{o.slug} · {date(o.createdAt)}</div></td>
                  <td className="px-4 py-3 text-slate-700">{o.ownerEmail ?? '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{o.members}</td>
                  <td className="px-4 py-3">{o.subscription ? <div className="flex flex-wrap items-center gap-2">{o.subscription.planName}<SubscriptionBadge status={o.subscription.status} /></div> : <span className="text-slate-500">{t('platform.noPlanAll')}</span>}</td>
                  <td className="px-4 py-3 tabular-nums">{o.subscription?.paidUntil ? date(o.subscription.paidUntil) : '—'}</td>
                  <td className="px-4 py-3 text-right"><Button variant="ghost" size="sm" onClick={() => setEditing(o)}>{t('platform.changePlan')}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {q.data.total > q.data.items.length && <p className="px-4 py-2 text-xs text-slate-500">{t('platform.shownOf', { n: q.data.items.length, total: q.data.total })}</p>}
        </Card>
      )}
      {editing && <SubscriptionDialog org={editing} onClose={() => setEditing(null)} />}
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
        {(form.error || remove.error) && <Alert tone="error">{form.error ?? errorMessage(t, remove.error)}</Alert>}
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
          <div className="text-xs text-slate-500">{e.admin} · {when.format(new Date(e.at))}</div>
        </div>
      ))}
    </Card>
  );
}
