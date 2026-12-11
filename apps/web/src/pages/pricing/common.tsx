import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { createPriceListSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Textarea } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { PriceList, PriceListRow } from '@/lib/types';
import { useForm } from '@/lib/use-form';

export function usePriceLists() {
  const { can } = useSession();
  return useQuery({ queryKey: ['price-lists'], queryFn: () => api.get<PriceListRow[]>('/price-lists'), enabled: can('catalog.product.read') });
}

/** "−10%" for a discount, "+5%" for a markup. */
export const pctLabel = (pct: number, locale?: string) => {
  const n = Math.abs(pct).toLocaleString(locale, { maximumFractionDigits: 2 });
  return pct > 0 ? `−${n}%` : pct < 0 ? `+${n}%` : '0%';
};

export function PriceListDialog({ item, onClose, onSaved }: { item: PriceList | PriceListRow | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({
    name: item?.name ?? '', baseDiscountPct: item ? String(item.baseDiscountPct) : '0', validFrom: item?.validFrom ?? '', validTo: item?.validTo ?? '',
    isActive: item?.isActive ?? true, comment: item?.comment ?? '',
  });
  const form = useForm(createPriceListSchema, async (d) => {
    const res = item ? await api.patch<PriceList>(`/price-lists/${item.id}`, { ...d, currency: undefined }) : await api.post<PriceList>('/price-lists', d);
    await qc.invalidateQueries({ queryKey: ['price-lists'] });
    toast(t('common.saved'));
    onSaved?.(res.id);
    onClose();
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const f = form.fields;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('pricing.editList') : t('pricing.addList')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="price-list-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="price-list-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({
        name: v.name, baseDiscountPct: v.baseDiscountPct.trim() || 0, validFrom: v.validFrom || null, validTo: v.validTo || null, isActive: v.isActive, comment: v.comment.trim() || null,
      }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('pricing.name')} hint={t('pricing.nameHint')} error={f.name}>{(p) => <Input {...p} value={v.name} maxLength={100} onChange={set('name')} autoFocus />}</Field>
        <Field label={t('pricing.basePct')} hint={t('pricing.basePctHint')} error={f.baseDiscountPct}>{(p) => <Input {...p} inputMode="decimal" value={v.baseDiscountPct} onChange={set('baseDiscountPct')} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('pricing.validFrom')} optional={t('common.optional')} error={f.validFrom}>{(p) => <Input {...p} type="date" value={v.validFrom} onChange={set('validFrom')} />}</Field>
          <Field label={t('pricing.validTo')} optional={t('common.optional')} error={f.validTo}>{(p) => <Input {...p} type="date" value={v.validTo} onChange={set('validTo')} />}</Field>
        </div>
        <Checkbox label={t('pricing.active')} description={t('pricing.activeHint')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
        <Field label={t('pricing.comment')} optional={t('common.optional')} error={f.comment}>{(p) => <Textarea {...p} rows={2} value={v.comment} onChange={set('comment')} />}</Field>
      </form>
    </Dialog>
  );
}
