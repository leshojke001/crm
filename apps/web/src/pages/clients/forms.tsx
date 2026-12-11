import { usePriceLists } from '../pricing/common';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { createCompanySchema, createContactSchema, SUPPORTED_CURRENCIES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Company, Contact } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { useStructure } from '../StructurePage';
import { cleanFields, CustomFieldInputs, TagPicker, useActiveMembers, useFields } from './common';

const nn = (v: string) => (v.trim() === '' ? null : v.trim());

/** After saving: refresh lists, open the record, or go back to the list if it was handed over. */
function useAfterSave(kind: 'companies' | 'contacts', onClose: () => void) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  return async (res: { id: string; accessLost?: boolean }, created: boolean) => {
    await qc.invalidateQueries({ queryKey: [kind] });
    await qc.invalidateQueries({ queryKey: ['tags'] });
    onClose();
    if (res.accessLost) {
      toast(t('clients.accessLost'));
      void navigate({ to: '/clients', search: { tab: kind } });
    } else {
      toast(t('common.saved'));
      if (created) void navigate({ to: `/clients/${kind}/$id`, params: { id: res.id } });
    }
  };
}

export function CompanyDialog({ item, onClose }: { item: Company | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { me } = useSession();
  const fields = useFields('company');
  const members = useActiveMembers();
  const { branches } = useStructure();
  const after = useAfterSave('companies', onClose);
  const priceLists = usePriceLists();
  const credit = useSession().can('finance.credit.manage');
  const [v, setV] = useState({
    name: item?.name ?? '', legalName: item?.legalName ?? '', taxId: item?.taxId ?? '', vatNumber: item?.vatNumber ?? '', isCustomer: item?.isCustomer ?? true, isSupplier: item?.isSupplier ?? false,
    industry: item?.industry ?? '', website: item?.website ?? '', email: item?.email ?? '', phone: item?.phone ?? '', address: item?.address ?? '',
    description: item?.description ?? '', currency: item?.currency ?? '', paymentTermsDays: String(item?.paymentTermsDays ?? 0),
    priceListId: item?.priceListId ?? '', defaultDiscountPct: item?.defaultDiscountPct ? String(item.defaultDiscountPct) : '',
    creditLimit: item?.creditLimit?.toString() ?? '', isBlocked: item?.isBlocked ?? false, blockReason: item?.blockReason ?? '', blockOnOverdue: item?.blockOnOverdue ?? false,
    ownerId: item ? item.ownerId ?? '' : me?.current?.memberId ?? '', branchId: item?.branchId ?? '',
  });
  const [tagIds, setTagIds] = useState(item?.tags.map((x) => x.id) ?? []);
  const [custom, setCustom] = useState<Record<string, unknown>>(item?.customFields ?? {});
  const form = useForm(createCompanySchema, async (d) => {
    const res = item ? await api.patch<Company & { accessLost?: boolean }>(`/companies/${item.id}`, d) : await api.post<Company>('/companies', d);
    await after(res, !item);
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const submit = (e: React.FormEvent) => void form.handle({
    name: v.name, legalName: nn(v.legalName), taxId: nn(v.taxId), vatNumber: nn(v.vatNumber), isCustomer: v.isCustomer, isSupplier: v.isSupplier, industry: nn(v.industry),
    website: nn(v.website), email: nn(v.email), phone: nn(v.phone), address: nn(v.address), description: nn(v.description),
    currency: v.currency || null, paymentTermsDays: Number(v.paymentTermsDays) || 0,
    priceListId: v.priceListId || null, defaultDiscountPct: v.defaultDiscountPct.trim() || 0,
    ...(credit && { creditLimit: v.creditLimit.trim() || null, isBlocked: v.isBlocked, blockReason: v.isBlocked ? v.blockReason.trim() || null : null, blockOnOverdue: v.blockOnOverdue }),
    ownerId: v.ownerId || null, branchId: v.branchId || null,
    tagIds, customFields: cleanFields(custom),
  }, e);
  const f = form.fields;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={item ? t('clients.editCompany') : t('clients.addCompany')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="company-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="company-form" noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        <div className="sm:col-span-2"><Field label={t('clients.companyName')} error={f.name}>{(p) => <Input {...p} value={v.name} onChange={set('name')} autoFocus />}</Field></div>
        <Field label={t('clients.legalName')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.legalName} onChange={set('legalName')} />}</Field>
        <Field label={t('clients.taxId')} hint={t('clients.taxIdHint')} error={f.taxId} optional={t('common.optional')}>{(p) => <Input {...p} value={v.taxId} onChange={set('taxId')} />}</Field>
        <Field label={t('clients.vatNumber')} hint={t('clients.vatNumberHint')} error={f.vatNumber} optional={t('common.optional')}>{(p) => <Input {...p} inputMode="numeric" value={v.vatNumber} onChange={set('vatNumber')} />}</Field>
        <div className="hidden sm:block" />
        <div className="flex gap-2 sm:col-span-2">
          <Checkbox label={t('clients.isCustomer')} checked={v.isCustomer} onChange={(e) => setV({ ...v, isCustomer: e.target.checked })} />
          <Checkbox label={t('clients.isSupplier')} checked={v.isSupplier} onChange={(e) => setV({ ...v, isSupplier: e.target.checked })} />
        </div>
        <Field label={t('clients.phone')} error={f.phone} optional={t('common.optional')}>{(p) => <Input {...p} type="tel" value={v.phone} onChange={set('phone')} />}</Field>
        <Field label={t('clients.email')} error={f.email} optional={t('common.optional')}>{(p) => <Input {...p} type="email" value={v.email} onChange={set('email')} />}</Field>
        <Field label={t('clients.website')} error={f.website} optional={t('common.optional')}>{(p) => <Input {...p} value={v.website} onChange={set('website')} placeholder="example.com" />}</Field>
        <Field label={t('clients.industry')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.industry} onChange={set('industry')} />}</Field>
        <div className="sm:col-span-2"><Field label={t('clients.address')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.address} onChange={set('address')} />}</Field></div>
        <Field label={t('clients.currency')}>{(p) => <Select {...p} value={v.currency} onChange={set('currency')}>
          <option value="">{t('common.none')}</option>{SUPPORTED_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select>}</Field>
        <Field label={t('clients.paymentTermsDays')} error={f.paymentTermsDays}>{(p) => <Input {...p} type="number" min={0} max={365} value={v.paymentTermsDays} onChange={set('paymentTermsDays')} />}</Field>
        {priceLists.data && (
          <Field label={t('pricing.priceList')} hint={t('pricing.priceListHint')} error={f.priceListId}>{(p) => <Select {...p} value={v.priceListId} onChange={set('priceListId')}>
            <option value="">{t('pricing.basePrices')}</option>
            {priceLists.data.map((l) => <option key={l.id} value={l.id}>{l.name}{l.isActive ? '' : ` (${t('pricing.inactive')})`}</option>)}</Select>}</Field>
        )}
        <Field label={t('pricing.personalDiscount')} hint={t('pricing.personalDiscountHint')} error={f.defaultDiscountPct}>{(p) => <Input {...p} inputMode="decimal" placeholder="0" value={v.defaultDiscountPct} onChange={set('defaultDiscountPct')} />}</Field>
        {credit && <>
          <Field label={t('credit.limit')} hint={t('credit.limitHint')} optional={t('common.optional')} error={f.creditLimit}>{(p) => <Input {...p} inputMode="decimal" value={v.creditLimit} onChange={set('creditLimit')} />}</Field>
          <div className="space-y-2 pt-6">
            <Checkbox label={t('credit.blockOnOverdue')} checked={v.blockOnOverdue} onChange={(e) => setV({ ...v, blockOnOverdue: e.target.checked })} />
            <Checkbox label={t('credit.stopShipments')} checked={v.isBlocked} onChange={(e) => setV({ ...v, isBlocked: e.target.checked })} />
          </div>
          {v.isBlocked && <div className="sm:col-span-2"><Field label={t('credit.blockReason')} optional={t('common.optional')} error={f.blockReason}>{(p) => <Input {...p} maxLength={300} value={v.blockReason} onChange={set('blockReason')} />}</Field></div>}
        </>}
        {members.length > 0 && (
          <Field label={t('clients.owner')} error={f.ownerId}>{(p) => <Select {...p} value={v.ownerId} onChange={set('ownerId')}>
            <option value="">{t('clients.noOwner')}</option>{members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}</Select>}</Field>
        )}
        {!!branches.data?.length && (
          <Field label={t('clients.branch')}>{(p) => <Select {...p} value={v.branchId} onChange={set('branchId')}>
            <option value="">{t('common.none')}</option>{branches.data!.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
        )}
        <CustomFieldInputs fields={fields.data ?? []} values={custom} onChange={setCustom} errors={f} />
        <div className="sm:col-span-2"><Field label={t('clients.description')} optional={t('common.optional')}>{(p) => <Textarea {...p} value={v.description} onChange={set('description')} />}</Field></div>
        <div className="space-y-1.5 sm:col-span-2"><div className="text-sm font-medium text-slate-700">{t('clients.tags')}</div><TagPicker value={tagIds} onChange={setTagIds} /></div>
      </form>
    </Dialog>
  );
}

export function ContactDialog({ item, companyId, phone, onClose }: { item: Contact | null; companyId?: string; phone?: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { me } = useSession();
  const fields = useFields('contact');
  const members = useActiveMembers();
  const qc = useQueryClient();
  const after = useAfterSave('contacts', onClose);
  const [v, setV] = useState({
    lastName: item?.lastName ?? '', firstName: item?.firstName ?? '', middleName: item?.middleName ?? '', email: item?.email ?? '', phone: item?.phone ?? phone ?? '',
    position: item?.position ?? '', birthday: item?.birthday ?? '', description: item?.description ?? '', consentMarketing: item?.consentMarketing ?? false,
    ownerId: item ? item.ownerId ?? '' : me?.current?.memberId ?? '', companyRole: '',
  });
  const [tagIds, setTagIds] = useState(item?.tags.map((x) => x.id) ?? []);
  const [custom, setCustom] = useState<Record<string, unknown>>(item?.customFields ?? {});
  const form = useForm(createContactSchema, async (d) => {
    const { companyId: cid, companyRole, ...rest } = d;
    const res = item ? await api.patch<Contact & { accessLost?: boolean }>(`/contacts/${item.id}`, rest) : await api.post<Contact>('/contacts', { ...rest, companyId: cid, companyRole });
    if (companyId) {
      // opened from a company card: stay there
      await qc.invalidateQueries({ queryKey: ['companies'] });
      await qc.invalidateQueries({ queryKey: ['contacts'] });
      onClose();
      return;
    }
    await after(res, !item);
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const submit = (e: React.FormEvent) => void form.handle({
    lastName: nn(v.lastName), firstName: nn(v.firstName), middleName: nn(v.middleName), email: nn(v.email), phone: nn(v.phone), position: nn(v.position),
    birthday: v.birthday || null, description: nn(v.description), consentMarketing: v.consentMarketing, ownerId: v.ownerId || null,
    tagIds, customFields: cleanFields(custom), ...(companyId && !item && { companyId, companyRole: nn(v.companyRole) }),
  }, e);
  const f = form.fields;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={item ? t('clients.editContact') : companyId ? t('clients.newContactHere') : t('clients.addContact')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="contact-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="contact-form" noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        <Field label={t('clients.lastName')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.lastName} onChange={set('lastName')} autoFocus />}</Field>
        <Field label={t('clients.firstName')} error={f.firstName} optional={t('common.optional')}>{(p) => <Input {...p} value={v.firstName} onChange={set('firstName')} />}</Field>
        <Field label={t('clients.middleName')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.middleName} onChange={set('middleName')} />}</Field>
        <Field label={t('clients.position')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.position} onChange={set('position')} />}</Field>
        <Field label={t('clients.phone')} error={f.phone} optional={t('common.optional')}>{(p) => <Input {...p} type="tel" value={v.phone} onChange={set('phone')} />}</Field>
        <Field label={t('clients.email')} error={f.email} optional={t('common.optional')}>{(p) => <Input {...p} type="email" value={v.email} onChange={set('email')} />}</Field>
        {companyId && !item && <Field label={t('clients.roleInCompany')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.companyRole} onChange={set('companyRole')} />}</Field>}
        <Field label={t('clients.birthday')} error={f.birthday} optional={t('common.optional')}>{(p) => <Input {...p} type="date" value={v.birthday} onChange={set('birthday')} />}</Field>
        {members.length > 0 && (
          <Field label={t('clients.owner')} error={f.ownerId}>{(p) => <Select {...p} value={v.ownerId} onChange={set('ownerId')}>
            <option value="">{t('clients.noOwner')}</option>{members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}</Select>}</Field>
        )}
        <CustomFieldInputs fields={fields.data ?? []} values={custom} onChange={setCustom} errors={f} />
        <div className="sm:col-span-2"><Checkbox label={t('clients.consentMarketing')} checked={v.consentMarketing} onChange={(e) => setV({ ...v, consentMarketing: e.target.checked })} /></div>
        <div className="sm:col-span-2"><Field label={t('clients.description')} optional={t('common.optional')}>{(p) => <Textarea {...p} value={v.description} onChange={set('description')} />}</Field></div>
        <div className="space-y-1.5 sm:col-span-2"><div className="text-sm font-medium text-slate-700">{t('clients.tags')}</div><TagPicker value={tagIds} onChange={setTagIds} /></div>
      </form>
    </Dialog>
  );
}
