import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, Search } from 'lucide-react';
import { ORDER_STATUSES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { OrderRow, Page } from '@/lib/types';
import { Pager } from '../catalog/common';
import { useMoney } from '../deals/common';
import { customerName, OrderStatusBadge } from './common';

interface Search { q?: string; status?: string; owner?: string; page?: number }
const LIMIT = 25;

export function OrdersPage() {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const money = useMoney();
  const s = useSearch({ strict: false }) as Search;
  const page = Math.max(1, Number(s.page) || 1);
  const [q, setQ] = useState(s.q ?? '');
  const go = (patch: Partial<Search>) => void navigate({ to: '/orders', search: { ...s, page: undefined, ...patch }, replace: true });
  useEffect(() => {
    if ((s.q ?? '') === q) return;
    const h = setTimeout(() => go({ q: q || undefined }), 300);
    return () => clearTimeout(h);
  }, [q, s.q]); // eslint-disable-line react-hooks/exhaustive-deps
  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
  if (s.q) params.set('q', s.q);
  if (s.status) params.set('status', s.status);
  if (s.owner) params.set('ownerId', s.owner);
  const list = useQuery({ queryKey: ['orders', params.toString()], queryFn: () => api.get<Page<OrderRow>>(`/orders?${params}`), placeholderData: keepPreviousData });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const filtered = !!(s.q || s.status || s.owner);

  return (
    <>
      <PageHeader title={t('orders.title')} subtitle={t('orders.subtitle')} actions={
        can('sales.order.manage') && <Button onClick={() => void navigate({ to: '/orders/new' })}><Plus className="h-4 w-4" />{t('orders.add')}</Button>
      } />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('orders.searchPlaceholder')} aria-label={t('common.search')} />
        </div>
        <Select className="w-auto" value={s.status ?? ''} onChange={(e) => go({ status: e.target.value || undefined })} aria-label={t('orders.status')}>
          <option value="">{t('orders.allStatuses')}</option><option value="open">{t('orders.status_open')}</option>
          {ORDER_STATUSES.map((x) => <option key={x} value={x}>{t(`orders.status_${x}`)}</option>)}
        </Select>
        <Select className="w-auto" value={s.owner ?? ''} onChange={(e) => go({ owner: e.target.value || undefined })} aria-label={t('orders.owner')}>
          <option value="">{t('clients.allOwners')}</option><option value="me">{t('orders.mine')}</option>
        </Select>
      </div>
      <Card>
        {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert> : !list.data.items.length ? <EmptyState>{filtered ? t('orders.nothingFound') : t('orders.empty')}</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t('orders.number')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('orders.customer')}</th>
                  <th className="hidden px-4 py-2.5 font-medium md:table-cell">{t('orders.date')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('orders.status')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('orders.total')}</th>
                  <th className="hidden px-4 py-2.5 font-medium lg:table-cell">{t('orders.owner')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.data.items.map((o) => (
                  <tr key={o.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3"><Link to="/orders/$id" params={{ id: o.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{o.number}</Link>{o.source !== 'manual' && <div className="text-xs text-slate-500">{t(`integrations.kind_${o.source}`)}{o.externalNumber && ` #${o.externalNumber}`}</div>}</td>
                    <td className="px-4 py-3 text-slate-700">{customerName(o, t('orders.noCustomer'))}<div className="text-xs text-slate-500">{t('orders.itemsCount', { n: o.itemCount })}</div></td>
                    <td className="hidden whitespace-nowrap px-4 py-3 text-slate-600 md:table-cell">{date.format(new Date(o.orderedAt))}</td>
                    <td className="px-4 py-3"><OrderStatusBadge status={o.status} /></td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-slate-900">{money(o.total, o.currency)}</td>
                    <td className="hidden px-4 py-3 text-slate-600 lg:table-cell">{o.ownerName ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={page} total={list.data.total} limit={LIMIT} onPage={(n) => void navigate({ to: '/orders', search: { ...s, page: n }, replace: true })} />
          </div>
        )}
      </Card>
    </>
  );
}
