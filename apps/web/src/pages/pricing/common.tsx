import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Download, Pencil } from 'lucide-react';
import { companyTermsSchema, createDiscountRuleSchema, createPriceListSchema, SUPPORTED_CURRENCIES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import { download, toCsv } from '@/lib/spreadsheet';
import type { CompanyTerms, DiscountRule, Page, PriceList, PriceListRow, PriceSheet, ProductRow } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { categoryTree, useCategories } from '../catalog/common';
import { InfoRow } from '../clients/common';
import { searchCompanies, useMoney } from '../deals/common';

export const usePriceLists = (enabled = true) => useQuery({ queryKey: ['price-lists'], queryFn: () => api.get<PriceListRow[]>('/price-lists'), enabled });
const nn = (v: string) => (v.trim() === '' ? null : v.trim());
const pctText = (n: number) => `${n > 0 ? '+' : ''}${n}%`;

export const searchProducts = async (q: string): Promise<PickerItem[]> =>
  (await api.get<Page<ProductRow>>(`/products?limit=10&sort=name${q ? `&q=${encodeURIComponent(q)}` : ''}`)).items.map((p) => ({ id: p.id, label: p.name, hint: p.variants[0]?.sku }));

/** "Other goods: retail price −10 %" — how a list prices goods that it does not name. */
export function useRuleText() {
  const { t } = useTranslation();
  return (l: Pick<PriceList, 'baseKind' | 'adjustPct'>) => (l.adjustPct === 0 && l.baseKind === 'price'
    ? t('pricing.ruleRetail')
    : t('pricing.ruleText', { base: t(`pricing.base_${l.baseKind}`), pct: pctText(l.adjustPct) }));
}

/** Create or edit a price list. */
export function PriceListDialog({ item, onClose, onSaved }: { item: PriceList | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const { t } = useTranslation();
  const { me } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({
    name: item?.name ?? '', currency: item?.currency ?? me?.current?.organization.baseCurrency ?? 'UAH', baseKind: item?.baseKind ?? 'price',
    adjustPct: item ? String(item.adjustPct) : '0', isActive: item?.isActive ?? true, comment: item?.comment ?? '',
  });
  const form = useForm(createPriceListSchema, async (d) => {
    const saved = item ? await api.patch<PriceList>(`/price-lists/${item.id}`, d) : await api.post<PriceList>('/price-lists', d);
    await qc.invalidateQueries({ queryKey: ['price-lists'] });
    toast(t('common.saved'));
    onClose();
    onSaved?.(saved.id);
  });
  const f = form.fields;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('pricing.editList') : t('pricing.addList')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="price-list-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="price-list-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({ ...v, comment: nn(v.comment) }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('pricing.listName')} hint={t('pricing.listNameHint')} error={f.name}>{(p) => <Input {...p} value={v.name} maxLength={80} onChange={(e) => setV({ ...v, name: e.target.value })} autoFocus />}</Field>
        <Field label={t('pricing.currency')} hint={t('pricing.currencyHint')} error={f.currency}>{(p) => (
          <Select {...p} value={v.currency} onChange={(e) => setV({ ...v, currency: e.target.value })}>{SUPPORTED_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select>
        )}</Field>
        <fieldset className="rounded-lg border border-slate-200 p-4">
          <legend className="px-1 text-sm font-medium text-slate-700">{t('pricing.unlisted')}</legend>
          <p className="mb-3 text-xs text-slate-500">{t('pricing.unlistedHint')}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('pricing.baseKind')} error={f.baseKind}>{(p) => (
              <Select {...p} value={v.baseKind} onChange={(e) => setV({ ...v, baseKind: e.target.value as 'price' | 'cost' })}>
                <option value="price">{t('pricing.base_price')}</option><option value="cost">{t('pricing.base_cost')}</option>
              </Select>
            )}</Field>
            <Field label={t('pricing.adjustPct')} hint={t('pricing.adjustHint')} error={f.adjustPct}>{(p) => <Input {...p} inputMode="decimal" value={v.adjustPct} onChange={(e) => setV({ ...v, adjustPct: e.target.value })} />}</Field>
          </div>
        </fieldset>
        <Field label={t('pricing.comment')} optional={t('common.optional')} error={f.comment}>{(p) => <Textarea {...p} rows={2} value={v.comment} onChange={(e) => setV({ ...v, comment: e.target.value })} />}</Field>
        <Checkbox label={t('pricing.active')} description={t('pricing.activeHint')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
      </form>
    </Dialog>
  );
}

/** Create or edit a discount rule; `companyId` fixes the customer (from a company card). */
export function DiscountRuleDialog({ item, company, onClose }: { item: DiscountRule | null; company?: PickerItem; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const categories = useCategories();
  const [who, setWho] = useState<PickerItem | null>(item?.company ? { id: item.company.id, label: item.company.name ?? '—' } : company ?? null);
  const [target, setTarget] = useState<'all' | 'category' | 'product'>(item?.product ? 'product' : item?.category ? 'category' : 'all');
  const [product, setProduct] = useState<PickerItem | null>(item?.product ? { id: item.product.id, label: item.product.name ?? '—' } : null);
  const [v, setV] = useState({
    name: item?.name ?? '', categoryId: item?.category?.id ?? '', discountPct: item ? String(item.discountPct) : '', minQty: item?.minQty ? String(item.minQty) : '',
    validFrom: item?.validFrom ?? '', validTo: item?.validTo ?? '', isActive: item?.isActive ?? true,
  });
  const form = useForm(createDiscountRuleSchema, async (d) => {
    if (item) await api.patch(`/discount-rules/${item.id}`, d); else await api.post('/discount-rules', d);
    await Promise.all(['discount-rules', 'company-terms'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    toast(t('common.saved'));
    onClose();
  });
  const f = form.fields;
  const submit = (e: React.FormEvent) => void form.handle({
    name: v.name, companyId: who?.id ?? null, categoryId: target === 'category' ? v.categoryId || null : null, productId: target === 'product' ? product?.id ?? null : null,
    discountPct: v.discountPct, minQty: v.minQty.trim() || null, validFrom: v.validFrom || null, validTo: v.validTo || null, isActive: v.isActive,
  }, e);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('pricing.editRule') : t('pricing.addRule')} wide
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="rule-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="rule-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={submit}>
        {form.error && <div className="sm:col-span-2"><Alert tone="error">{form.error}</Alert></div>}
        <div className="sm:col-span-2"><Field label={t('pricing.ruleName')} hint={t('pricing.ruleNameHint')} error={f.name}>{(p) => <Input {...p} value={v.name} maxLength={120} onChange={(e) => setV({ ...v, name: e.target.value })} autoFocus />}</Field></div>
        <Field label={t('pricing.forWhom')} hint={t('pricing.forWhomHint')} error={f.companyId}>{(p) => (
          company ? <Input {...p} value={company.label} disabled /> : <RecordPicker id={p.id} queryKey="companies" value={who} onChange={setWho} search={searchCompanies} placeholder={t('pricing.everybody')} />
        )}</Field>
        <Field label={t('pricing.discountPct')} error={f.discountPct}>{(p) => <Input {...p} inputMode="decimal" value={v.discountPct} onChange={(e) => setV({ ...v, discountPct: e.target.value })} />}</Field>
        <Field label={t('pricing.onWhat')} error={f.categoryId ?? f.productId}>{(p) => (
          <Select {...p} value={target} onChange={(e) => setTarget(e.target.value as typeof target)}>
            <option value="all">{t('pricing.target_all')}</option><option value="category">{t('pricing.target_category')}</option><option value="product">{t('pricing.target_product')}</option>
          </Select>
        )}</Field>
        {target === 'category' && <Field label={t('pricing.category')} hint={t('pricing.categoryHint')} error={f.categoryId}>{(p) => (
          <Select {...p} value={v.categoryId} onChange={(e) => setV({ ...v, categoryId: e.target.value })}>
            <option value="">{t('pricing.chooseCategory')}</option>
            {categoryTree(categories.data ?? []).map(({ c, depth }) => <option key={c.id} value={c.id}>{'  '.repeat(depth)}{c.name}</option>)}
          </Select>
        )}</Field>}
        {target === 'product' && <Field label={t('pricing.product')} error={f.productId}>{(p) => <RecordPicker id={p.id} queryKey="rule-products" value={product} onChange={setProduct} search={searchProducts} />}</Field>}
        {target === 'all' && <div className="hidden sm:block" />}
        <Field label={t('pricing.minQty')} hint={t('pricing.minQtyHint')} optional={t('common.optional')} error={f.minQty}>{(p) => <Input {...p} inputMode="decimal" value={v.minQty} onChange={(e) => setV({ ...v, minQty: e.target.value })} />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('pricing.validFrom')} optional={t('common.optional')} error={f.validFrom}>{(p) => <Input {...p} type="date" value={v.validFrom} onChange={(e) => setV({ ...v, validFrom: e.target.value })} />}</Field>
          <Field label={t('pricing.validTo')} optional={t('common.optional')} error={f.validTo}>{(p) => <Input {...p} type="date" value={v.validTo} onChange={(e) => setV({ ...v, validTo: e.target.value })} />}</Field>
        </div>
        <div className="sm:col-span-2"><Checkbox label={t('pricing.ruleActive')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} /></div>
        <p className="text-xs text-slate-500 sm:col-span-2">{t('pricing.bestDiscountHint')}</p>
      </form>
    </Dialog>
  );
}

/** Who the rule is for and what it covers, as one line. */
export function useRuleScope() {
  const { t } = useTranslation();
  return (r: DiscountRule) => [
    r.company ? r.company.name ?? '—' : t('pricing.everybody'),
    r.product ? r.product.name ?? '—' : r.category ? t('pricing.inCategory', { name: r.category.name ?? '—' }) : t('pricing.target_all'),
  ].join(' · ');
}

/** Downloads a price sheet (CSV that Excel opens) for a customer or a price list. */
export async function downloadSheet(t: (k: string, o?: Record<string, unknown>) => string, params: { companyId?: string; priceListId?: string }, fileName: string) {
  const qs = new URLSearchParams(params as Record<string, string>);
  const s = await api.get<PriceSheet>(`/pricing/sheet?${qs}`);
  const num = (n: number | null) => (n === null ? '' : String(n).replace('.', ','));
  const rows = [[t('pricing.colSku'), t('pricing.colName'), t('pricing.colUnit'), t('pricing.colPrice', { c: s.currency }), t('pricing.colDiscount'), t('pricing.colFinal', { c: s.currency }), t('pricing.colTiers')]];
  for (const r of s.rows) {
    rows.push([r.sku, r.name, r.unit, num(r.price), r.discountPct ? num(r.discountPct) : '', num(r.finalPrice), r.tiers.map((x) => t('pricing.tierShort', { qty: num(x.minQty), price: num(x.price) })).join('; ')]);
  }
  download(`${fileName}.csv`, toCsv(rows));
  return s.rows.length;
}

/** Commercial terms block of a company card: price list, personal discount, special discount rules. */
export function TermsCard({ companyId, companyName, paymentTermsDays }: { companyId: string; companyName: string; paymentTermsDays: number }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const toast = useToast();
  const money = useMoney();
  const ruleText = useRuleText();
  const terms = useQuery({ queryKey: ['company-terms', companyId], queryFn: () => api.get<CompanyTerms>(`/companies/${companyId}/terms`), enabled: can('catalog.product.read') });
  const [editing, setEditing] = useState(false);
  const [rule, setRule] = useState<DiscountRule | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  if (!can('catalog.product.read')) return null;
  const manage = can('sales.pricing.manage');
  const exportSheet = async () => {
    setBusy(true);
    try { const n = await downloadSheet(t, { companyId }, t('pricing.sheetFile', { name: companyName })); toast(t('pricing.exported', { n })); }
    catch (e) { toast(errorMessage(t, e)); }
    finally { setBusy(false); }
  };
  void money;
  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t('pricing.terms')}</h2>
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" loading={busy} onClick={() => void exportSheet()} title={t('pricing.sheetHint')}><Download className="h-4 w-4" />{t('pricing.sheet')}</Button>
          {manage && <Button variant="ghost" size="sm" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>}
        </div>
      </div>
      {terms.isPending ? <Spinner /> : terms.isError ? <Alert tone="error">{errorMessage(t, terms.error)}</Alert> : (
        <>
          <dl className="divide-y divide-slate-50">
            <InfoRow label={t('pricing.priceList')}>
              {terms.data.priceList ? <>
                <Link to="/price-lists/$id" params={{ id: terms.data.priceList.id }} className="text-brand-600 hover:underline">{terms.data.priceList.name}</Link>
                <span className="text-slate-500"> · {terms.data.priceList.currency}</span>
                {!terms.data.priceList.isActive && <Badge tone="amber" className="ml-2">{t('pricing.inactive')}</Badge>}
                <div className="text-xs text-slate-500">{ruleText(terms.data.priceList)}</div>
              </> : <span className="text-slate-500">{t('pricing.retail')}</span>}
            </InfoRow>
            <InfoRow label={t('pricing.personalDiscount')}>{terms.data.discountPct ? `${terms.data.discountPct}%` : <span className="text-slate-500">{t('pricing.noDiscount')}</span>}</InfoRow>
            <InfoRow label={t('clients.paymentTermsDays')}>{paymentTermsDays ? t('pricing.days', { n: paymentTermsDays }) : <span className="text-slate-500">{t('pricing.prepay')}</span>}</InfoRow>
          </dl>
          <div className="mt-3 border-t border-slate-100 pt-3">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-sm font-medium text-slate-700">{t('pricing.specialRules')}</h3>
              {manage && <Button variant="ghost" size="sm" onClick={() => setRule('new')}>{t('pricing.addRuleShort')}</Button>}
            </div>
            {!terms.data.rules.length ? <p className="text-sm text-slate-400">{t('pricing.noSpecialRules')}</p> : (
              <ul className="space-y-1">
                {terms.data.rules.map((r) => (
                  <li key={r.id} className="flex items-start justify-between gap-2 text-sm">
                    <span className={r.inEffect ? 'text-slate-800' : 'text-slate-400 line-through'}>
                      <span className="font-medium">−{r.discountPct}%</span> {r.product ? r.product.name : r.category ? t('pricing.inCategory', { name: r.category.name }) : t('pricing.target_all')}
                      {r.minQty ? ` · ${t('pricing.fromQty', { n: r.minQty })}` : ''}
                    </span>
                    {manage && <button type="button" className="text-slate-400 hover:text-slate-700" aria-label={t('common.edit')} onClick={() => setRule(r)}><Pencil className="h-3.5 w-3.5" /></button>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
      {editing && terms.data && <TermsDialog companyId={companyId} terms={terms.data} onClose={() => setEditing(false)} />}
      {rule && <DiscountRuleDialog item={rule === 'new' ? null : rule} company={{ id: companyId, label: companyName }} onClose={() => setRule(null)} />}
    </Card>
  );
}

function TermsDialog({ companyId, terms, onClose }: { companyId: string; terms: CompanyTerms; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const lists = usePriceLists();
  const ruleText = useRuleText();
  const [v, setV] = useState({ priceListId: terms.priceList?.id ?? '', discountPct: terms.discountPct ? String(terms.discountPct) : '' });
  const form = useForm(companyTermsSchema, async (d) => {
    await api.patch(`/companies/${companyId}/terms`, d);
    await Promise.all(['company-terms', 'price-lists', 'companies'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    toast(t('common.saved'));
    onClose();
  });
  const chosen = lists.data?.find((l) => l.id === v.priceListId);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('pricing.editTerms')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="terms-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="terms-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({ priceListId: v.priceListId || null, discountPct: v.discountPct }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('pricing.priceList')} hint={chosen ? `${chosen.currency} · ${ruleText(chosen)}` : t('pricing.retailHint')} error={form.fields.priceListId}>{(p) => (
          <Select {...p} value={v.priceListId} onChange={(e) => setV({ ...v, priceListId: e.target.value })}>
            <option value="">{t('pricing.retail')}</option>
            {(lists.data ?? []).filter((l) => l.isActive || l.id === v.priceListId).map((l) => <option key={l.id} value={l.id}>{l.name} ({l.currency})</option>)}
          </Select>
        )}</Field>
        <Field label={t('pricing.personalDiscountPct')} hint={t('pricing.personalHint')} error={form.fields.discountPct}>{(p) => <Input {...p} inputMode="decimal" placeholder="0" value={v.discountPct} onChange={(e) => setV({ ...v, discountPct: e.target.value })} />}</Field>
        <p className="text-xs text-slate-500">{t('pricing.paymentTermsWhere')}</p>
      </form>
    </Dialog>
  );
}
