import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, Search, Settings2, Upload, FileSignature } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { CompanyRow, ContactRow, Page } from '@/lib/types';
import { contactName, TagBadge, useTags } from './common';
import { CompanyDialog, ContactDialog } from './forms';

type Tab = 'companies' | 'contacts';
interface Search { tab?: Tab; q?: string; tagId?: string; owner?: string; kind?: string; sort?: string; page?: number; phone?: string }
const LIMIT = 25;

export function ClientsPage() {
  const { t } = useTranslation();
  const { can, me } = useSession();
  const navigate = useNavigate();
  const s = useSearch({ strict: false }) as Search;
  const tab: Tab = s.tab ?? 'companies';
  const page = Math.max(1, Number(s.page) || 1);
  const tags = useTags();
  const [creating, setCreating] = useState(!!s.phone && can('crm.client.create'));
  const [q, setQ] = useState(s.q ?? '');

  const go = (patch: Partial<Search>) => void navigate({ to: '/clients', search: { ...s, page: undefined, ...patch }, replace: true });
  // search as you type, debounced
  useEffect(() => {
    if ((s.q ?? '') === q) return;
    const h = setTimeout(() => go({ q: q || undefined }), 300);
    return () => clearTimeout(h);
  }, [q, s.q]); // eslint-disable-line react-hooks/exhaustive-deps

  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT), sort: s.sort ?? (tab === 'contacts' ? 'name' : '-created') });
  if (s.q) params.set('q', s.q);
  if (s.tagId) params.set('tagId', s.tagId);
  if (s.owner) params.set('ownerId', s.owner === 'mine' ? me?.current?.memberId ?? '' : s.owner);
  if (tab === 'companies' && s.kind) params.set('kind', s.kind);
  const list = useQuery({
    queryKey: [tab, params.toString()],
    queryFn: () => api.get<Page<CompanyRow | ContactRow>>(`/${tab}?${params}`),
    placeholderData: keepPreviousData,
  });
  const filtered = !!(s.q || s.tagId || s.owner || s.kind);
  const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

  let body;
  if (list.isPending) body = <Spinner />;
  else if (list.isError) body = <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert>;
  else if (!list.data.items.length) body = <EmptyState>{filtered ? t('clients.nothingFound') : tab === 'companies' ? t('clients.emptyCompanies') : t('clients.emptyContacts')}</EmptyState>;
  else {
    body = (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">{tab === 'companies' ? t('clients.name') : t('clients.contacts')}</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">{t('clients.phone')} / {t('clients.email')}</th>
              <th className="hidden px-4 py-2.5 font-medium lg:table-cell">{tab === 'companies' ? t('clients.contactsCount') : t('clients.company')}</th>
              <th className="hidden px-4 py-2.5 font-medium sm:table-cell">{t('clients.owner')}</th>
              <th className="hidden px-4 py-2.5 font-medium xl:table-cell">{t('clients.created')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.data.items.map((r) => {
              const isCompany = tab === 'companies';
              const c = r as CompanyRow, p = r as ContactRow;
              return (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <Link to={`/clients/${tab}/$id`} params={{ id: r.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">
                      {isCompany ? c.name : contactName(p, t('clients.unnamed'))}
                    </Link>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {isCompany && c.taxId && <span className="mr-1 font-mono text-xs text-slate-400">{c.taxId}</span>}
                      {isCompany && c.isSupplier && <Badge tone="gray">{t('clients.isSupplier')}</Badge>}
                      {!isCompany && p.position && <span className="mr-1 text-xs text-slate-500">{p.position}</span>}
                      {r.tags.map((tag) => <TagBadge key={tag.id} tag={tag} />)}
                    </div>
                  </td>
                  <td className="hidden px-4 py-3 text-slate-600 md:table-cell">
                    {r.phone && <div>{r.phone}</div>}{r.email && <div className="text-xs text-slate-500">{r.email}</div>}
                  </td>
                  <td className="hidden px-4 py-3 text-slate-600 lg:table-cell">
                    {isCompany ? c.contactCount : p.companies.map((x) => x.name).join(', ')}
                  </td>
                  <td className="hidden px-4 py-3 text-slate-600 sm:table-cell">{r.ownerName ?? <span className="text-slate-400">{t('common.none')}</span>}</td>
                  <td className="hidden px-4 py-3 text-slate-500 xl:table-cell">{fmt.format(new Date(r.createdAt))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <Pager page={page} total={list.data.total} onPage={(n) => void navigate({ to: '/clients', search: { ...s, page: n }, replace: true })} />
      </div>
    );
  }

  return (
    <>
      <PageHeader title={t('clients.title')} subtitle={t('clients.subtitle')} actions={<>
        <Button variant="ghost" onClick={() => void navigate({ to: '/clients/contracts' })}><FileSignature className="h-4 w-4" />{t('contracts.title')}</Button>
        {can('crm.settings.manage') && <Button variant="ghost" onClick={() => void navigate({ to: '/clients/settings' })}><Settings2 className="h-4 w-4" />{t('clients.settings')}</Button>}
        {can('crm.client.import') && can('crm.client.create') && <Button variant="ghost" onClick={() => void navigate({ to: '/clients/import' })}><Upload className="h-4 w-4" />{t('import.open')}</Button>}
        {can('crm.client.create') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" />{tab === 'companies' ? t('clients.addCompany') : t('clients.addContact')}</Button>}
      </>} />
      <Tabs<Tab> value={tab} onChange={(v) => { setQ(''); void navigate({ to: '/clients', search: { tab: v }, replace: true }); }} tabs={[
        { id: 'companies', label: t('clients.companies') },
        { id: 'contacts', label: t('clients.contacts') },
      ]} />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('clients.searchPlaceholder')} aria-label={t('common.search')} />
        </div>
        {!!tags.data?.length && (
          <Select className="w-auto" value={s.tagId ?? ''} onChange={(e) => go({ tagId: e.target.value || undefined })} aria-label={t('clients.tags')}>
            <option value="">{t('clients.allTags')}</option>{tags.data.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        )}
        <Select className="w-auto" value={s.owner ?? ''} onChange={(e) => go({ owner: e.target.value || undefined })} aria-label={t('clients.owner')}>
          <option value="">{t('clients.allOwners')}</option><option value="mine">{t('clients.mine')}</option><option value="none">{t('clients.noOwner')}</option>
        </Select>
        {tab === 'companies' && (
          <Select className="w-auto" value={s.kind ?? ''} onChange={(e) => go({ kind: e.target.value || undefined })} aria-label={t('clients.kind')}>
            <option value="">{t('clients.allKinds')}</option><option value="customer">{t('clients.customers')}</option><option value="supplier">{t('clients.suppliers')}</option>
          </Select>
        )}
      </div>
      <Card>{body}</Card>
      {creating && (tab === 'companies' ? <CompanyDialog item={null} onClose={() => setCreating(false)} /> : <ContactDialog item={null} phone={s.phone} onClose={() => { setCreating(false); if (s.phone) go({ phone: undefined }); }} />)}
    </>
  );
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (n: number) => void }) {
  const { t } = useTranslation();
  const pages = Math.max(1, Math.ceil(total / LIMIT));
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
      <span>{t('clients.shown', { from: (page - 1) * LIMIT + 1, to: Math.min(page * LIMIT, total), total })}</span>
      {pages > 1 && (
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>{t('clients.prev')}</Button>
          <Button variant="ghost" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>{t('clients.next')}</Button>
        </div>
      )}
    </div>
  );
}
