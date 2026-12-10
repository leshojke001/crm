import { useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Archive, Building, GitBranch, Landmark, Pencil, Plus } from 'lucide-react';
import {
  createBranchSchema, createDepartmentSchema, createLegalEntitySchema, SUPPORTED_CURRENCIES,
} from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Branch, Department, LegalEntity, Member } from '@/lib/types';
import { useForm } from '@/lib/use-form';

type Tab = 'legal' | 'branches' | 'departments';
const TIMEZONES = ['Europe/Kyiv', 'Europe/Warsaw', 'Europe/Berlin', 'Europe/London', 'UTC'];

export function useStructure() {
  const legal = useQuery({ queryKey: ['legal-entities'], queryFn: () => api.get<LegalEntity[]>('/legal-entities') });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<Branch[]>('/branches') });
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api.get<Department[]>('/departments') });
  return { legal, branches, departments };
}

/** Departments ordered as a tree (parent before children) with their depth. */
export function departmentTree(list: Department[]): { dep: Department; depth: number }[] {
  const ids = new Set(list.map((d) => d.id));
  const out: { dep: Department; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const d of list.filter((x) => (x.parentId && ids.has(x.parentId) ? x.parentId : null) === parent)) {
      out.push({ dep: d, depth });
      walk(d.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function StructurePage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { tab?: Tab };
  const tab: Tab = search.tab ?? 'legal';
  const { legal, branches, departments } = useStructure();
  const manage = can('org.structure.manage');
  const [editing, setEditing] = useState<{ type: Tab; item: LegalEntity | Branch | Department | null } | null>(null);
  const [archiving, setArchiving] = useState<{ type: Tab; id: string; name: string } | null>(null);
  const qc = useQueryClient();
  const archive = useMutation({
    mutationFn: (a: { type: Tab; id: string }) => api.delete(`/${a.type === 'legal' ? 'legal-entities' : a.type}/${a.id}`),
    onSuccess: () => { setArchiving(null); void qc.invalidateQueries(); },
  });

  const addLabel = { legal: t('structure.addLegalEntity'), branches: t('structure.addBranch'), departments: t('structure.addDepartment') }[tab];
  const leName = (id: string | null) => legal.data?.find((l) => l.id === id)?.shortName ?? legal.data?.find((l) => l.id === id)?.name;
  const branchName = (id: string | null) => branches.data?.find((b) => b.id === id)?.name;

  const editBtn = (type: Tab, item: LegalEntity | Branch | Department) => manage && (
    <div className="flex shrink-0 gap-1">
      <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setEditing({ type, item })}><Pencil className="h-4 w-4" /></Button>
      <Button variant="danger-ghost" size="icon" aria-label={t('structure.archive')} onClick={() => setArchiving({ type, id: item.id, name: item.name })}><Archive className="h-4 w-4" /></Button>
    </div>
  );

  let body;
  const q = { legal, branches, departments }[tab];
  if (q.isPending) body = <Spinner />;
  else if (q.isError) body = <Alert tone="error" className="m-4">{errorMessage(t, q.error)}</Alert>;
  else if (tab === 'legal') {
    body = !legal.data!.length ? <EmptyState>{t('structure.emptyLegalEntities')}</EmptyState> : (
      <ul className="divide-y divide-slate-100">
        {legal.data!.map((l) => (
          <li key={l.id} className="flex items-start gap-3 p-4">
            <Landmark className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                {l.name} {l.isDefault && <Badge tone="brand">{t('structure.default')}</Badge>}
                {l.vatPayer && <Badge tone="green">{t('structure.vatPayer')}</Badge>}
              </div>
              <div className="mt-1 text-sm text-slate-500">
                {[l.taxId && `${t(`structure.taxId_${l.kind}`)}: ${l.taxId}`, l.vatNumber && `${t('structure.vatNumber')}: ${l.vatNumber}`, l.currency].filter(Boolean).join(' · ')}
              </div>
              {(l.iban || l.legalAddress) && <div className="mt-0.5 text-xs text-slate-500">{[l.iban, l.bankName, l.legalAddress].filter(Boolean).join(' · ')}</div>}
            </div>
            {editBtn('legal', l)}
          </li>
        ))}
      </ul>
    );
  } else if (tab === 'branches') {
    body = !branches.data!.length ? <EmptyState>{t('structure.emptyBranches')}</EmptyState> : (
      <ul className="divide-y divide-slate-100">
        {branches.data!.map((b) => (
          <li key={b.id} className="flex items-start gap-3 p-4">
            <Building className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                {b.name} {b.code && <span className="font-mono text-xs text-slate-400">{b.code}</span>} {b.isMain && <Badge tone="brand">{t('structure.main')}</Badge>}
              </div>
              <div className="mt-1 text-sm text-slate-500">
                {[leName(b.legalEntityId), b.address, b.phone, `${t('structure.members')}: ${b.memberCount}`].filter(Boolean).join(' · ')}
              </div>
            </div>
            {editBtn('branches', b)}
          </li>
        ))}
      </ul>
    );
  } else {
    body = !departments.data!.length ? <EmptyState>{t('structure.emptyDepartments')}</EmptyState> : (
      <ul className="divide-y divide-slate-100">
        {departmentTree(departments.data!).map(({ dep, depth }) => (
          <li key={dep.id} className="flex items-start gap-3 p-4" style={{ paddingLeft: `${1 + depth * 1.5}rem` }}>
            <GitBranch className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-slate-900">{dep.name}</div>
              <div className="mt-1 text-sm text-slate-500">{[branchName(dep.branchId), `${t('structure.members')}: ${dep.memberCount}`].filter(Boolean).join(' · ')}</div>
            </div>
            {editBtn('departments', dep)}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <PageHeader title={t('structure.title')} subtitle={t('structure.subtitle')}
        actions={manage && <Button onClick={() => setEditing({ type: tab, item: null })}><Plus className="h-4 w-4" />{addLabel}</Button>} />
      <Tabs<Tab> value={tab} onChange={(v) => void navigate({ to: '/structure', search: { tab: v }, replace: true })} tabs={[
        { id: 'legal', label: t('structure.legalEntities'), count: legal.data?.length },
        { id: 'branches', label: t('structure.branches'), count: branches.data?.length },
        { id: 'departments', label: t('structure.departments'), count: departments.data?.length },
      ]} />
      <Card>{body}</Card>
      {editing?.type === 'legal' && <LegalEntityDialog item={editing.item as LegalEntity | null} onClose={() => setEditing(null)} />}
      {editing?.type === 'branches' && <BranchDialog item={editing.item as Branch | null} legal={legal.data ?? []} onClose={() => setEditing(null)} />}
      {editing?.type === 'departments' && <DepartmentDialog item={editing.item as Department | null} branches={branches.data ?? []} departments={departments.data ?? []} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!archiving} onOpenChange={(o) => !o && setArchiving(null)} title={t('structure.archiveConfirm', { name: archiving?.name })}
        confirmLabel={t('structure.archive')} loading={archive.isPending} error={archive.error ? errorMessage(t, archive.error) : undefined}
        onConfirm={() => archiving && archive.mutate(archiving)} />
    </>
  );
}

/** Saves create/update and refreshes the structure lists. */
function useSave(path: string, id: string | undefined, schema: Parameters<typeof useForm>[0], onClose: () => void) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  return useForm(schema, async (d: unknown) => {
    if (id) await api.patch(`/${path}/${id}`, d); else await api.post(`/${path}`, d);
    await qc.invalidateQueries();
    toast(t('common.saved'));
    onClose();
  });
}

const nn = (v: string) => (v.trim() === '' ? null : v);

function LegalEntityDialog({ item, onClose }: { item: LegalEntity | null; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({
    kind: item?.kind ?? 'company', name: item?.name ?? '', shortName: item?.shortName ?? '', taxId: item?.taxId ?? '',
    vatPayer: item?.vatPayer ?? false, vatNumber: item?.vatNumber ?? '', currency: item?.currency ?? 'UAH',
    legalAddress: item?.legalAddress ?? '', iban: item?.iban ?? '', bankName: item?.bankName ?? '', directorName: item?.directorName ?? '', isDefault: item?.isDefault ?? false,
  });
  const form = useSave('legal-entities', item?.id, createLegalEntitySchema, onClose);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const submit = (e: React.FormEvent) => void form.handle({
    ...v, shortName: nn(v.shortName), taxId: nn(v.taxId), vatNumber: nn(v.vatNumber), legalAddress: nn(v.legalAddress),
    iban: nn(v.iban), bankName: nn(v.bankName), directorName: nn(v.directorName),
  }, e);
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={t('structure.editLegalEntity')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="le-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="le-form" noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        <Field label={t('structure.kind')}>{(p) => <Select {...p} value={v.kind} onChange={set('kind')}>
          <option value="company">{t('structure.kind_company')}</option><option value="fop">{t('structure.kind_fop')}</option></Select>}</Field>
        <Field label={t(`structure.taxId_${v.kind}`)} error={form.fields.taxId} optional={t('common.optional')}>{(p) => <Input {...p} inputMode="numeric" value={v.taxId} onChange={set('taxId')} />}</Field>
        <div className="sm:col-span-2"><Field label={t('structure.name')} error={form.fields.name}>{(p) => <Input {...p} value={v.name} onChange={set('name')} />}</Field></div>
        <Field label={t('structure.shortName')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.shortName} onChange={set('shortName')} />}</Field>
        <Field label={t('structure.currency')}>{(p) => <Select {...p} value={v.currency} onChange={set('currency')}>{SUPPORTED_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select>}</Field>
        <Checkbox label={t('structure.vatPayer')} checked={v.vatPayer} onChange={(e) => setV({ ...v, vatPayer: e.target.checked })} />
        <Field label={t('structure.vatNumber')} error={form.fields.vatNumber} optional={v.vatPayer ? undefined : t('common.optional')}>{(p) => <Input {...p} inputMode="numeric" value={v.vatNumber} onChange={set('vatNumber')} />}</Field>
        <Field label={t('structure.iban')} error={form.fields.iban} optional={t('common.optional')}>{(p) => <Input {...p} value={v.iban} onChange={set('iban')} placeholder="UA…" />}</Field>
        <Field label={t('structure.bankName')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.bankName} onChange={set('bankName')} />}</Field>
        <div className="sm:col-span-2"><Field label={t('structure.legalAddress')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.legalAddress} onChange={set('legalAddress')} />}</Field></div>
        <Field label={t('structure.directorName')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.directorName} onChange={set('directorName')} />}</Field>
        <Checkbox label={t('structure.isDefault')} checked={v.isDefault} disabled={item?.isDefault} onChange={(e) => setV({ ...v, isDefault: e.target.checked })} />
      </form>
    </Dialog>
  );
}

function BranchDialog({ item, legal, onClose }: { item: Branch | null; legal: LegalEntity[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({ name: item?.name ?? '', code: item?.code ?? '', legalEntityId: item?.legalEntityId ?? '', isMain: item?.isMain ?? false, timezone: item?.timezone ?? '', address: item?.address ?? '', phone: item?.phone ?? '' });
  const form = useSave('branches', item?.id, createBranchSchema, onClose);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('structure.editBranch')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="branch-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="branch-form" noValidate className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => void form.handle({ ...v, code: nn(v.code), legalEntityId: v.legalEntityId || null, timezone: v.timezone || null, address: nn(v.address), phone: nn(v.phone) }, e)}>
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        <Field label={t('structure.branchName')} error={form.fields.name}>{(p) => <Input {...p} value={v.name} onChange={set('name')} />}</Field>
        <Field label={t('structure.code')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.code} onChange={set('code')} />}</Field>
        <Field label={t('structure.legalEntity')}>{(p) => <Select {...p} value={v.legalEntityId} onChange={set('legalEntityId')}>
          <option value="">{t('structure.none')}</option>{legal.map((l) => <option key={l.id} value={l.id}>{l.shortName ?? l.name}</option>)}</Select>}</Field>
        <Field label={t('structure.timezone')}>{(p) => <Select {...p} value={v.timezone} onChange={set('timezone')}>
          <option value="">{t('structure.sameAsOrg')}</option>{TIMEZONES.map((z) => <option key={z}>{z}</option>)}</Select>}</Field>
        <div className="sm:col-span-2"><Field label={t('structure.address')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.address} onChange={set('address')} />}</Field></div>
        <Field label={t('structure.phone')} error={form.fields.phone} optional={t('common.optional')}>{(p) => <Input {...p} type="tel" value={v.phone} onChange={set('phone')} />}</Field>
        <Checkbox label={t('structure.isMain')} checked={v.isMain} disabled={item?.isMain} onChange={(e) => setV({ ...v, isMain: e.target.checked })} className="self-end" />
      </form>
    </Dialog>
  );
}

function DepartmentDialog({ item, branches, departments, onClose }: { item: Department | null; branches: Branch[]; departments: Department[]; onClose: () => void }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const members = useQuery({ queryKey: ['members', ''], queryFn: () => api.get<Member[]>('/members'), enabled: can('team.member.read') });
  const [v, setV] = useState({ name: item?.name ?? '', branchId: item?.branchId ?? '', parentId: item?.parentId ?? '', headMemberId: item?.headMemberId ?? '' });
  const form = useSave('departments', item?.id, createDepartmentSchema, onClose);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  // a department cannot be moved under itself or its descendants
  const blocked = useMemo(() => {
    const out = new Set<string>();
    if (!item) return out;
    const add = (id: string) => { out.add(id); departments.filter((d) => d.parentId === id).forEach((d) => add(d.id)); };
    add(item.id);
    return out;
  }, [item, departments]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('structure.editDepartment')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="dep-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="dep-form" noValidate className="space-y-4"
        onSubmit={(e) => void form.handle({ name: v.name, branchId: v.branchId || null, parentId: v.parentId || null, headMemberId: v.headMemberId || null }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('structure.branchName')} error={form.fields.name}>{(p) => <Input {...p} value={v.name} onChange={set('name')} />}</Field>
        <Field label={t('structure.branch')}>{(p) => <Select {...p} value={v.branchId} onChange={set('branchId')}>
          <option value="">{t('structure.none')}</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
        <Field label={t('structure.parent')}>{(p) => <Select {...p} value={v.parentId} onChange={set('parentId')}>
          <option value="">{t('structure.none')}</option>
          {departmentTree(departments).filter(({ dep }) => !blocked.has(dep.id)).map(({ dep, depth }) => <option key={dep.id} value={dep.id}>{'— '.repeat(depth)}{dep.name}</option>)}
        </Select>}</Field>
        {members.data && (
          <Field label={t('structure.head')}>{(p) => <Select {...p} value={v.headMemberId} onChange={set('headMemberId')}>
            <option value="">{t('structure.none')}</option>{members.data.filter((m) => m.status === 'active').map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}</Select>}</Field>
        )}
      </form>
    </Dialog>
  );
}
