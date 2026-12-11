import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { OrderRow, OrderStatus, Page } from '@/lib/types';
import { useMoney } from '../deals/common';

const TONES: Record<OrderStatus, 'gray' | 'brand' | 'amber' | 'green' | 'red'> = { new: 'gray', confirmed: 'brand', shipped: 'amber', completed: 'green', canceled: 'red' };

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const { t } = useTranslation();
  return <Badge tone={TONES[status]}>{t(`orders.status_${status}`)}</Badge>;
}

export const customerName = (o: OrderRow, retail: string) => o.company?.name ?? o.contact?.name ?? retail;

/** Orders of a company, contact or deal, on its card. */
export function OrdersSection({ filter, id }: { filter: 'companyId' | 'contactId' | 'dealId'; id: string }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const money = useMoney();
  const q = useQuery({ queryKey: ['orders', filter, id], queryFn: () => api.get<Page<OrderRow>>(`/orders?${filter}=${id}&limit=20`), enabled: can('sales.order.read') });
  if (!can('sales.order.read')) return null;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t('orders.title')}{q.data ? ` · ${q.data.total}` : ''}</h2>
        {can('sales.order.manage') && <Button variant="ghost" size="sm" onClick={() => void navigate({ to: '/orders/new', search: { [filter]: id } })}><Plus className="h-4 w-4" />{t('clients.addShort')}</Button>}
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : !q.data.items.length ? <p className="text-sm text-slate-400">{t('orders.empty')}</p> : (
        <ul className="divide-y divide-slate-100">
          {q.data.items.map((o) => (
            <li key={o.id} className="flex items-center gap-2 py-2.5">
              <div className="min-w-0 flex-1">
                <Link to="/orders/$id" params={{ id: o.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{t('orders.orderTitle', { n: o.number })}</Link>
                <div className="text-xs text-slate-500">{date.format(new Date(o.orderedAt))} · {money(o.total, o.currency)}</div>
              </div>
              <OrderStatusBadge status={o.status} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
