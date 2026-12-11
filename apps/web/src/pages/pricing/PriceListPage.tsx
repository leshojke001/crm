import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Pencil, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Page, PriceList, ProductRow } from '@/lib/types';
import { useMoney } from '../deals/common';
import { pctLabel, PriceListDialog } from './common';

interface Row { key: string; variantId: string; label: string; sku: string | null; basePrice: number; minQty: string; price: string }
let seq = 0;
const num = (s: string) => Number(s.trim().replace(',', '.'));

/** One price list: its terms and the table of special prices (several rows per product = quantity tiers). */
export function PriceListPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams({ strict: false }) as { id: string };
  const { can } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const money = useMoney();
  const manage = can('catalog.pricelist.manage');
  const q = useQuery({ queryKey: ['price-lists', id], queryFn: () => api.get<PriceList>(`/price-lists/${id}`) });
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<{ text: string; key?: string } | null>(null);

  const fromServer = (pl: PriceList) => setRows(pl.items.map((i) => ({
    key: `r${++seq}`, variantId: i.variantId, label: i.variantName ? `${i.productName} · ${i.variantName}` : i.productName, sku: i.sku,
    basePrice: i.basePrice, minQty: String(i.minQty), price: String(i.price),
  })));
  useEffect(() => { if (q.data && !dirty) fromServer(q.data); }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () => api.put<PriceList>(`/price-lists/${id}/items`, { items: rows.map((r) => ({ variantId: r.variantId, minQty: r.minQty.trim() || 1, price: r.price.trim() })) }),
    onSuccess: async (pl) => { setDirty(false); setError(null); fromServer(pl); qc.setQueryData(['price-lists', id], pl); await qc.invalidateQueries({ queryKey: ['price-lists'], exact: true }); toast(t('common.saved')); },
    onError: (err) => {
      const det = err instanceof ApiError ? (err.details as { line?: number } | { path: string; message: string }[] | undefined) : undefined;
      const issue = Array.isArray(det) ? det[0] : undefined;
      const line = Array.isArray(det) ? (issue?.path.match(/^items\.(\d+)/)?.[1] ? Number(issue.path.split('.')[1]) + 1 : undefined) : det?.line;
      const code = issue ? issue.message : (err as ApiError).code;
      setError({ text: line ? `${t('inventory.line', { n: line })}: ${t(`errors.${code}`, { defaultValue: errorMessage(t, err) })}` : errorMessage(t, err), key: line ? rows[line - 1]?.key : undefined });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/price-lists/${id}`),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['price-lists'] }); void navigate({ to: '/products/price-lists' }); },
  });

  const searchVariants = async (s: string): Promise<PickerItem[]> => {
    const res = await api.get<Page<ProductRow>>(`/products?limit=10&sort=name${s ? `&q=${encodeURIComponent(s)}` : ''}`);
    return res.items.flatMap((p) => p.variants.map((v) => ({
      id: JSON.stringify({ v: v.id, l: v.name ? `${p.name} · ${v.name}` : p.name, s: v.sku, p: v.price }),
      label: v.name ? `${p.name} · ${v.name}` : p.name, hint: [v.sku, money(v.price, v.currency)].filter(Boolean).join(' · '),
    })));
  };
  const add = (it: PickerItem | null) => {
    if (!it) return;
    const x = JSON.parse(it.id) as { v: string; l: string; s: string | null; p: number };
    const tiers = rows.filter((r) => r.variantId === x.v);
    setRows([...rows, { key: `r${++seq}`, variantId: x.v, label: x.l, sku: x.s, basePrice: x.p, minQty: tiers.length ? '' : '1', price: '' }]);
    setDirty(true);
  };
  const patch = (key: string, p: Partial<Row>) => { setRows(rows.map((r) => (r.key === key ? { ...r, ...p } : r))); setDirty(true); };
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? rows.filter((r) => r.label.toLowerCase().includes(f) || (r.sku ?? '').toLowerCase().includes(f)) : rows;
  }, [rows, filter]);

  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const pl = q.data;
  const cur = pl.currency;

  return (
    <>
      <Link to="/products/price-lists" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('pricing.back')}</Link>
      <PageHeader title={pl.name} subtitle={t('pricing.cardSubtitle', { currency: cur, n: pl.companyCount })} actions={manage && <>
        <Button variant="ghost" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>
        <Button variant="danger-ghost" onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" />{t('common.delete')}</Button>
      </>} />
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        {!pl.isActive && <Badge tone="amber">{t('pricing.inactive')}</Badge>}
        <Badge>{t('pricing.otherProducts')}: {pl.baseDiscountPct ? pctLabel(pl.baseDiscountPct, i18n.language) : t('pricing.baseShort')}</Badge>
        {(pl.validFrom || pl.validTo) && <Badge>{pl.validFrom ?? '…'} – {pl.validTo ?? '…'}</Badge>}
      </div>
      {pl.comment && <p className="mb-4 whitespace-pre-wrap text-sm text-slate-600">{pl.comment}</p>}

      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-slate-900">{t('pricing.prices')}</h2>
            <p className="text-xs text-slate-500">{t('pricing.tiersHint')}</p>
          </div>
          {rows.length > 10 && (
            <div className="relative w-64"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <Input className="pl-8" placeholder={t('common.search')} value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
          )}
        </div>
        {error && <Alert tone="error" className="mb-3">{error.text}</Alert>}
        {!rows.length ? <EmptyState>{t('pricing.noPrices')}</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr><th className="py-2 pr-3 font-medium">{t('orders.product')}</th><th className="px-3 py-2 text-right font-medium">{t('pricing.basePrice')}</th><th className="w-32 px-3 py-2 font-medium">{t('pricing.fromQty')}</th><th className="w-36 px-3 py-2 font-medium">{t('pricing.price')}, {cur}</th><th className="px-3 py-2 text-right font-medium">{t('pricing.diff')}</th><th className="w-10" /></tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {shown.map((r) => {
                  const price = num(r.price);
                  const diff = r.basePrice > 0 && Number.isFinite(price) && r.price.trim() ? Math.round((1 - price / r.basePrice) * 1000) / 10 : null;
                  return (
                    <tr key={r.key} className={error?.key === r.key ? 'bg-red-50' : ''}>
                      <td className="py-2 pr-3"><div className="text-slate-900">{r.label}</div>{r.sku && <div className="text-xs text-slate-400">{r.sku}</div>}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-500">{money(r.basePrice, cur)}</td>
                      <td className="px-3 py-2">{manage ? <Input aria-label={t('pricing.fromQty')} inputMode="decimal" value={r.minQty} placeholder="1" onChange={(e) => patch(r.key, { minQty: e.target.value })} /> : <span className="tabular-nums">{r.minQty}</span>}</td>
                      <td className="px-3 py-2">{manage ? <Input aria-label={t('pricing.price')} inputMode="decimal" value={r.price} onChange={(e) => patch(r.key, { price: e.target.value })} /> : <span className="tabular-nums">{money(price, cur)}</span>}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-500">{diff === null ? '' : pctLabel(diff, i18n.language)}</td>
                      <td className="py-2 pl-1">{manage && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => { setRows(rows.filter((x) => x.key !== r.key)); setDirty(true); }}><Trash2 className="h-4 w-4" /></Button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {manage && (
          <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
            <div className="w-full max-w-md">
              <Field label={t('pricing.addProduct')}>{(p) => <RecordPicker id={p.id} queryKey="price-list-variants" placeholder={t('inventory.pickProduct')} value={null} onChange={add} search={searchVariants} />}</Field>
            </div>
            <div className="flex gap-2">
              {dirty && <Button variant="ghost" onClick={() => { setDirty(false); setError(null); fromServer(pl); }}>{t('common.cancel')}</Button>}
              <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>{t('pricing.savePrices')}</Button>
            </div>
          </div>
        )}
      </Card>
      {editing && <PriceListDialog item={pl} onClose={() => setEditing(false)} />}
      <ConfirmDialog open={deleting} onOpenChange={(o) => { setDeleting(o); if (!o) remove.reset(); }} title={t('pricing.deleteConfirm', { name: pl.name, n: pl.companyCount })}
        confirmLabel={t('common.delete')} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} onConfirm={() => remove.mutate()} />
    </>
  );
}
