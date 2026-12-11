import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, PackagePlus, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Movement, Page, Product, ProductStock } from '@/lib/types';
import { InfoRow } from '../clients/common';
import { useMoney } from '../deals/common';
import { Pager, ProductDialog, useQty, useWarehouses } from './common';

export function ProductPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams({ strict: false }) as { id: string };
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const money = useMoney();
  const qty = useQty();
  const q = useQuery({ queryKey: ['products', 'card', id], queryFn: () => api.get<Product>(`/products/${id}`) });
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.delete(`/products/${id}`),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['products'] }); toast(t('clients.deleted')); void navigate({ to: '/products' }); },
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const p = q.data;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const cur = p.currency ?? p.variants[0]?.currency ?? 'UAH';
  const multi = p.variants.length > 1;
  const goods = p.kind === 'goods';
  const canStock = goods && can('inventory.stock.read');

  return (
    <>
      <div className="mb-6">
        <Link to="/products" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('catalog.back')}</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-slate-900">{p.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge tone={goods ? 'gray' : 'brand'}>{t(`catalog.kind_${p.kind}`)}</Badge>
              {p.tracking !== 'none' && <Badge>{t(`catalog.tracking_${p.tracking}`)}</Badge>}
              {!p.isActive && <Badge tone="amber">{t('catalog.inactive')}</Badge>}
              {p.low && <Badge tone="amber">{t('catalog.low')}</Badge>}
            </div>
          </div>
          <div className="flex gap-2">
            {goods && can('inventory.document.post') && (
              <Button variant="secondary" onClick={() => void navigate({ to: '/inventory/new', search: { kind: 'receipt', productId: p.id } })}><PackagePlus className="h-4 w-4" />{t('inventory.kind_receipt')}</Button>
            )}
            {can('catalog.product.manage') && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>}
            {can('catalog.product.manage') && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" /></Button>}
          </div>
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-2">
          <Card className="p-5">
            <dl className="divide-y divide-slate-50">
              <InfoRow label={t('catalog.category')}>{p.category?.name ?? t('catalog.noCategory')}</InfoRow>
              <InfoRow label={t('catalog.unit')}>{p.unit ? `${p.unit.code} · ${p.unit.name}` : '—'}</InfoRow>
              {p.brand && <InfoRow label={t('catalog.brand')}>{p.brand}</InfoRow>}
              <InfoRow label={t('catalog.vat')}>{p.vatRate === null ? t('catalog.noVat') : `${p.vatRate}%`}</InfoRow>
              {p.uktzed && <InfoRow label={t(p.kind === 'service' ? 'catalog.dkpp' : 'catalog.uktzed')}><span className="font-mono">{p.uktzed}</span></InfoRow>}
              {p.tracking === 'lot' && p.shelfLifeDays && <InfoRow label={t('catalog.shelfLife')}>{p.shelfLifeDays}</InfoRow>}
              <InfoRow label={t('catalog.created')}>{date.format(new Date(p.createdAt))}{p.createdByName && ` · ${p.createdByName}`}</InfoRow>
            </dl>
            {p.description && <p className="mt-3 whitespace-pre-wrap border-t border-slate-100 pt-3 text-sm text-slate-700">{p.description}</p>}
          </Card>
          <Card className="p-5">
            <h2 className="mb-3 font-semibold text-slate-900">{multi ? t('catalog.variants') : t('catalog.price')}</h2>
            <ul className="divide-y divide-slate-100 text-sm">
              {p.variants.map((v) => (
                <li key={v.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <div className="min-w-0">
                    {multi && <div className="font-medium text-slate-900">{v.name}{!v.isActive && <span className="ml-2 text-xs text-amber-700">{t('catalog.inactive')}</span>}</div>}
                    <div className="font-mono text-xs text-slate-500">{v.sku}{v.barcode && ` · ${v.barcode}`}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-medium text-slate-900">{money(v.price, cur)}</div>
                    {p.canSeeCost && v.costPrice != null && <div className="text-xs text-slate-500">{t('catalog.cost')}: {money(v.costPrice, cur)}</div>}
                    {canStock && <div className={v.low ? 'text-xs font-medium text-amber-700' : 'text-xs text-slate-500'}>{t('catalog.stock')}: {qty(v.onHand, p.unit?.code)}{v.reserved > 0 && ` · ${t('catalog.reserved')}: ${qty(v.reserved)}`}</div>}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <div className="space-y-6 lg:col-span-3">
          {canStock && <StockCard product={p} />}
          {canStock && <MovementsCard product={p} />}
        </div>
      </div>
      {editing && <ProductDialog item={p} onClose={() => setEditing(false)} />}
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={t('catalog.deleteConfirm', { name: p.name })} confirmLabel={t('common.delete')}
        loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} onConfirm={() => remove.mutate()} />
    </>
  );
}

function StockCard({ product: p }: { product: Product }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const qty = useQty();
  const warehouses = useWarehouses();
  const stock = useQuery({ queryKey: ['products', 'stock', p.id], queryFn: () => api.get<ProductStock>(`/products/${p.id}/stock`) });
  const whName = (id: string) => warehouses.data?.find((w) => w.id === id)?.name ?? '—';
  const vName = (id: string) => { const v = p.variants.find((x) => x.id === id); return p.variants.length > 1 ? `${v?.name ?? ''} · ` : ''; };
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const today = new Date().toISOString().slice(0, 10);
  const canMin = can('inventory.warehouse.manage');
  if (stock.isPending) return <Card className="p-5"><Spinner /></Card>;
  if (stock.isError) return <Alert tone="error">{errorMessage(t, stock.error)}</Alert>;
  const s = stock.data;
  return (
    <Card className="p-5">
      <h2 className="mb-3 font-semibold text-slate-900">{t('inventory.byWarehouse')}</h2>
      {!s.levels.length ? <p className="text-sm text-slate-500">{t('inventory.noMovements')}</p> : (
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-slate-500">
            <tr><th className="py-1.5 font-medium">{t('inventory.warehouse')}</th><th className="py-1.5 text-right font-medium">{t('catalog.stock')}</th>
              <th className="py-1.5 text-right font-medium" title={t('inventory.minQtyHint')}>{t('inventory.minQty')}</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {s.levels.map((l) => (
              <tr key={`${l.warehouseId}:${l.variantId}`}>
                <td className="py-2 text-slate-800">{vName(l.variantId)}{whName(l.warehouseId)}</td>
                <td className={l.low ? 'py-2 text-right font-medium text-amber-700' : 'py-2 text-right text-slate-900'}>{qty(l.onHand, p.unit?.code)}</td>
                <td className="py-2 text-right">{canMin ? <MinQty warehouseId={l.warehouseId} variantId={l.variantId} value={l.minQty} /> : l.minQty === null ? '—' : qty(l.minQty)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {p.tracking === 'lot' && s.lots.length > 0 && (
        <>
          <h3 className="mb-2 mt-5 text-sm font-semibold text-slate-900">{t('inventory.lotsTitle')}</h3>
          <ul className="divide-y divide-slate-100 text-sm">
            {s.lots.map((l) => {
              const expired = !!l.expiresOn && l.expiresOn < today;
              return (
                <li key={`${l.id}:${l.warehouseId}`} className="flex flex-wrap justify-between gap-2 py-1.5">
                  <span className="text-slate-800">{vName(l.variantId)}<span className="font-mono">{l.lotNumber}</span> · {whName(l.warehouseId)}</span>
                  <span className="text-slate-600">
                    {l.expiresOn && <span className={expired ? 'mr-3 font-medium text-red-600' : 'mr-3'}>{t('inventory.expires')}: {date.format(new Date(`${l.expiresOn}T00:00`))}{expired && ` (${t('inventory.expired')})`}</span>}
                    <span className="font-medium text-slate-900">{qty(l.onHand, p.unit?.code)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {p.tracking === 'serial' && s.serials.length > 0 && (
        <>
          <h3 className="mb-2 mt-5 text-sm font-semibold text-slate-900">{t('inventory.serialsTitle')} ({s.serials.length})</h3>
          <ul className="flex flex-wrap gap-1.5 text-xs">
            {s.serials.map((x) => <li key={x.id} className="rounded bg-slate-100 px-2 py-1 font-mono text-slate-700" title={`${vName(x.variantId)}${whName(x.warehouseId)}`}>{x.serial}</li>)}
          </ul>
        </>
      )}
    </Card>
  );
}

function MinQty({ warehouseId, variantId, value }: { warehouseId: string; variantId: string; value: number | null }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState(value === null ? '' : String(value));
  const save = useMutation({
    mutationFn: () => api.patch(`/stock-levels/${warehouseId}/${variantId}`, { minQty: v.trim() === '' ? null : v.trim().replace(',', '.') }),
    onSuccess: async () => { toast(t('common.saved')); await qc.invalidateQueries({ queryKey: ['products'] }); },
    onError: (e) => toast(errorMessage(t, e)),
  });
  const changed = v.trim() !== (value === null ? '' : String(value));
  return (
    <Input className="ml-auto h-8 w-24 text-right" inputMode="decimal" value={v} placeholder="—" aria-label={t('inventory.minQty')} title={t('inventory.minQtyHint')}
      onChange={(e) => setV(e.target.value)} onBlur={() => changed && save.mutate()} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
  );
}

const LIMIT = 20;
function MovementsCard({ product: p }: { product: Product }) {
  const { t, i18n } = useTranslation();
  const qty = useQty();
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ['products', 'movements', p.id, page],
    queryFn: () => api.get<Page<Movement>>(`/stock-movements?productId=${p.id}&page=${page}&limit=${LIMIT}`),
    placeholderData: keepPreviousData,
  });
  const dt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <Card>
      <h2 className="px-5 pt-5 font-semibold text-slate-900">{t('inventory.movements')}</h2>
      {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert> : !list.data.items.length ? <EmptyState>{t('inventory.noMovements')}</EmptyState> : (
        <>
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {list.data.items.map((m) => (
              <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-2">
                <div className="min-w-0">
                  <div className="text-slate-800">
                    {m.document ? <Link to="/inventory/documents/$id" params={{ id: m.document.id }} className="text-brand-600 hover:underline">{t('inventory.docTitle', { kind: t(`inventory.kind_${m.document.kind}`), n: m.document.number })}</Link> : t(`inventory.reason_${m.reason}`)}
                    {m.document && m.reason === 'cancel' && <span className="ml-1 text-slate-500">({t('inventory.reason_cancel')})</span>}
                  </div>
                  <div className="text-xs text-slate-500">
                    {dt.format(new Date(m.at))} · {m.warehouseName}{p.variants.length > 1 && m.variantName && ` · ${m.variantName}`}
                    {m.lotNumber && ` · ${t('inventory.lot')} ${m.lotNumber}`}{m.serial && ` · ${m.serial}`}{m.by && ` · ${m.by}`}
                  </div>
                </div>
                <span className={m.qty > 0 ? 'font-medium text-emerald-700' : 'font-medium text-red-700'}>{m.qty > 0 ? '+' : ''}{qty(m.qty)}</span>
              </li>
            ))}
          </ul>
          <Pager page={page} total={list.data.total} limit={LIMIT} onPage={setPage} />
        </>
      )}
    </Card>
  );
}
