import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { createDealSchema, moveDealSchema, SUPPORTED_CURRENCIES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { CompanyRow, ContactRow, Deal, DealRow, Page, Pipeline, StageKind } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { contactName, TagBadge, TagPicker, useActiveMembers } from '../clients/common';

/** Static class names so that Tailwind keeps them in the build. */
export const STAGE_DOT: Record<string, string> = {
  slate: 'bg-slate-400', red: 'bg-red-500', orange: 'bg-orange-500', amber: 'bg-amber-400', green: 'bg-green-500',
  teal: 'bg-teal-500', blue: 'bg-blue-500', indigo: 'bg-indigo-500', purple: 'bg-purple-500', pink: 'bg-pink-500',
};

export const usePipelines = () => useQuery({ queryKey: ['pipelines'], queryFn: () => api.get<Pipeline[]>('/pipelines') });

export function useMoney() {
  const { i18n } = useTranslation();
  return (amount: number | null, currency: string) => amount === null ? '' : new Intl.NumberFormat(i18n.language, { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount);
}

export function StatusBadge({ status }: { status: StageKind }) {
  const { t } = useTranslation();
  return <Badge tone={status === 'won' ? 'green' : status === 'lost' ? 'red' : 'brand'}>{t(`deals.status_${status}`)}</Badge>;
}

export const searchCompanies = async (q: string): Promise<PickerItem[]> =>
  (await api.get<Page<CompanyRow>>(`/companies?limit=10&sort=name${q ? `&q=${encodeURIComponent(q)}` : ''}`)).items.map((c) => ({ id: c.id, label: c.name, hint: c.taxId ?? c.phone ?? undefined }));
export const searchContacts = async (q: string, unnamed = '—'): Promise<PickerItem[]> =>
  (await api.get<Page<ContactRow>>(`/contacts?limit=10&sort=name${q ? `&q=${encodeURIComponent(q)}` : ''}`)).items
    .map((c) => ({ id: c.id, label: contactName(c, unnamed), hint: [c.phone, c.companies.map((x) => x.name).join(', ')].filter(Boolean).join(' · ') || undefined }));
export const searchDeals = async (q: string): Promise<PickerItem[]> =>
  (await api.get<Page<DealRow>>(`/deals?limit=10${q ? `&q=${encodeURIComponent(q)}` : ''}`)).items.map((d) => ({ id: d.id, label: d.title, hint: d.companyName ?? undefined }));

const nn = (v: string) => (v.trim() === '' ? null : v.trim());

/** Create or edit a deal. `preset` fills the company/contact when opened from a client card. */
export function DealDialog({ item, preset, onClose }: {
  item: Deal | null; preset?: { company?: PickerItem; contact?: PickerItem; pipelineId?: string; stageId?: string }; onClose: () => void;
}) {
  const { t } = useTranslation();
  const { me, can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const members = useActiveMembers();
  const pipelines = usePipelines();
  const list = pipelines.data ?? [];
  const [pipelineId, setPipelineId] = useState(preset?.pipelineId ?? '');
  const pipeline = list.find((p) => p.id === pipelineId) ?? list.find((p) => p.isDefault) ?? list[0];
  const [stageId, setStageId] = useState(preset?.stageId ?? '');
  const [company, setCompany] = useState<PickerItem | null>(item?.companyId ? { id: item.companyId, label: item.companyName ?? '—' } : preset?.company ?? null);
  const [contact, setContact] = useState<PickerItem | null>(item?.contactId ? { id: item.contactId, label: item.contactName ?? '—' } : preset?.contact ?? null);
  const [v, setV] = useState({
    title: item?.title ?? '', amount: item?.amount != null ? String(item.amount) : '', currency: item?.currency ?? '',
    expectedCloseDate: item?.expectedCloseDate ?? '', source: item?.source ?? '', description: item?.description ?? '',
    ownerId: item ? item.ownerId ?? '' : me?.current?.memberId ?? '',
  });
  const [tagIds, setTagIds] = useState(item?.tags.map((x) => x.id) ?? []);
  const form = useForm(createDealSchema, async (d) => {
    const res = item
      ? await api.patch<Deal & { accessLost?: boolean }>(`/deals/${item.id}`, { ...d, pipelineId: undefined, stageId: undefined })
      : await api.post<Deal & { accessLost?: boolean }>('/deals', d);
    await qc.invalidateQueries({ queryKey: ['deals'] });
    await qc.invalidateQueries({ queryKey: ['pipelines'] });
    onClose();
    if (res.accessLost) { toast(t('clients.accessLost')); void navigate({ to: '/deals' }); return; }
    toast(t('common.saved'));
    if (!item && !preset?.company && !preset?.contact) void navigate({ to: '/deals/$id', params: { id: res.id } });
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const currency = v.currency || pipeline?.currency || me?.current?.organization.baseCurrency || 'UAH';
  const submit = (e: React.FormEvent) => void form.handle({
    title: v.title, ...(!item && pipeline && { pipelineId: pipeline.id, stageId: stageId || undefined }),
    companyId: company?.id ?? null, contactId: contact?.id ?? null, amount: v.amount.trim() === '' ? null : v.amount, currency,
    expectedCloseDate: v.expectedCloseDate || null, source: nn(v.source), description: nn(v.description), ownerId: v.ownerId || null, tagIds,
  }, e);
  const f = form.fields;
  const openStages = pipeline?.stages.filter((s) => s.kind === 'open') ?? [];
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={item ? t('deals.edit') : t('deals.add')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="deal-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="deal-form" noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        <div className="sm:col-span-2"><Field label={t('deals.dealTitle')} error={f.title}>{(p) => <Input {...p} value={v.title} onChange={set('title')} autoFocus />}</Field></div>
        {!item && list.length > 1 && (
          <Field label={t('deals.pipeline')}>{(p) => <Select {...p} value={pipeline?.id ?? ''} onChange={(e) => { setPipelineId(e.target.value); setStageId(''); }}>
            {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>
        )}
        {!item && openStages.length > 0 && (
          <Field label={t('deals.stage')} error={f.stageId}>{(p) => <Select {...p} value={stageId || openStages[0]!.id} onChange={(e) => setStageId(e.target.value)}>
            {openStages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}</Field>
        )}
        {can('crm.client.read') && <>
          <Field label={t('deals.company')} error={f.companyId} optional={t('common.optional')}>{(p) => <RecordPicker id={p.id} queryKey="companies" value={company} onChange={setCompany} search={searchCompanies} />}</Field>
          <Field label={t('deals.contact')} error={f.contactId} optional={t('common.optional')}>{(p) => <RecordPicker id={p.id} queryKey="contacts" value={contact} onChange={setContact} search={(q) => searchContacts(q, t('clients.unnamed'))} />}</Field>
        </>}
        <Field label={t('deals.amount')} error={f.amount} optional={t('common.optional')}>{(p) => <Input {...p} inputMode="decimal" value={v.amount} onChange={set('amount')} placeholder="0" />}</Field>
        <Field label={t('deals.currency')}>{(p) => <Select {...p} value={currency} onChange={set('currency')}>
          {SUPPORTED_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select>}</Field>
        <Field label={t('deals.expectedClose')} error={f.expectedCloseDate} optional={t('common.optional')}>{(p) => <Input {...p} type="date" value={v.expectedCloseDate} onChange={set('expectedCloseDate')} />}</Field>
        {members.length > 0 && (
          <Field label={t('deals.owner')} error={f.ownerId}>{(p) => <Select {...p} value={v.ownerId} onChange={set('ownerId')}>
            <option value="">{t('clients.noOwner')}</option>{members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}</Select>}</Field>
        )}
        <Field label={t('deals.source')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.source} onChange={set('source')} />}</Field>
        <div className="sm:col-span-2"><Field label={t('deals.description')} optional={t('common.optional')}>{(p) => <Textarea {...p} value={v.description} onChange={set('description')} />}</Field></div>
        <div className="space-y-1.5 sm:col-span-2"><div className="text-sm font-medium text-slate-700">{t('clients.tags')}</div><TagPicker value={tagIds} onChange={setTagIds} /></div>
      </form>
    </Dialog>
  );
}

/** Asks for the reason when a deal is moved to a "lost" stage. */
export function LostReasonDialog({ onConfirm, onClose }: { onConfirm: (reason: string | null) => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const form = useForm(moveDealSchema.pick({ lostReason: true }), async (d) => { await onConfirm(d.lostReason ?? null); onClose(); });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('deals.lostReason')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="lost-form" variant="danger" loading={form.pending}>{t('deals.status_lost')}</Button></>}>
      <form id="lost-form" noValidate onSubmit={(e) => void form.handle({ lostReason: nn(reason) }, e)} className="space-y-3">
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('deals.lostReasonHint')} error={form.fields.lostReason} optional={t('common.optional')}>{(p) => <Textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}</Field>
      </form>
    </Dialog>
  );
}

/** Deals of a company or contact, shown on its card. */
export function DealsSection({ filter, preset, canCreate }: { filter: 'companyId' | 'contactId'; preset: { company?: PickerItem; contact?: PickerItem }; canCreate: boolean }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const money = useMoney();
  const id = (filter === 'companyId' ? preset.company : preset.contact)!.id;
  const [adding, setAdding] = useState(false);
  const q = useQuery({ queryKey: ['deals', filter, id], queryFn: () => api.get<Page<DealRow>>(`/deals?${filter}=${id}&limit=50`), enabled: can('crm.deal.read') });
  if (!can('crm.deal.read')) return null;
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t('deals.dealsOf')}{q.data ? ` · ${q.data.total}` : ''}</h2>
        {canCreate && can('crm.deal.create') && <Button variant="ghost" size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" />{t('clients.addShort')}</Button>}
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : !q.data.items.length ? <p className="text-sm text-slate-400">{t('deals.noDeals')}</p> : (
        <ul className="divide-y divide-slate-100">
          {q.data.items.map((d) => (
            <li key={d.id} className="flex items-center gap-2 py-2.5">
              <div className="min-w-0 flex-1">
                <Link to="/deals/$id" params={{ id: d.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{d.title}</Link>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                  {d.stage && <span className="inline-flex items-center gap-1"><span className={`h-2 w-2 rounded-full ${STAGE_DOT[d.stage.color] ?? STAGE_DOT.slate}`} />{d.stage.name}</span>}
                  {d.amount !== null && <span>· {money(d.amount, d.currency)}</span>}
                  {d.tags.map((tag) => <TagBadge key={tag.id} tag={tag} />)}
                </div>
              </div>
              <StatusBadge status={d.status} />
            </li>
          ))}
        </ul>
      )}
      {adding && <DealDialog item={null} preset={preset} onClose={() => setAdding(false)} />}
    </Card>
  );
}
