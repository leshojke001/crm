import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Ban, Search } from 'lucide-react';
import { Checkbox, Input } from '@/components/ui/form';
import { Alert, Card, EmptyState, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Receivables } from '@/lib/types';
import { Pager } from '../catalog/common';
import { useMoney } from '../deals/common';
import { AGING_KEYS } from './BalanceCard';

/** Who owes how much, how late, against which limit. */
export function ReceivablesTab() {
  const { t, i18n } = useTranslation();
  const money = useMoney();
  const [q, setQ] = useState('');
  const [overdue, setOverdue] = useState(false);
  const [page, setPage] = useState(1);
  const r = useQuery({
    queryKey: ['receivables', q, overdue, page],
    queryFn: () => api.get<Receivables>(`/receivables?page=${page}&limit=25${q ? `&q=${encodeURIComponent(q)}` : ''}${overdue ? '&overdue=true' : ''}`),
    placeholderData: (p) => p,
  });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  return (
    <>
      {r.data && (
        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <Card className="p-4"><div className="text-sm text-slate-500">{t('credit.totalDebt')}</div><div className="text-2xl font-semibold text-slate-900">{money(r.data.totals.debt, r.data.currency)}</div></Card>
          <Card className="p-4"><div className="text-sm text-slate-500">{t('credit.totalOverdue')}</div><div className={`text-2xl font-semibold ${r.data.totals.overdue > 0 ? 'text-red-700' : 'text-slate-900'}`}>{money(r.data.totals.overdue, r.data.currency)}</div></Card>
          <Card className="p-4"><div className="text-sm text-slate-500">{t('credit.totalPrepaid')}</div><div className="text-2xl font-semibold text-slate-900">{money(r.data.totals.prepaid, r.data.currency)}</div></Card>
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-4">
        <div className="relative w-72"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <Input className="pl-8" placeholder={t('common.search')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
        <Checkbox label={t('credit.onlyOverdue')} checked={overdue} onChange={(e) => { setOverdue(e.target.checked); setPage(1); }} />
      </div>
      {r.isPending ? <Spinner /> : r.isError ? <Alert tone="error">{errorMessage(t, r.error)}</Alert> : !r.data.items.length ? <EmptyState>{t('credit.noDebts')}</EmptyState> : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-100 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">{t('orders.company')}</th>
                <th className="px-4 py-2.5 text-right font-medium">{t('credit.debt')}</th>
                {AGING_KEYS.map((k) => <th key={k} className="hidden px-3 py-2.5 text-right font-medium lg:table-cell">{t(`credit.aging_${k}`)}</th>)}
                <th className="hidden px-4 py-2.5 text-right font-medium md:table-cell">{t('credit.limit')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50 tabular-nums">
              {r.data.items.map((x) => (
                <tr key={x.company.id}>
                  <td className="px-4 py-2.5">
                    <Link to="/clients/companies/$id" params={{ id: x.company.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{x.company.name}</Link>
                    {x.isBlocked && <Ban className="ml-1 inline h-3.5 w-3.5 text-red-600" aria-label={t('credit.blocked')} />}
                    {x.oldestDueDate && <div className="text-xs text-red-700">{t('credit.overdueSince', { date: date.format(new Date(x.oldestDueDate)) })}</div>}
                  </td>
                  <td className={`px-4 py-2.5 text-right font-medium ${x.balance < 0 ? 'text-emerald-700' : 'text-slate-900'}`}>{money(x.balance, r.data.currency)}</td>
                  {AGING_KEYS.map((k) => <td key={k} className={`hidden px-3 py-2.5 text-right lg:table-cell ${k !== 'notDue' && x.aging[k] > 0 ? 'text-red-700' : 'text-slate-500'}`}>{x.aging[k] ? money(x.aging[k], r.data.currency) : '—'}</td>)}
                  <td className="hidden px-4 py-2.5 text-right text-slate-500 md:table-cell">{x.creditLimit === null ? '—' : money(x.creditLimit, r.data.currency)}</td>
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
