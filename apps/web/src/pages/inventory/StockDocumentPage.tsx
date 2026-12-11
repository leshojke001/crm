import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Ban } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { StockDoc } from '@/lib/types';
import { InfoRow } from '../clients/common';
import { useQty } from '../catalog/common';
import { useMoney } from '../deals/common';

export function StockDocumentPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams({ strict: false }) as { id: string };
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const money = useMoney();
  const qty = useQty();
  const [canceling, setCanceling] = useState(false);
  const q = useQuery({ queryKey: ['stock-documents', 'card', id], queryFn: () => api.get<StockDoc>(`/stock-documents/${id}`) });
  const cancel = useMutation({
    mutationFn: () => api.post<StockDoc>(`/stock-documents/${id}/cancel`, {}),
    onSuccess: async () => {
      setCanceling(false);
      toast(t('inventory.canceled'));
      await Promise.all(['stock-documents', 'products', 'warehouses'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const d = q.data;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const dateTime = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const showCost = d.kind === 'receipt' && d.lines.some((l) => l.unitCost !== undefined);
  const cur = d.currency ?? 'UAH';
  return (
    <>
      <div className="mb-6">
        <Link to="/inventory" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('inventory.back')}</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">{t('inventory.docTitle', { kind: t(`inventory.kind_${d.kind}`), n: d.number })}</h1>
            <div className="mt-2"><Badge tone={d.status === 'posted' ? 'green' : 'red'}>{t(`inventory.status_${d.status}`)}</Badge></div>
          </div>
          {d.status === 'posted' && !d.order && can('inventory.document.cancel') && (
            <Button variant="secondary" onClick={() => setCanceling(true)}><Ban className="h-4 w-4 text-red-600" />{t('inventory.cancel')}</Button>
          )}
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="p-5">
          <dl className="divide-y divide-slate-50">
            <InfoRow label={t('inventory.date')}>{date.format(new Date(`${d.docDate}T00:00`))}</InfoRow>
            <InfoRow label={d.kind === 'transfer' ? t('inventory.from') : t('inventory.warehouse')}>{d.warehouse.name}</InfoRow>
            {d.toWarehouse && <InfoRow label={t('inventory.to')}>{d.toWarehouse.name}</InfoRow>}
            {d.supplier && <InfoRow label={t('inventory.supplier')}><Link to="/clients/companies/$id" params={{ id: d.supplier.id }} className="text-brand-600 hover:underline">{d.supplier.name}</Link></InfoRow>}
            {d.order && <InfoRow label={t('orders.title')}><Link to="/orders/$id" params={{ id: d.order.id }} className="text-brand-600 hover:underline">{t('inventory.orderRef', { n: d.order.number })}</Link></InfoRow>}
            {d.supplierRef && <InfoRow label={t('inventory.supplierRef')}>{d.supplierRef}</InfoRow>}
            <InfoRow label={t('inventory.createdBy')}>{dateTime.format(new Date(d.createdAt))}{d.createdByName && ` · ${d.createdByName}`}</InfoRow>
            {d.canceledAt && <InfoRow label={t('inventory.canceledBy')}>{dateTime.format(new Date(d.canceledAt))}{d.canceledByName && ` · ${d.canceledByName}`}</InfoRow>}
          </dl>
          {d.comment && <p className="mt-3 whitespace-pre-wrap border-t border-slate-100 pt-3 text-sm text-slate-700">{d.comment}</p>}
        </Card>
        <Card className="overflow-x-auto lg:col-span-2">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">#</th>
                <th className="px-4 py-2.5 font-medium">{t('inventory.product')}</th>
                <th className="px-4 py-2.5 text-right font-medium">{d.kind === 'count' ? t('inventory.counted') : t('inventory.qty')}</th>
                {d.kind === 'count' && <th className="px-4 py-2.5 text-right font-medium">{t('inventory.change')}</th>}
                {showCost && <th className="px-4 py-2.5 text-right font-medium">{t('inventory.unitCost')}</th>}
                {showCost && <th className="px-4 py-2.5 text-right font-medium">{t('inventory.sum')}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {d.lines.map((l) => (
                <tr key={l.lineNo} className="align-top">
                  <td className="px-4 py-3 text-slate-400">{l.lineNo}</td>
                  <td className="px-4 py-3">
                    <Link to="/products/$id" params={{ id: l.productId }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{l.productName}{l.variantName && ` · ${l.variantName}`}</Link>
                    <div className="font-mono text-xs text-slate-500">{l.sku}</div>
                    {l.lots.map((x, i) => (
                      <div key={i} className="text-xs text-slate-600">{t('inventory.lot')} <span className="font-mono">{x.lotNumber}</span>{x.expiresOn && ` · ${t('inventory.expires')} ${date.format(new Date(`${x.expiresOn}T00:00`))}`} · {qty(x.qty)}</div>
                    ))}
                    {l.serials.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{l.serials.map((s) => <span key={s} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">{s}</span>)}</div>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right text-slate-900">{qty(l.qty, l.unit)}</td>
                  {d.kind === 'count' && <td className={`whitespace-nowrap px-4 py-3 text-right ${(l.change ?? 0) < 0 ? 'text-red-700' : (l.change ?? 0) > 0 ? 'text-emerald-700' : 'text-slate-500'}`}>{(l.change ?? 0) > 0 ? '+' : ''}{qty(l.change ?? 0)}</td>}
                  {showCost && <td className="whitespace-nowrap px-4 py-3 text-right text-slate-600">{l.unitCost != null ? money(l.unitCost, cur) : '—'}</td>}
                  {showCost && <td className="whitespace-nowrap px-4 py-3 text-right text-slate-900">{l.unitCost != null ? money(l.unitCost * l.qty, cur) : '—'}</td>}
                </tr>
              ))}
            </tbody>
            {showCost && d.totalCost != null && (
              <tfoot><tr className="border-t border-slate-200"><td colSpan={4} className="px-4 py-3 text-right font-medium text-slate-600">{t('inventory.total')}</td><td className="px-4 py-3 text-right font-semibold text-slate-900">{money(d.totalCost, cur)}</td></tr></tfoot>
            )}
          </table>
        </Card>
      </div>
      <ConfirmDialog open={canceling} onOpenChange={(o) => { setCanceling(o); if (!o) cancel.reset(); }} title={t('inventory.cancelConfirm')} confirmLabel={t('inventory.cancel')}
        loading={cancel.isPending} error={cancel.error ? errorMessage(t, cancel.error) : undefined} onConfirm={() => cancel.mutate()} />
    </>
  );
}
