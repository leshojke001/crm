import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, Search } from 'lucide-react';
import { INVOICE_STATUSES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { ReceivablesTab } from '../receivables/ReceivablesTab';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { InvoiceRow, Page, PaymentRow } from '@/lib/types';
import { Pager } from '../catalog/common';
import { useMoney } from '../deals/common';
import { InvoiceStatusBadge } from './common';

type Tab = 'invoices' | 'payments' | 'receivables';
interface Search { tab?: Tab; q?: string; status?: string; direction?: string; page?: number }
const LIMIT = 25;

export function InvoicesPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const s = useSearch({ strict: false }) as Search;
  const tab: Tab = s.tab ?? 'invoices';
  return (
    <>
      <PageHeader title={t('invoices.title')} subtitle={t('invoices.subtitle')} actions={
        tab === 'invoices' && can('finance.invoice.manage') && <Button onClick={() => void navigate({ to: '/invoices/new' })}><Plus className="h-4 w-4" />{t('invoices.add')}</Button>
      } />
      <Tabs<Tab> value={tab} onChange={(v) => void navigate({ to: '/invoices', search: { tab: v }, replace: true })} tabs={[
        { id: 'invoices', label: t('invoices.invoicesTab') }, { id: 'payments', label: t('invoices.paymentsTab') }, { id: 'receivables', label: t('credit.receivablesTab') },
      ]} />
      {tab === 'invoices' ? <Invoices s={s} /> : tab === 'payments' ? <Payments s={s} /> : <ReceivablesTab />}
    </>
  );
}

function Invoices({ s }: { s: Search }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const money = useMoney();
  const page = Math.max(1, Number(s.page) || 1);
  const [q, setQ] = useState(s.q ?? '');
  const go = (patch: Partial<Search>) => void navigate({ to: '/invoices', search: { ...s, page: undefined, ...patch }, replace: true });
  useEffect(() => {
    if ((s.q ?? '') === q) return;
    const h = setTimeout(() => go({ q: q || undefined }), 300);
    return () => clearTimeout(h);
  }, [q, s.q]); // eslint-disable-line react-hooks/exhaustive-deps
  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
  if (s.q) params.set('q', s.q);
  if (s.status) params.set('status', s.status);
  const list = useQuery({
    queryKey: ['invoices', params.toString()],
    queryFn: () => api.get<Page<InvoiceRow> & { sums: { total: number; paid: number } }>(`/invoices?${params}`), placeholderData: keepPreviousData,
  });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const d = (x: string) => date.format(new Date(`${x}T00:00`));
  const cur = list.data?.items[0]?.currency;
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('invoices.searchPlaceholder')} aria-label={t('common.search')} />
        </div>
        <Select className="w-auto" value={s.status ?? ''} onChange={(e) => go({ status: e.target.value || undefined })} aria-label={t('invoices.status')}>
          <option value="">{t('invoices.allStatuses')}</option><option value="unpaid">{t('invoices.status_unpaid')}</option><option value="overdue">{t('invoices.status_overdue')}</option>
          {INVOICE_STATUSES.map((x) => <option key={x} value={x}>{t(`invoices.status_${x}`)}</option>)}
        </Select>
      </div>
      <Card>
        {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert> : !list.data.items.length ? <EmptyState>{s.q || s.status ? t('invoices.nothingFound') : t('invoices.empty')}</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t('invoices.number')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('invoices.customer')}</th>
                  <th className="hidden px-4 py-2.5 font-medium md:table-cell">{t('invoices.date')}</th>
                  <th className="hidden px-4 py-2.5 font-medium md:table-cell">{t('invoices.dueDate')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('invoices.status')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('invoices.total')}</th>
                  <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">{t('invoices.balance')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.data.items.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3"><Link to="/invoices/$id" params={{ id: r.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{r.number}</Link></td>
                    <td className="px-4 py-3 text-slate-700">{r.company?.name ?? r.contact?.name ?? '—'}{r.order && <div className="text-xs text-slate-500">{t('inventory.orderRef', { n: r.order.number })}</div>}</td>
                    <td className="hidden whitespace-nowrap px-4 py-3 text-slate-600 md:table-cell">{d(r.issueDate)}</td>
                    <td className={`hidden whitespace-nowrap px-4 py-3 md:table-cell ${r.overdue ? 'font-medium text-red-600' : 'text-slate-600'}`}>{r.dueDate ? d(r.dueDate) : '—'}</td>
                    <td className="px-4 py-3"><InvoiceStatusBadge status={r.status} overdue={r.overdue} /></td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-slate-900">{money(r.total, r.currency)}</td>
                    <td className="hidden whitespace-nowrap px-4 py-3 text-right text-slate-600 sm:table-cell">{r.status === 'void' ? '—' : money(r.balance, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {cur && list.data.items.every((x) => x.currency === cur) && (
              <p className="border-t border-slate-100 px-4 py-2 text-right text-sm text-slate-600">{t('invoices.sums', { total: money(list.data.sums.total, cur), paid: money(list.data.sums.paid, cur) })}</p>
            )}
            <Pager page={page} total={list.data.total} limit={LIMIT} onPage={(n) => void navigate({ to: '/invoices', search: { ...s, page: n }, replace: true })} />
          </div>
        )}
      </Card>
    </>
  );
}

function Payments({ s }: { s: Search }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const money = useMoney();
  const page = Math.max(1, Number(s.page) || 1);
  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
  if (s.direction) params.set('direction', s.direction);
  const list = useQuery({ queryKey: ['payments', params.toString()], queryFn: () => api.get<Page<PaymentRow>>(`/payments?${params}`), placeholderData: keepPreviousData });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <Select className="w-auto" value={s.direction ?? ''} onChange={(e) => void navigate({ to: '/invoices', search: { tab: 'payments', direction: e.target.value || undefined }, replace: true })} aria-label={t('invoices.allDirections')}>
          <option value="">{t('invoices.allDirections')}</option><option value="in">{t('invoices.direction_in')}</option><option value="out">{t('invoices.direction_out')}</option>
        </Select>
      </div>
      <Card>
        {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert> : !list.data.items.length ? <EmptyState>{t('invoices.emptyPayments')}</EmptyState> : (
          <div className="overflow-x-auto">
            <ul className="divide-y divide-slate-100 text-sm">
              {list.data.items.map((p) => (
                <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-3">
                  <div className="min-w-0">
                    <div className="text-slate-900">
                      {p.invoice && <Link to="/invoices/$id" params={{ id: p.invoice.id }} className="text-brand-600 hover:underline">{t('invoices.paymentFor', { n: p.invoice.number })}</Link>}
                      {p.return?.orderId && <Link to="/orders/$id" params={{ id: p.return.orderId }} className="text-brand-600 hover:underline">{t('invoices.refundFor', { n: p.return.number })}</Link>}
                      {p.company?.name && <span className="text-slate-600"> · {p.company.name}</span>}
                    </div>
                    <div className="text-xs text-slate-500">
                      {date.format(new Date(`${p.paidOn}T00:00`))} · {t(`invoices.method_${p.method}`)}{p.reference && ` · ${p.reference}`}{p.by && ` · ${p.by}`}
                    </div>
                  </div>
                  <span className={p.direction === 'in' ? 'font-medium text-emerald-700' : 'font-medium text-red-700'}>{p.direction === 'in' ? '+' : '−'}{money(p.amount, p.currency)}</span>
                </li>
              ))}
            </ul>
            <Pager page={page} total={list.data.total} limit={LIMIT} onPage={(n) => void navigate({ to: '/invoices', search: { ...s, page: n }, replace: true })} />
          </div>
        )}
      </Card>
    </>
  );
}
