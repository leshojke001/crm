import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Search } from 'lucide-react';
import { Input, Select } from '@/components/ui/form';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Contract, Page } from '@/lib/types';
import { Pager } from '../catalog/common';
import { ContractStateBadge, useContractTitle } from './common';

const STATES = ['in_force', 'expiring', 'expired', 'draft', 'terminated'] as const;

/** All contracts with customers; "expiring" = in force and ending within 30 days. */
export function ContractsPage() {
  const { t, i18n } = useTranslation();
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const [page, setPage] = useState(1);
  const r = useQuery({
    queryKey: ['contracts', 'all', q, state, page],
    queryFn: () => api.get<Page<Contract>>(`/contracts?page=${page}&limit=25${q ? `&q=${encodeURIComponent(q)}` : ''}${state ? `&state=${state}` : ''}`),
    placeholderData: (p) => p,
  });
  const title = useContractTitle();
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  return (
    <>
      <Link to="/clients" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('nav.clients')}</Link>
      <PageHeader title={t('contracts.title')} subtitle={t('contracts.subtitle')} />
      <div className="mb-3 flex flex-wrap gap-3">
        <div className="relative w-72"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <Input className="pl-8" placeholder={t('contracts.search')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
        <Select className="w-56" aria-label={t('contracts.status')} value={state} onChange={(e) => { setState(e.target.value); setPage(1); }}>
          <option value="">{t('contracts.allStates')}</option>{STATES.map((s) => <option key={s} value={s}>{t(`contracts.filter_${s}`)}</option>)}
        </Select>
      </div>
      {r.isPending ? <Spinner /> : r.isError ? <Alert tone="error">{errorMessage(t, r.error)}</Alert> : !r.data.items.length ? <EmptyState>{t('contracts.empty')}</EmptyState> : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-100 text-xs text-slate-500">
              <tr><th className="px-4 py-2.5 font-medium">{t('contracts.contract')}</th><th className="px-4 py-2.5 font-medium">{t('orders.company')}</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">{t('contracts.validity')}</th><th className="px-4 py-2.5 font-medium">{t('contracts.status')}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {r.data.items.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-2.5"><div className="font-medium text-slate-900">{title(c)}</div>{c.title && <div className="text-xs text-slate-500">{c.title}</div>}</td>
                  <td className="px-4 py-2.5"><Link to="/clients/companies/$id" params={{ id: c.company.id }} className="text-brand-700 hover:underline">{c.company.name}</Link></td>
                  <td className="hidden px-4 py-2.5 text-slate-600 md:table-cell">{date.format(new Date(c.validFrom))} – {c.validTo ? date.format(new Date(c.validTo)) : t('contracts.openEnded')}</td>
                  <td className="px-4 py-2.5"><ContractStateBadge state={c.state} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {r.data && <Pager page={page} total={r.data.total} limit={r.data.limit} onPage={setPage} />}
    </>
  );
}
