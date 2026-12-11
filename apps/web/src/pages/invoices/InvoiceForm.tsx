import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { createInvoiceSchema, priceLine, VAT_RATES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Invoice, LinePrice, Page, ProductRow } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { searchCompanies, searchContacts, useMoney } from '../deals/common';
import { todayIso } from './common';

interface Line { key: string; variantId: string | null; description: string; unit: string; qty: string; price: string; discount: string; vat: string }
let seq = 0;
const blank = (): Line => ({ key: `i${++seq}`, variantId: null, description: '', unit: 'шт', qty: '1', price: '', discount: '', vat: '' });
const num = (s: string) => { const n = Number(s.trim().replace(',', '.')); return Number.isFinite(n) ? n : 0; };

/** Manual invoice (/invoices/new) or editing (/invoices/$id/edit). Invoices from orders are issued on the order card. */
export function InvoiceForm() {
  const { t } = useTranslation();
  const { id } = useParams({ strict: false }) as { id?: string };
  const { can, me } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const money = useMoney();
  const existing = useQuery({ queryKey: ['invoices', 'card', id], queryFn: () => api.get<Invoice>(`/invoices/${id}`), enabled: !!id });
  const [company, setCompany] = useState<PickerItem | null>(null);
  const [contact, setContact] = useState<PickerItem | null>(null);
  const [head, setHead] = useState({ issueDate: todayIso(), dueDate: '', comment: '' });
  const [lines, setLines] = useState<Line[]>([blank()]);
  const currency = existing.data?.currency ?? me?.current?.organization.baseCurrency ?? 'UAH';
  const locked = !!existing.data && existing.data.amountPaid > 0;

  useEffect(() => {
    const inv = existing.data;
    if (!inv) return;
    setCompany(inv.company ? { id: inv.company.id, label: inv.company.name ?? '—' } : null);
    setContact(inv.contact ? { id: inv.contact.id, label: inv.contact.name ?? '—' } : null);
    setHead({ issueDate: inv.issueDate, dueDate: inv.dueDate ?? '', comment: inv.comment ?? '' });
    setLines(inv.items.map((i) => ({
      key: `i${++seq}`, variantId: i.variantId, description: i.description, unit: i.unit, qty: String(i.qty), price: String(i.unitPrice),
      discount: i.discountPct ? String(i.discountPct) : '', vat: i.vatRate === null ? '' : String(i.vatRate),
    })));
  }, [existing.data]);

  const fromCatalog = async (q: string): Promise<PickerItem[]> => {
    const res = await api.get<Page<ProductRow>>(`/products?limit=10&sort=name${q ? `&q=${encodeURIComponent(q)}` : ''}`);
    return res.items.flatMap((p) => p.variants.filter((v) => v.isActive).map((v) => ({
      id: JSON.stringify({ v: v.id, d: v.name ? `${p.name} · ${v.name}` : p.name, u: p.unit?.code ?? 'шт', p: v.price, r: p.vatRate }),
      label: v.name ? `${p.name} · ${v.name}` : p.name, hint: `${v.sku} · ${money(v.price, v.currency)}`,
    })));
  };
  const addFromCatalog = (it: PickerItem | null) => {
    if (!it) return;
    const x = JSON.parse(it.id) as { v: string; d: string; u: string; p: number; r: number | null };
    const line: Line = { ...blank(), variantId: x.v, description: x.d, unit: x.u, price: String(x.p), vat: x.r === null ? '' : String(x.r) };
    setLines([...lines.filter((l) => l.description.trim() || l.price.trim()), line]);
    // the customer's price (price list, personal discount) replaces the base price unless the user already typed one
    if (company) {
      void api.post<LinePrice[]>('/prices/quote', { companyId: company.id, currency, items: [{ variantId: x.v, qty: 1 }] }).then(([q]) => {
        if (q) setLines((cur) => cur.map((l) => (l.key === line.key && l.price === line.price && !l.discount ? { ...l, price: String(q.unitPrice), discount: q.discountPct ? String(q.discountPct) : '' } : l)));
      }).catch(() => {});
    }
  };

  const form = useForm(createInvoiceSchema, async (d) => {
    const { orderId: _o, currency: _c, ...rest } = d;
    void _o; void _c;
    const inv = id ? await api.patch<Invoice>(`/invoices/${id}`, locked ? { ...rest, items: undefined } : rest) : await api.post<Invoice>('/invoices', d);
    await qc.invalidateQueries({ queryKey: ['invoices'] });
    toast(t('common.saved'));
    void navigate({ to: '/invoices/$id', params: { id: inv.id } });
  });
  const patch = (i: number, p: Partial<Line>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const submit = (e: React.FormEvent) => void form.handle({
    companyId: company?.id ?? null, contactId: contact?.id ?? null, issueDate: head.issueDate || undefined, dueDate: head.dueDate || null,
    comment: head.comment.trim() || null,
    items: lines.filter((l) => l.description.trim() || l.price.trim()).map((l) => ({
      variantId: l.variantId, description: l.description, unit: l.unit.trim() || 'шт', qty: l.qty.trim(), unitPrice: l.price.trim() || 0,
      discountPct: l.discount.trim() || 0, vatRate: l.vat === '' ? null : Number(l.vat),
    })),
  }, e);

  if (id && existing.isPending) return <Spinner />;
  if (existing.data?.status === 'void') return <Alert tone="warning">{t('errors.invoice_void')}</Alert>;
  const f = form.fields;
  const priced = lines.map((l) => priceLine(num(l.qty), num(l.price), num(l.discount), l.vat === '' ? null : Number(l.vat)));
  const total = priced.reduce((a, p) => a + p.total, 0);
  const tax = priced.reduce((a, p) => a + p.tax, 0);
  const back = id ? { to: '/invoices/$id', params: { id } } : { to: '/invoices' };

  return (
    <>
      <Link {...back} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('invoices.back')}</Link>
      <PageHeader title={existing.data ? `${t('invoices.edit')} · ${t('invoices.invoiceTitle', { n: existing.data.number })}` : t('invoices.add')} />
      <form noValidate onSubmit={submit} className="space-y-6">
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Card className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
          {can('crm.client.read') && <Field label={t('orders.company')} optional={t('common.optional')} error={f.companyId}>{(p) => <RecordPicker id={p.id} queryKey="companies" value={company} onChange={setCompany} search={searchCompanies} />}</Field>}
          {can('crm.client.read') && <Field label={t('orders.contact')} optional={t('common.optional')} error={f.contactId}>{(p) => <RecordPicker id={p.id} queryKey="contacts" value={contact} onChange={setContact} search={(q) => searchContacts(q, t('clients.unnamed'))} />}</Field>}
          <Field label={t('invoices.date')} error={f.issueDate}>{(p) => <Input {...p} type="date" value={head.issueDate} onChange={(e) => setHead({ ...head, issueDate: e.target.value })} />}</Field>
          <Field label={t('invoices.dueDate')} optional={t('common.optional')} error={f.dueDate}>{(p) => <Input {...p} type="date" min={head.issueDate} value={head.dueDate} onChange={(e) => setHead({ ...head, dueDate: e.target.value })} />}</Field>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold text-slate-900">{t('invoices.items')}</h2>
            <span className="text-xs text-slate-500">{t('invoices.pricesIncludeVat')}</span>
          </div>
          {locked && <Alert tone="info" className="mb-3">{t('errors.invoice_has_payments')}</Alert>}
          {(f.items || f['']) && <p className="mb-2 text-sm text-red-600">{f.items ?? f['']}</p>}
          <fieldset disabled={locked} className="space-y-3">
            {!locked && (
              <div className="sm:w-1/2">
                <Field label={t('catalog.title')} optional={t('common.optional')}>{(p) => <RecordPicker id={p.id} queryKey="invoice-catalog" placeholder={t('inventory.pickProduct')} value={null} onChange={addFromCatalog} search={fromCatalog} />}</Field>
              </div>
            )}
            {lines.map((l, i) => (
              <div key={l.key} className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-12">
                <div className="sm:col-span-4"><Field label={`${i + 1}. ${t('invoices.description')}`} error={f[`items.${i}.description`]}>{(p) => <Input {...p} value={l.description} onChange={(e) => patch(i, { description: e.target.value })} />}</Field></div>
                <div className="sm:col-span-1"><Field label={t('invoices.unit')} error={f[`items.${i}.unit`]}>{(p) => <Input {...p} value={l.unit} onChange={(e) => patch(i, { unit: e.target.value })} />}</Field></div>
                <div className="sm:col-span-1"><Field label={t('invoices.qty')} error={f[`items.${i}.qty`]}>{(p) => <Input {...p} inputMode="decimal" value={l.qty} onChange={(e) => patch(i, { qty: e.target.value })} />}</Field></div>
                <div className="sm:col-span-2"><Field label={`${t('invoices.price')}, ${currency}`} error={f[`items.${i}.unitPrice`]}>{(p) => <Input {...p} inputMode="decimal" value={l.price} onChange={(e) => patch(i, { price: e.target.value })} />}</Field></div>
                <div className="sm:col-span-1"><Field label={t('invoices.discount')} error={f[`items.${i}.discountPct`]}>{(p) => <Input {...p} inputMode="decimal" value={l.discount} placeholder="0" onChange={(e) => patch(i, { discount: e.target.value })} />}</Field></div>
                <div className="sm:col-span-1"><Field label={t('invoices.vat')}>{(p) => <Select {...p} value={l.vat} onChange={(e) => patch(i, { vat: e.target.value })}>
                  <option value="">—</option>{VAT_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}</Select>}</Field></div>
                <div className="flex items-end justify-between gap-2 sm:col-span-2">
                  <div className="pb-2 text-sm font-medium text-slate-900">{money(priced[i]!.total, currency)}</div>
                  {lines.length > 1 && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>}
                </div>
              </div>
            ))}
          </fieldset>
          <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
            {!locked ? <Button variant="ghost" size="sm" onClick={() => setLines([...lines, blank()])}><Plus className="h-4 w-4" />{t('invoices.addItem')}</Button> : <span />}
            <dl className="min-w-56 space-y-1 text-sm">
              <div className="flex justify-between gap-6 text-base font-semibold text-slate-900"><dt>{t('orders.total')}</dt><dd>{money(total, currency)}</dd></div>
              {tax > 0 && <div className="flex justify-between gap-6 text-xs text-slate-500"><dt>{t('invoices.taxTotal')}</dt><dd>{money(tax, currency)}</dd></div>}
            </dl>
          </div>
        </Card>
        <Card className="p-5">
          <Field label={t('invoices.comment')} optional={t('common.optional')} error={f.comment}>{(p) => <Textarea {...p} rows={2} value={head.comment} onChange={(e) => setHead({ ...head, comment: e.target.value })} />}</Field>
        </Card>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => void navigate(back)}>{t('common.cancel')}</Button>
          <Button type="submit" loading={form.pending}>{t('common.save')}</Button>
        </div>
      </form>
    </>
  );
}
