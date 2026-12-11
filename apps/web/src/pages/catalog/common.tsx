import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, X } from 'lucide-react';
import { createProductSchema, SUPPORTED_CURRENCIES, TRACKING, VAT_RATES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Category, Product, Tracking, Unit, Warehouse } from '@/lib/types';
import { useForm } from '@/lib/use-form';

export const useUnits = () => useQuery({ queryKey: ['units'], queryFn: () => api.get<Unit[]>('/units') });
export const useCategories = () => useQuery({ queryKey: ['product-categories'], queryFn: () => api.get<Category[]>('/product-categories') });
export function useWarehouses() {
  const { can } = useSession();
  return useQuery({ queryKey: ['warehouses'], queryFn: () => api.get<Warehouse[]>('/warehouses'), enabled: can('inventory.stock.read') });
}

/** Categories in tree order with their depth, for indented selects and lists. */
export function categoryTree(list: Category[]): { c: Category; depth: number }[] {
  const out: { c: Category; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const c of list.filter((x) => x.parentId === parent)) { out.push({ c, depth }); walk(c.id, depth + 1); }
  };
  walk(null, 0);
  return out;
}

export function useQty() {
  const { i18n } = useTranslation();
  return (n: number, unit?: string | null) => `${new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 4 }).format(n)}${unit ? ` ${unit}` : ''}`;
}

interface VariantDraft { key: string; id?: string; name: string; sku: string; barcode: string; price: string; costPrice: string; isActive: boolean }
let seq = 0;
const nn = (v: string) => (v.trim() === '' ? null : v.trim());

export function ProductDialog({ item, onClose }: { item: Product | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { me } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const units = useUnits();
  const categories = useCategories();
  const canCost = item ? item.canSeeCost : !!me?.current?.permissions.includes('catalog.cost.read');
  const [v, setV] = useState({
    kind: item?.kind ?? 'goods', name: item?.name ?? '', categoryId: item?.category?.id ?? '', unitId: item?.unit?.id ?? '', brand: item?.brand ?? '',
    vatRate: item ? (item.vatRate === null ? '' : String(item.vatRate)) : '', uktzed: item?.uktzed ?? '', currency: item?.currency ?? me?.current?.organization.baseCurrency ?? 'UAH',
    tracking: (item?.tracking ?? 'none') as Tracking, shelfLifeDays: item?.shelfLifeDays ? String(item.shelfLifeDays) : '', description: item?.description ?? '', isActive: item?.isActive ?? true,
  });
  const [variants, setVariants] = useState<VariantDraft[]>(() => (item?.variants.length ? item.variants : [null]).map((x) => ({
    key: x?.id ?? `n${++seq}`, id: x?.id, name: x?.name ?? '', sku: x?.sku ?? '', barcode: x?.barcode ?? '', price: x ? String(x.price) : '',
    costPrice: x?.costPrice != null ? String(x.costPrice) : '', isActive: x?.isActive ?? true,
  })));
  const multi = variants.length > 1;
  const unitId = v.unitId || (v.kind === 'service' ? units.data?.find((u) => u.code === 'посл' || u.code === 'svc') : units.data?.[0])?.id || '';
  const form = useForm(createProductSchema, async (d) => {
    const { kind, ...rest } = d;
    const res = item ? await api.patch<Product>(`/products/${item.id}`, rest) : await api.post<Product>('/products', { kind, ...rest });
    await qc.invalidateQueries({ queryKey: ['products'] });
    toast(t('common.saved'));
    onClose();
    if (!item) void navigate({ to: '/products/$id', params: { id: res.id } });
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const patch = (i: number, p: Partial<VariantDraft>) => setVariants(variants.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const submit = (e: React.FormEvent) => void form.handle({
    kind: v.kind, name: v.name, categoryId: v.categoryId || null, ...(unitId && { unitId }), brand: nn(v.brand), currency: v.currency,
    vatRate: v.vatRate === '' ? null : Number(v.vatRate), uktzed: nn(v.uktzed), tracking: v.kind === 'service' ? 'none' : v.tracking,
    shelfLifeDays: v.tracking === 'lot' && v.shelfLifeDays ? Number(v.shelfLifeDays) : null, description: nn(v.description), isActive: v.isActive,
    variants: variants.map((x) => ({
      ...(x.id && { id: x.id }), name: nn(x.name), sku: x.sku.trim() || undefined, barcode: nn(x.barcode), price: x.price.trim() || 0,
      ...(canCost && { costPrice: x.costPrice.trim() === '' ? null : x.costPrice }), isActive: x.isActive,
    })),
  }, e);
  const f = form.fields;
  const vErr = (i: number, k: string) => f[`variants.${i}.${k}`];
  const locked = !!item?.hasMovements;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={item ? t('catalog.edit') : t('catalog.add')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="product-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="product-form" noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        {!item && (
          <fieldset className="flex gap-4 sm:col-span-2">
            <legend className="sr-only">{t('catalog.kind')}</legend>
            {(['goods', 'service'] as const).map((k) => (
              <label key={k} className="flex items-center gap-2 text-sm text-slate-700">
                <input type="radio" name="kind" checked={v.kind === k} onChange={() => setV({ ...v, kind: k, tracking: 'none' })} className="h-4 w-4 text-brand-600" />{t(`catalog.kind_${k}`)}
              </label>
            ))}
          </fieldset>
        )}
        <div className="sm:col-span-2"><Field label={t('catalog.name')} error={f.name}>{(p) => <Input {...p} value={v.name} onChange={set('name')} autoFocus />}</Field></div>
        <Field label={t('catalog.category')} error={f.categoryId}>{(p) => <Select {...p} value={v.categoryId} onChange={set('categoryId')}>
          <option value="">{t('catalog.noCategory')}</option>
          {categoryTree(categories.data ?? []).map(({ c, depth }) => <option key={c.id} value={c.id}>{'  '.repeat(depth)}{c.name}</option>)}</Select>}</Field>
        <Field label={t('catalog.unit')} error={f.unitId}>{(p) => <Select {...p} value={unitId} onChange={set('unitId')}>
          {(units.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.code} · {u.name}</option>)}</Select>}</Field>
        <Field label={t('catalog.vat')}>{(p) => <Select {...p} value={v.vatRate} onChange={set('vatRate')}>
          <option value="">{t('catalog.noVat')}</option>{VAT_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}</Select>}</Field>
        <Field label={t(v.kind === 'service' ? 'catalog.dkpp' : 'catalog.uktzed')} hint={t('catalog.uktzedHint')} error={f.uktzed} optional={t('common.optional')}>{(p) => <Input {...p} value={v.uktzed} onChange={set('uktzed')} className="font-mono" />}</Field>
        <Field label={t('catalog.currency')}>{(p) => <Select {...p} value={v.currency} onChange={set('currency')}>{SUPPORTED_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select>}</Field>
        <Field label={t('catalog.brand')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.brand} onChange={set('brand')} />}</Field>
        {v.kind === 'goods' && (
          <Field label={t('catalog.tracking')} error={f.tracking} hint={locked ? t('errors.tracking_locked') : undefined}>{(p) => <Select {...p} value={v.tracking} disabled={locked} onChange={set('tracking')}>
            {TRACKING.map((x) => <option key={x} value={x}>{t(`catalog.tracking_${x}`)}</option>)}</Select>}</Field>
        )}
        {v.kind === 'goods' && v.tracking === 'lot' && (
          <Field label={t('catalog.shelfLife')} hint={t('catalog.shelfLifeHint')} error={f.shelfLifeDays} optional={t('common.optional')}>{(p) => <Input {...p} type="number" min={1} value={v.shelfLifeDays} onChange={set('shelfLifeDays')} />}</Field>
        )}

        <div className="space-y-2 sm:col-span-2">
          <div className="text-sm font-medium text-slate-700">{multi ? t('catalog.variants') : t('catalog.price')}</div>
          {multi && <p className="text-xs text-slate-500">{t('catalog.variantsHint')}</p>}
          {f.variants && <p className="text-sm text-red-600">{f.variants}</p>}
          {variants.map((x, i) => (
            <div key={x.key} className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-6">
              {multi && <div className="sm:col-span-2"><Field label={t('catalog.variantName')} error={vErr(i, 'name')}>{(p) => <Input {...p} value={x.name} onChange={(e) => patch(i, { name: e.target.value })} />}</Field></div>}
              <div className={multi ? 'sm:col-span-2' : 'sm:col-span-2'}><Field label={t('catalog.sku')} error={vErr(i, 'sku')}>{(p) => <Input {...p} value={x.sku} placeholder={t('catalog.skuAuto')} onChange={(e) => patch(i, { sku: e.target.value })} />}</Field></div>
              <div className="sm:col-span-2"><Field label={t('catalog.barcode')} error={vErr(i, 'barcode')} optional={multi ? undefined : t('common.optional')}>{(p) => <Input {...p} value={x.barcode} inputMode="numeric" onChange={(e) => patch(i, { barcode: e.target.value })} />}</Field></div>
              <div className="sm:col-span-2"><Field label={`${t('catalog.price')}, ${v.currency}`} error={vErr(i, 'price')}>{(p) => <Input {...p} value={x.price} inputMode="decimal" placeholder="0" onChange={(e) => patch(i, { price: e.target.value })} />}</Field></div>
              {canCost && <div className="sm:col-span-2"><Field label={`${t('catalog.cost')}, ${v.currency}`} error={vErr(i, 'costPrice')} optional={t('common.optional')}>{(p) => <Input {...p} value={x.costPrice} inputMode="decimal" onChange={(e) => patch(i, { costPrice: e.target.value })} />}</Field></div>}
              {multi && (
                <div className="flex items-end justify-between gap-2 sm:col-span-2">
                  <Checkbox label={t('catalog.active')} checked={x.isActive} onChange={(e) => patch(i, { isActive: e.target.checked })} />
                  <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setVariants(variants.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
                </div>
              )}
            </div>
          ))}
          {v.kind === 'goods' && (
            <Button variant="ghost" size="sm" disabled={variants.length >= 100} onClick={() => setVariants([...variants, { key: `n${++seq}`, name: '', sku: '', barcode: '', price: variants[variants.length - 1]?.price ?? '', costPrice: '', isActive: true }])}>
              <Plus className="h-4 w-4" />{t('catalog.addVariant')}
            </Button>
          )}
        </div>
        <div className="sm:col-span-2"><Field label={t('catalog.description')} optional={t('common.optional')}>{(p) => <Textarea {...p} value={v.description} onChange={set('description')} />}</Field></div>
        {item && <Checkbox label={t('catalog.active')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />}
      </form>
    </Dialog>
  );
}

export function Pager({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (n: number) => void }) {
  const { t } = useTranslation();
  const pages = Math.max(1, Math.ceil(total / limit));
  if (!total) return null;
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
      <span>{t('clients.shown', { from: (page - 1) * limit + 1, to: Math.min(page * limit, total), total })}</span>
      {pages > 1 && (
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>{t('clients.prev')}</Button>
          <Button variant="ghost" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>{t('clients.next')}</Button>
        </div>
      )}
    </div>
  );
}
