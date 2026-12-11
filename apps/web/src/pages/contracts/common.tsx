import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { CONTRACT_STATUSES, createContractSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Contract, ContractState, Page } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { useActiveMembers } from '../clients/common';
import { usePriceLists } from '../pricing/common';

const tones: Record<ContractState, 'green' | 'amber' | 'gray' | 'red' | 'brand'> = { in_force: 'green', not_started: 'brand', expired: 'amber', draft: 'gray', terminated: 'red' };
export function ContractStateBadge({ state }: { state: ContractState }) {
  const { t } = useTranslation();
  return <Badge tone={tones[state]}>{t(`contracts.state_${state}`)}</Badge>;
}

export function useContractTitle() {
  const { t, i18n } = useTranslation();
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  return (c: { number: string; signedOn?: string | null; validFrom?: string }) => {
    const d = c.signedOn ?? c.validFrom;
    return d ? t('contracts.titleDated', { number: c.number, date: date.format(new Date(d)) }) : t('contracts.titleShort', { number: c.number });
  };
}

/** Contracts of one company, on its card. */
export function ContractsSection({ companyId, canEdit }: { companyId: string; canEdit: boolean }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const q = useQuery({ queryKey: ['contracts', 'company', companyId], queryFn: () => api.get<Page<Contract>>(`/contracts?companyId=${companyId}&limit=50`) });
  const [edit, setEdit] = useState<Contract | 'new' | null>(null);
  const title = useContractTitle();
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const manage = canEdit && can('crm.contract.manage');
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t('contracts.title')}{q.data ? ` · ${q.data.total}` : ''}</h2>
        {manage && <Button variant="ghost" size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" />{t('clients.addShort')}</Button>}
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : !q.data.items.length ? <p className="text-sm text-slate-400">{t('contracts.none')}</p> : (
        <ul className="divide-y divide-slate-100">
          {q.data.items.map((c) => (
            <li key={c.id} className="flex items-start gap-2 py-2.5">
              <div className="min-w-0 flex-1">
                <button type="button" disabled={!manage} className="text-left font-medium text-slate-900 enabled:hover:text-brand-700 enabled:hover:underline" onClick={() => setEdit(c)}>{title(c)}</button>
                <div className="text-xs text-slate-500">
                  {[c.title, c.validTo ? t('contracts.until', { date: date.format(new Date(c.validTo)) }) : t('contracts.openEnded'),
                    c.paymentTermsDays !== null && t('contracts.termsDays', { n: c.paymentTermsDays }), c.priceList?.name].filter(Boolean).join(' · ')}
                </div>
              </div>
              <ContractStateBadge state={c.state} />
            </li>
          ))}
        </ul>
      )}
      {edit && <ContractDialog item={edit === 'new' ? null : edit} companyId={companyId} onClose={() => setEdit(null)} />}
    </Card>
  );
}

export function ContractDialog({ item, companyId, onClose }: { item: Contract | null; companyId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const members = useActiveMembers();
  const priceLists = usePriceLists();
  const [v, setV] = useState({
    number: item?.number ?? '', title: item?.title ?? '', status: item?.status ?? 'active', signedOn: item?.signedOn ?? '', validFrom: item?.validFrom ?? '',
    validTo: item?.validTo ?? '', paymentTermsDays: item?.paymentTermsDays?.toString() ?? '', creditLimit: item?.creditLimit?.toString() ?? '',
    priceListId: item?.priceListId ?? '', comment: item?.comment ?? '', ownerId: item?.ownerId ?? '',
  });
  const [deleting, setDeleting] = useState(false);
  const done = async () => { await qc.invalidateQueries({ queryKey: ['contracts'] }); await qc.invalidateQueries({ queryKey: ['companies'] }); toast(t('common.saved')); onClose(); };
  const form = useForm(createContractSchema, async (d) => {
    if (item) { const { companyId: _c, ...rest } = d; void _c; await api.patch(`/contracts/${item.id}`, rest); } else await api.post('/contracts', d);
    await done();
  });
  const remove = async () => {
    try { await api.delete(`/contracts/${item!.id}`); await done(); } catch (err) { form.setError(errorMessage(t, err)); setDeleting(false); }
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const f = form.fields;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={item ? t('contracts.edit') : t('contracts.add')}
      footer={<>
        {item && <Button variant="danger-ghost" className="mr-auto" loading={deleting} onClick={() => { setDeleting(true); void remove(); }}>{t('common.delete')}</Button>}
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="contract-form" loading={form.pending}>{t('common.save')}</Button>
      </>}>
      <form id="contract-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => void form.handle({
        companyId, number: v.number, title: v.title.trim() || null, status: v.status, signedOn: v.signedOn || null, validFrom: v.validFrom || undefined,
        validTo: v.validTo || null, paymentTermsDays: v.paymentTermsDays.trim() === '' ? null : Number(v.paymentTermsDays), creditLimit: v.creditLimit.trim() || null,
        priceListId: v.priceListId || null, comment: v.comment.trim() || null, ownerId: v.ownerId || null,
      }, e)}>
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        <Field label={t('contracts.number')} error={f.number}>{(p) => <Input {...p} value={v.number} maxLength={50} onChange={set('number')} autoFocus placeholder="15/2026" />}</Field>
        <Field label={t('contracts.status')} error={f.status}>{(p) => <Select {...p} value={v.status} onChange={set('status')}>
          {CONTRACT_STATUSES.map((s) => <option key={s} value={s}>{t(`contracts.status_${s}`)}</option>)}</Select>}</Field>
        <div className="sm:col-span-2"><Field label={t('contracts.subject')} optional={t('common.optional')} error={f.title}>{(p) => <Input {...p} value={v.title} maxLength={200} onChange={set('title')} />}</Field></div>
        <Field label={t('contracts.signedOn')} optional={t('common.optional')} error={f.signedOn}>{(p) => <Input {...p} type="date" value={v.signedOn} onChange={set('signedOn')} />}</Field>
        <div />
        <Field label={t('contracts.validFrom')} hint={item ? undefined : t('contracts.validFromHint')} error={f.validFrom}>{(p) => <Input {...p} type="date" value={v.validFrom} onChange={set('validFrom')} />}</Field>
        <Field label={t('contracts.validTo')} hint={t('contracts.validToHint')} error={f.validTo}>{(p) => <Input {...p} type="date" value={v.validTo} onChange={set('validTo')} />}</Field>
        <p className="text-sm text-slate-500 sm:col-span-2">{t('contracts.termsHint')}</p>
        <Field label={t('clients.paymentTermsDays')} optional={t('common.optional')} error={f.paymentTermsDays}>{(p) => <Input {...p} type="number" min={0} max={365} value={v.paymentTermsDays} onChange={set('paymentTermsDays')} />}</Field>
        <Field label={t('credit.limit')} optional={t('common.optional')} error={f.creditLimit}>{(p) => <Input {...p} inputMode="decimal" value={v.creditLimit} onChange={set('creditLimit')} />}</Field>
        {priceLists.data && (
          <Field label={t('pricing.priceList')} error={f.priceListId}>{(p) => <Select {...p} value={v.priceListId} onChange={set('priceListId')}>
            <option value="">{t('contracts.companyPriceList')}</option>{priceLists.data!.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}</Field>
        )}
        {members.length > 0 && (
          <Field label={t('clients.owner')} error={f.ownerId}>{(p) => <Select {...p} value={v.ownerId} onChange={set('ownerId')}>
            <option value="">{t('clients.noOwner')}</option>{members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}</Select>}</Field>
        )}
        <div className="sm:col-span-2"><Field label={t('contracts.comment')} optional={t('common.optional')} error={f.comment}>{(p) => <Textarea {...p} rows={2} value={v.comment} onChange={set('comment')} />}</Field></div>
      </form>
    </Dialog>
  );
}

/** Link to the company's statement (act of reconciliation). */
export function StatementLink({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  return <Link to="/clients/companies/$id/statement" params={{ id: companyId }} className="text-sm font-medium text-brand-600 hover:underline">{t('credit.statement')}</Link>;
}
