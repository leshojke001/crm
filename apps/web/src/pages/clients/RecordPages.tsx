import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useSession } from '@/lib/session';
import { ContractsSection } from '../contracts/common';
import { BalanceCard } from '../receivables/BalanceCard';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Link2, Pencil, Plus, Star, Trash2, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Company, Contact, ContactRow, Page } from '@/lib/types';
import { contactName, CustomFieldList, InfoRow, TagBadge, useFields } from './common';
import { CompanyDialog, ContactDialog } from './forms';
import { Timeline } from './Timeline';
import { DealsSection } from '../deals/common';
import { TasksSection } from '../tasks/common';
import { OrdersSection } from '../orders/common';
import { CallButton } from '../telephony/common';

function useRecord<T>(kind: 'companies' | 'contacts') {
  const { id } = useParams({ strict: false }) as { id: string };
  return { id, q: useQuery({ queryKey: [kind, 'card', id], queryFn: () => api.get<T>(`/${kind}/${id}`) }) };
}

function useRemove(kind: 'companies' | 'contacts', id: string) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const { t } = useTranslation();
  return useMutation({
    mutationFn: () => api.delete(`/${kind}/${id}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: [kind] });
      toast(t('clients.deleted'));
      void navigate({ to: '/clients', search: { tab: kind } });
    },
  });
}

function Header({ title, kind, actions, children }: { title: string; kind: 'companies' | 'contacts'; actions: React.ReactNode; children?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="mb-6">
      <Link to="/clients" search={{ tab: kind }} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="h-4 w-4" />{t('clients.backToList')}
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
          {children}
        </div>
        <div className="flex gap-2">{actions}</div>
      </div>
    </div>
  );
}

const link = (href: string | null, text?: string | null) => href ? <a href={href} className="text-brand-600 hover:underline" target={href.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer">{text ?? href}</a> : null;

export function CompanyPage() {
  const { t, i18n } = useTranslation();
  const { id, q } = useRecord<Company>('companies');
  const { can } = useSession();
  const fields = useFields('company');
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [adding, setAdding] = useState<'new' | 'link' | null>(null);
  const remove = useRemove('companies', id);
  const qc = useQueryClient();
  const linkOp = useMutation({
    mutationFn: (op: { contactId: string; action: 'primary' | 'unlink' }) => op.action === 'unlink'
      ? api.delete(`/companies/${id}/contacts/${op.contactId}`) : api.patch(`/companies/${id}/contacts/${op.contactId}`, { isPrimary: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['companies'] }),
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const c = q.data;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  return (
    <>
      <Header title={c.name} kind="companies" actions={<>
        {c.canEdit && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>}
        {c.canDelete && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" /></Button>}
      </>}>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {c.isCustomer && <Badge tone="brand">{t('clients.isCustomer')}</Badge>}
          {c.isSupplier && <Badge tone="gray">{t('clients.isSupplier')}</Badge>}
          {c.tags.map((tag) => <TagBadge key={tag.id} tag={tag} />)}
        </div>
      </Header>
      {!c.canEdit && <Alert tone="info" className="mb-4">{t('clients.readOnly')}</Alert>}
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-2">
          <Card className="p-5">
            <dl className="divide-y divide-slate-50">
              {c.legalName && <InfoRow label={t('clients.legalName')}>{c.legalName}</InfoRow>}
              {c.taxId && <InfoRow label={t('clients.taxId')}><span className="font-mono">{c.taxId}</span></InfoRow>}
              {c.vatNumber && <InfoRow label={t('clients.vatNumber')}><span className="font-mono">{c.vatNumber}</span></InfoRow>}
              {c.phone && <InfoRow label={t('clients.phone')}>{link(`tel:${c.phone.replace(/[^\d+]/g, '')}`, c.phone)}<CallButton phone={c.phone} companyId={c.id} /></InfoRow>}
              {c.email && <InfoRow label={t('clients.email')}>{link(`mailto:${c.email}`, c.email)}</InfoRow>}
              {c.website && <InfoRow label={t('clients.website')}>{link(c.website)}</InfoRow>}
              {c.industry && <InfoRow label={t('clients.industry')}>{c.industry}</InfoRow>}
              {c.address && <InfoRow label={t('clients.address')}>{c.address}</InfoRow>}
              {c.currency && <InfoRow label={t('clients.currency')}>{c.currency}</InfoRow>}
              {c.paymentTermsDays > 0 && <InfoRow label={t('clients.paymentTermsDays')}>{c.paymentTermsDays}</InfoRow>}
              {c.priceList && <InfoRow label={t('pricing.priceList')}>{can('catalog.product.read') ? <Link to="/products/price-lists/$id" params={{ id: c.priceList.id }} className="text-brand-700 hover:underline">{c.priceList.name}</Link> : c.priceList.name}</InfoRow>}
              {c.defaultDiscountPct > 0 && <InfoRow label={t('pricing.personalDiscount')}>{c.defaultDiscountPct}%</InfoRow>}
              <CustomFieldList fields={fields.data ?? []} values={c.customFields} />
              <InfoRow label={t('clients.owner')}>{c.ownerName ?? t('clients.notSet')}</InfoRow>
              {c.branch && <InfoRow label={t('clients.branch')}>{c.branch.name}</InfoRow>}
              <InfoRow label={t('clients.created')}>{date.format(new Date(c.createdAt))}{c.createdByName && ` · ${c.createdByName}`}</InfoRow>
            </dl>
            {c.description && <p className="mt-3 whitespace-pre-wrap border-t border-slate-100 pt-3 text-sm text-slate-700">{c.description}</p>}
          </Card>
          <Card className="p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-900">{t('clients.contactPersons')}</h2>
              {c.canEdit && (
                <div className="flex gap-1 whitespace-nowrap">
                  <Button variant="ghost" size="sm" onClick={() => setAdding('link')}><Link2 className="h-4 w-4" />{t('clients.linkShort')}</Button>
                  <Button variant="ghost" size="sm" onClick={() => setAdding('new')}><Plus className="h-4 w-4" />{t('clients.addShort')}</Button>
                </div>
              )}
            </div>
            {linkOp.error && <Alert tone="error" className="mb-2">{errorMessage(t, linkOp.error)}</Alert>}
            {!c.contacts.length ? <p className="text-sm text-slate-400">{t('clients.noContacts')}</p> : (
              <ul className="divide-y divide-slate-100">
                {c.contacts.map((p) => (
                  <li key={p.contactId} className="flex items-start gap-2 py-2.5">
                    <div className="min-w-0 flex-1">
                      <Link to="/clients/contacts/$id" params={{ id: p.contactId }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{contactName(p, t('clients.unnamed'))}</Link>
                      {p.isPrimary && <Badge tone="brand" className="ml-2">{t('clients.primary')}</Badge>}
                      <div className="text-xs text-slate-500">{[p.role ?? p.position, p.phone, p.email].filter(Boolean).join(' · ')}</div>
                    </div>
                    {c.canEdit && <>
                      {!p.isPrimary && <Button variant="ghost" size="icon" aria-label={t('clients.makePrimary')} title={t('clients.makePrimary')} onClick={() => linkOp.mutate({ contactId: p.contactId, action: 'primary' })}><Star className="h-4 w-4" /></Button>}
                      <Button variant="ghost" size="icon" aria-label={t('clients.unlink')} title={t('clients.unlink')} onClick={() => linkOp.mutate({ contactId: p.contactId, action: 'unlink' })}><Unlink className="h-4 w-4" /></Button>
                    </>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <DealsSection filter="companyId" preset={{ company: { id, label: c.name } }} canCreate />
          <TasksSection filter="companyId" preset={{ company: { id, label: c.name } }} canCreate />
          <BalanceCard companyId={id} />
          <ContractsSection companyId={id} canEdit={c.canEdit} />
          <OrdersSection filter="companyId" id={id} />
        </div>
        <div className="lg:col-span-3"><Timeline refKey="companyId" id={id} canWrite={c.canEdit} /></div>
      </div>
      {editing && <CompanyDialog item={c} onClose={() => setEditing(false)} />}
      {adding === 'new' && <ContactDialog item={null} companyId={id} onClose={() => setAdding(null)} />}
      {adding === 'link' && <LinkContactDialog companyId={id} linked={c.contacts.map((x) => x.contactId)} onClose={() => setAdding(null)} />}
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={t('clients.deleteCompany', { name: c.name })} confirmLabel={t('common.delete')}
        loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} onConfirm={() => remove.mutate()} />
    </>
  );
}

function LinkContactDialog({ companyId, linked, onClose }: { companyId: string; linked: string[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const found = useQuery({
    queryKey: ['contacts', 'pick', q],
    queryFn: () => api.get<Page<ContactRow>>(`/contacts?limit=10&sort=name${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  });
  const add = useMutation({
    mutationFn: (contactId: string) => api.post(`/companies/${companyId}/contacts`, { contactId, role: role.trim() || null }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['companies'] }); await qc.invalidateQueries({ queryKey: ['contacts'] }); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('clients.linkContact')}>
      <div className="space-y-3">
        {add.error && <Alert tone="error">{errorMessage(t, add.error)}</Alert>}
        <Field label={t('clients.chooseContact')}>{(p) => <Input {...p} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />}</Field>
        <Field label={t('clients.roleInCompany')} optional={t('common.optional')}>{(p) => <Input {...p} value={role} onChange={(e) => setRole(e.target.value)} />}</Field>
        <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          {found.data?.items.filter((c) => !linked.includes(c.id)).map((c) => (
            <li key={c.id}>
              <button type="button" disabled={add.isPending} onClick={() => add.mutate(c.id)} className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50">
                <div className="font-medium text-slate-900">{contactName(c, t('clients.unnamed'))}</div>
                <div className="text-xs text-slate-500">{[c.position, c.phone, c.email, c.companies.map((x) => x.name).join(', ')].filter(Boolean).join(' · ')}</div>
              </button>
            </li>
          ))}
          {found.data && !found.data.items.filter((c) => !linked.includes(c.id)).length && <li className="px-3 py-4 text-center text-sm text-slate-400">{t('clients.nothingFound')}</li>}
        </ul>
      </div>
    </Dialog>
  );
}

export function ContactPage() {
  const { t, i18n } = useTranslation();
  const { id, q } = useRecord<Contact>('contacts');
  const fields = useFields('contact');
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useRemove('contacts', id);
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const c = q.data;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const name = contactName(c, t('clients.unnamed'));
  return (
    <>
      <Header title={name} kind="contacts" actions={<>
        {c.canEdit && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>}
        {c.canDelete && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" /></Button>}
      </>}>
        {c.position && <p className="mt-1 text-sm text-slate-500">{c.position}</p>}
        {!!c.tags.length && <div className="mt-2 flex flex-wrap gap-1.5">{c.tags.map((tag) => <TagBadge key={tag.id} tag={tag} />)}</div>}
      </Header>
      {!c.canEdit && <Alert tone="info" className="mb-4">{t('clients.readOnly')}</Alert>}
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-2">
        <Card className="h-fit p-5">
          <dl className="divide-y divide-slate-50">
            {c.phone && <InfoRow label={t('clients.phone')}>{link(`tel:${c.phone.replace(/[^\d+]/g, '')}`, c.phone)}<CallButton phone={c.phone} contactId={c.id} /></InfoRow>}
            {c.email && <InfoRow label={t('clients.email')}>{link(`mailto:${c.email}`, c.email)}</InfoRow>}
            {!!c.companies.length && (
              <InfoRow label={t('clients.worksAt')}>
                {c.companies.map((x) => (
                  <div key={x.id}><Link to="/clients/companies/$id" params={{ id: x.id }} className="text-brand-600 hover:underline">{x.name}</Link>{x.role && <span className="text-slate-500"> · {x.role}</span>}</div>
                ))}
              </InfoRow>
            )}
            {c.birthday && <InfoRow label={t('clients.birthday')}>{date.format(new Date(`${c.birthday}T00:00`))}</InfoRow>}
            <CustomFieldList fields={fields.data ?? []} values={c.customFields} />
            <InfoRow label={t('clients.consentMarketing')}>{c.consentMarketing ? `${t('common.yes')}${c.consentAt ? `, ${t('clients.consentSince', { date: date.format(new Date(c.consentAt)) })}` : ''}` : t('common.no')}</InfoRow>
            <InfoRow label={t('clients.owner')}>{c.ownerName ?? t('clients.notSet')}</InfoRow>
            <InfoRow label={t('clients.created')}>{date.format(new Date(c.createdAt))}{c.createdByName && ` · ${c.createdByName}`}</InfoRow>
          </dl>
          {c.description && <p className="mt-3 whitespace-pre-wrap border-t border-slate-100 pt-3 text-sm text-slate-700">{c.description}</p>}
        </Card>
        <DealsSection filter="contactId" preset={{ contact: { id, label: name }, ...(c.companies[0] && { company: { id: c.companies[0].id, label: c.companies[0].name } }) }} canCreate />
        <TasksSection filter="contactId" preset={{ contact: { id, label: name } }} canCreate />
        <OrdersSection filter="contactId" id={id} />
        </div>
        <div className="lg:col-span-3"><Timeline refKey="contactId" id={id} canWrite={c.canEdit} /></div>
      </div>
      {editing && <ContactDialog item={c} onClose={() => setEditing(false)} />}
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={t('clients.deleteContact', { name })} confirmLabel={t('common.delete')}
        loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} onConfirm={() => remove.mutate()} />
    </>
  );
}
