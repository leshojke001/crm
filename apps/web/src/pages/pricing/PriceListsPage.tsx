import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import { pctLabel, PriceListDialog, usePriceLists } from './common';

/** Price lists: special prices for groups of customers (wholesale, dealers…), assigned on the company card. */
export function PriceListsPage() {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const lists = usePriceLists();
  const [adding, setAdding] = useState(false);
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const period = (from: string | null, to: string | null) =>
    from && to ? `${date.format(new Date(from))} – ${date.format(new Date(to))}` : from ? t('pricing.since', { date: date.format(new Date(from)) }) : to ? t('pricing.until', { date: date.format(new Date(to)) }) : t('pricing.always');

  return (
    <>
      <Link to="/products" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('catalog.back')}</Link>
      <PageHeader title={t('pricing.title')} subtitle={t('pricing.subtitle')}
        actions={can('catalog.pricelist.manage') && <Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" />{t('pricing.addList')}</Button>} />
      {lists.isPending ? <Spinner /> : lists.isError ? <Alert tone="error">{errorMessage(t, lists.error)}</Alert> : !lists.data.length ? <EmptyState>{t('pricing.empty')}</EmptyState> : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-100 text-xs text-slate-500">
              <tr><th className="px-4 py-2 font-medium">{t('pricing.name')}</th><th className="px-4 py-2 font-medium">{t('pricing.otherProducts')}</th><th className="px-4 py-2 font-medium">{t('pricing.period')}</th><th className="px-4 py-2 text-right font-medium">{t('pricing.prices')}</th><th className="px-4 py-2 text-right font-medium">{t('pricing.companies')}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {lists.data.map((l) => (
                <tr key={l.id} className="cursor-pointer hover:bg-slate-50" onClick={() => void navigate({ to: '/products/price-lists/$id', params: { id: l.id } })}>
                  <td className="px-4 py-2.5">
                    <Link to="/products/price-lists/$id" params={{ id: l.id }} className="font-medium text-slate-900 hover:text-brand-700">{l.name}</Link>
                    <span className="ml-2 text-xs text-slate-400">{l.currency}</span>
                    {!l.isActive && <Badge className="ml-2">{t('pricing.inactive')}</Badge>}
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">{l.baseDiscountPct ? pctLabel(l.baseDiscountPct, i18n.language) : t('pricing.baseShort')}</td>
                  <td className="px-4 py-2.5 text-slate-700">{period(l.validFrom, l.validTo)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{l.itemCount}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{l.companyCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {adding && <PriceListDialog item={null} onClose={() => setAdding(false)} onSaved={(id) => void navigate({ to: '/products/price-lists/$id', params: { id } })} />}
    </>
  );
}
