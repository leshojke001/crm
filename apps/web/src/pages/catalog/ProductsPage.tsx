import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, Search, Settings2, Tags } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Page, ProductRow } from '@/lib/types';
import { useMoney } from '@/pages/deals/common';
import { categoryTree, Pager, ProductDialog, useCategories, useQty, useWarehouses } from './common';

interface Search { q?: string; categoryId?: string; kind?: string; stock?: string; warehouseId?: string; active?: string; sort?: string; page?: number }
const LIMIT = 25;

export function ProductsPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const s = useSearch({ strict: false }) as Search;
  const page = Math.max(1, Number(s.page) || 1);
  const categories = useCategories();
  const warehouses = useWarehouses();
  const money = useMoney();
  const qty = useQty();
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState(s.q ?? '');
  const canStock = can('inventory.stock.read');

  const go = (patch: Partial<Search>) => void navigate({ to: '/products', search: { ...s, page: undefined, ...patch }, replace: true });
  useEffect(() => {
    if ((s.q ?? '') === q) return;
    const h = setTimeout(() => go({ q: q || undefined }), 300);
    return () => clearTimeout(h);
  }, [q, s.q]); // eslint-disable-line react-hooks/exhaustive-deps

  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT), sort: s.sort ?? 'name', active: s.active ?? 'true' });
  for (const k of ['q', 'categoryId', 'kind', 'stock', 'warehouseId'] as const) if (s[k]) params.set(k, s[k]);
  const list = useQuery({ queryKey: ['products', params.toString()], queryFn: () => api.get<Page<ProductRow>>(`/products?${params}`), placeholderData: keepPreviousData });
  const filtered = !!(s.q || s.categoryId || s.kind || s.stock || s.active === 'false');

  let body;
  if (list.isPending) body = <Spinner />;
  else if (list.isError) body = <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert>;
  else if (!list.data.items.length) body = <EmptyState>{filtered ? t('clients.nothingFound') : t('catalog.empty')}</EmptyState>;
  else body = (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-4 py-2.5 font-medium">{t('catalog.name')}</th>
            <th className="hidden px-4 py-2.5 font-medium md:table-cell">{t('catalog.sku')}</th>
            <th className="hidden px-4 py-2.5 font-medium lg:table-cell">{t('catalog.category')}</th>
            <th className="px-4 py-2.5 text-right font-medium">{t('catalog.price')}</th>
            {canStock && <th className="px-4 py-2.5 text-right font-medium">{t('catalog.stock')}</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {list.data.items.map((p) => {
            const prices = p.variants.map((v) => v.price);
            const min = Math.min(...prices), max = Math.max(...prices);
            const cur = p.variants[0]?.currency ?? 'UAH';
            return (
              <tr key={p.id} className="hover:bg-slate-50">
                <td className="px-4 py-3">
                  <Link to="/products/$id" params={{ id: p.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{p.name}</Link>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {p.kind === 'service' && <Badge tone="brand">{t('catalog.service')}</Badge>}
                    {p.variants.length > 1 && <Badge>{t('catalog.variants')}: {p.variants.length}</Badge>}
                    {p.tracking !== 'none' && <Badge>{t(`catalog.tracking_${p.tracking}`)}</Badge>}
                    {!p.isActive && <Badge tone="amber">{t('catalog.inactive')}</Badge>}
                    {p.brand && <span className="text-xs text-slate-500">{p.brand}</span>}
                  </div>
                </td>
                <td className="hidden px-4 py-3 font-mono text-xs text-slate-600 md:table-cell">{p.variants.length === 1 ? p.variants[0]!.sku : `${p.variants[0]!.sku}…`}</td>
                <td className="hidden px-4 py-3 text-slate-600 lg:table-cell">{p.category?.name ?? <span className="text-slate-400">{t('common.none')}</span>}</td>
                <td className="whitespace-nowrap px-4 py-3 text-right text-slate-900">{money(min, cur)}{max !== min && <> – {money(max, cur)}</>}</td>
                {canStock && (
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    {p.kind === 'service' ? <span className="text-slate-400">—</span> : (
                      <span className={p.low ? 'font-medium text-amber-700' : (p.onHand ?? 0) <= 0 ? 'text-slate-400' : 'text-slate-900'} title={p.low ? t('catalog.low') : undefined}>
                        {qty(p.onHand ?? 0, p.unit?.code)}
                      </span>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <Pager page={page} total={list.data.total} limit={LIMIT} onPage={(n) => void navigate({ to: '/products', search: { ...s, page: n }, replace: true })} />
    </div>
  );

  return (
    <>
      <PageHeader title={t('catalog.title')} subtitle={t('catalog.subtitle')} actions={<>
        <Button variant="ghost" onClick={() => void navigate({ to: '/products/price-lists' })}><Tags className="h-4 w-4" />{t('pricing.manage')}</Button>
        {can('catalog.product.manage') && <Button variant="ghost" onClick={() => void navigate({ to: '/products/settings' })}><Settings2 className="h-4 w-4" />{t('catalog.settings')}</Button>}
        {can('catalog.product.manage') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" />{t('catalog.add')}</Button>}
      </>} />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('catalog.searchPlaceholder')} aria-label={t('common.search')} />
        </div>
        {!!categories.data?.length && (
          <Select className="w-auto" value={s.categoryId ?? ''} onChange={(e) => go({ categoryId: e.target.value || undefined })} aria-label={t('catalog.category')}>
            <option value="">{t('catalog.allCategories')}</option>
            {categoryTree(categories.data).map(({ c, depth }) => <option key={c.id} value={c.id}>{'  '.repeat(depth)}{c.name}</option>)}
          </Select>
        )}
        <Select className="w-auto" value={s.kind ?? ''} onChange={(e) => go({ kind: e.target.value || undefined })} aria-label={t('catalog.kind')}>
          <option value="">{t('catalog.allKinds')}</option><option value="goods">{t('catalog.kind_goods')}</option><option value="service">{t('catalog.kind_service')}</option>
        </Select>
        {canStock && (
          <Select className="w-auto" value={s.stock ?? ''} onChange={(e) => go({ stock: e.target.value || undefined })} aria-label={t('catalog.stock')}>
            <option value="">{t('catalog.allStock')}</option><option value="in">{t('catalog.inStock')}</option><option value="out">{t('catalog.outOfStock')}</option><option value="low">{t('catalog.lowStock')}</option>
          </Select>
        )}
        {canStock && (warehouses.data?.length ?? 0) > 1 && (
          <Select className="w-auto" value={s.warehouseId ?? ''} onChange={(e) => go({ warehouseId: e.target.value || undefined })} aria-label={t('inventory.warehouse')}>
            <option value="">{t('inventory.allWarehouses')}</option>{warehouses.data!.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        )}
        <Select className="w-auto" value={s.active ?? 'true'} onChange={(e) => go({ active: e.target.value === 'true' ? undefined : e.target.value })} aria-label={t('catalog.active')}>
          <option value="true">{t('catalog.active')}</option><option value="false">{t('catalog.showArchived')}</option><option value="all">{t('catalog.allStatuses')}</option>
        </Select>
      </div>
      <Card>{body}</Card>
      {creating && <ProductDialog item={null} onClose={() => setCreating(false)} />}
    </>
  );
}
