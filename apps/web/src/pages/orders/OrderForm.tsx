import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { createOrderSchema, priceLine } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Company, Contact, Contract, Deal, LinePrice, Order, Page, ProductRow } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { contactName } from '../clients/common';
import { useWarehouses } from '../catalog/common';
import { priceSource, useCustomerPrices } from '../pricing/quote';
import { useContractTitle } from '../contracts/common';
import { searchCompanies, searchContacts, searchDeals, useMoney } from '../deals/common';

interface Info { variantId: string; label: string; price: number; unit: string; vatRate: number | null; service: boolean }
/** auto: price and discount follow the customer's prices until the user types their own. */
interface Line { key: string; v: Info | null; qty: string; price: string; discount: string; auto: boolean; quote?: LinePrice }
let seq = 0;
const blank = (v: Info | null = null): Line => ({ key: `l${++seq}`, v, qty: '1', price: v ? String(v.price) : '', discount: '', auto: true });
const num = (s: string) => { const n = Number(s.trim().replace(',', '.')); return Number.isFinite(n) ? n : 0; };

/** New order (/orders/new?companyId=…) or edit (/orders/$id/edit). */
export function OrderForm() {
  const { t } = useTranslation();
  const { id } = useParams({ strict: false }) as { id?: string };
  const s = useSearch({ strict: false }) as { companyId?: string; contactId?: string; dealId?: string };
  const { can, me } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const money = useMoney();
  const warehouses = useWarehouses();
  const infos = useRef(new Map<string, Info>());
  const existing = useQuery({ queryKey: ['orders', 'card', id], queryFn: () => api.get<Order>(`/orders/${id}`), enabled: !!id });
  const [company, setCompany] = useState<PickerItem | null>(null);
  const [contact, setContact] = useState<PickerItem | null>(null);
  const [deal, setDeal] = useState<PickerItem | null>(null);
  /** '' = the contract in force (decided by the server), 'none' = without a contract, else a contract id */
  const [contract, setContract] = useState('');
  const contracts = useQuery({
    queryKey: ['contracts', 'company', company?.id, 'in_force'], enabled: !!company && can('crm.client.read'),
    queryFn: () => api.get<Page<Contract>>(`/contracts?companyId=${company!.id}&state=in_force&limit=20`),
  });
  const contractTitle = useContractTitle();
  const [head, setHead] = useState({ warehouseId: '', deliveryAddress: '', comment: '' });
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [lineErr, setLineErr] = useState<string | null>(null);
  const currency = existing.data?.currency ?? me?.current?.organization.baseCurrency ?? 'UAH';

  // presets from a client / deal card
  useEffect(() => {
    if (id) return;
    if (s.companyId) void api.get<Company>(`/companies/${s.companyId}`).then((c) => setCompany({ id: c.id, label: c.name })).catch(() => {});
    if (s.contactId) void api.get<Contact>(`/contacts/${s.contactId}`).then((c) => {
      setContact({ id: c.id, label: contactName(c) });
      if (!s.companyId && c.companies[0]) setCompany({ id: c.companies[0].id, label: c.companies[0].name });
    }).catch(() => {});
    if (s.dealId) void api.get<Deal>(`/deals/${s.dealId}`).then((d) => {
      setDeal({ id: d.id, label: d.title });
      if (d.companyId) setCompany({ id: d.companyId, label: d.companyName ?? '—' });
      if (d.contactId) setContact({ id: d.contactId, label: d.contactName ?? '—' });
    }).catch(() => {});
  }, [id, s.companyId, s.contactId, s.dealId]);
  // editing: fill the form once
  useEffect(() => {
    const o = existing.data;
    if (!o) return;
    setCompany(o.company ? { id: o.company.id, label: o.company.name ?? '—' } : null);
    setContact(o.contact ? { id: o.contact.id, label: o.contact.name ?? '—' } : null);
    setDeal(o.deal ? { id: o.deal.id, label: o.deal.title ?? '—' } : null);
    setContract(o.contract ? o.contract.id : 'none');
    setHead({ warehouseId: o.warehouse.id, deliveryAddress: o.deliveryAddress ?? '', comment: o.comment ?? '' });
    setLines(o.items.map((i) => {
      const v: Info = { variantId: i.variantId, label: i.name, price: i.unitPrice, unit: i.unit, vatRate: i.vatRate, service: i.kind === 'service' };
      infos.current.set(v.variantId, v);
      return { key: `l${++seq}`, v, qty: String(i.qty), price: String(i.unitPrice), discount: i.discountPct ? String(i.discountPct) : '', auto: false };
    }));
  }, [existing.data]);
  useEffect(() => {
    const ws = (warehouses.data ?? []).filter((w) => w.isActive);
    if (!head.warehouseId && ws.length && !id) setHead((h) => ({ ...h, warehouseId: (ws.find((w) => w.isDefault) ?? ws[0]!).id }));
  }, [warehouses.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // customer prices for lines the user has not priced by hand
  const autoLines = lines.filter((l) => l.auto && l.v && num(l.qty) > 0).map((l) => ({ key: l.key, variantId: l.v!.variantId, qty: num(l.qty) }));
  useCustomerPrices(company?.id ?? null, currency, autoLines, (byKey) => setLines((cur) => cur.map((l) => {
    const q = byKey.get(l.key);
    return q && l.auto && l.v?.variantId === q.variantId ? { ...l, price: String(q.unitPrice), discount: q.discountPct ? String(q.discountPct) : '', quote: q } : l;
  })), can('catalog.product.read'), contract === '' ? undefined : contract === 'none' ? null : contract);

  const searchVariants = async (q: string): Promise<PickerItem[]> => {
    const res = await api.get<Page<ProductRow>>(`/products?limit=10&sort=name${q ? `&q=${encodeURIComponent(q)}` : ''}`);
    return res.items.flatMap((p) => p.variants.filter((v) => v.isActive).map((v) => {
      const info: Info = { variantId: v.id, label: v.name ? `${p.name} · ${v.name}` : p.name, price: v.price, unit: p.unit?.code ?? '', vatRate: p.vatRate, service: p.kind === 'service' };
      infos.current.set(v.id, info);
      return { id: v.id, label: info.label, hint: [v.sku, money(v.price, v.currency), p.kind === 'goods' && can('inventory.stock.read') ? `${t('catalog.stock')}: ${v.onHand}` : null].filter(Boolean).join(' · ') };
    }));
  };

  const form = useForm(createOrderSchema, async (d) => {
    setLineErr(null);
    try {
      const o = id ? await api.patch<Order>(`/orders/${id}`, { ...d, currency: undefined }) : await api.post<Order>('/orders', d);
      await qc.invalidateQueries({ queryKey: ['orders'] });
      toast(t('common.saved'));
      void navigate({ to: '/orders/$id', params: { id: o.id } });
    } catch (err) {
      const det = err instanceof ApiError ? (err.details as { line?: number; available?: number } | undefined) : undefined;
      if (det?.line) setLineErr(`${t('inventory.line', { n: det.line })}: ${t(`errors.${(err as ApiError).code}`)}${det.available !== undefined ? ` (${t('inventory.available', { n: det.available })})` : ''}`);
      throw err;
    }
  });
  const patch = (i: number, p: Partial<Line>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const submit = (e: React.FormEvent) => {
    const filled = lines.filter((l) => l.v);
    if (!filled.length) { e.preventDefault(); form.setError(t('inventory.noLines')); return; }
    void form.handle({
      companyId: company?.id ?? null, contactId: contact?.id ?? null, dealId: deal?.id ?? null,
      // an edited order keeps its contract unless it was changed (an expired one would be refused)
      contractId: id && contract === (existing.data?.contract?.id ?? 'none') ? undefined : !company || contract === 'none' ? null : contract === '' ? undefined : contract, warehouseId: head.warehouseId || undefined,
      deliveryAddress: head.deliveryAddress.trim() || null, comment: head.comment.trim() || null,
      items: filled.map((l) => ({ variantId: l.v!.variantId, qty: l.qty.trim(), unitPrice: l.price.trim() === '' ? undefined : l.price.trim(), discountPct: l.discount.trim() || 0 })),
    }, e);
  };

  if (id && existing.isPending) return <Spinner />;
  if (existing.data && !['new', 'confirmed'].includes(existing.data.status)) return <Alert tone="warning">{t('orders.locked')}</Alert>;
  const f = form.fields;
  const priced = lines.map((l) => (l.v ? priceLine(num(l.qty), num(l.price), num(l.discount), l.v.vatRate) : null));
  const totals = priced.reduce<{ gross: number; discount: number; tax: number; total: number }>((a, p) => (p ? { gross: a.gross + p.gross, discount: a.discount + p.discount, tax: a.tax + p.tax, total: a.total + p.total } : a), { gross: 0, discount: 0, tax: 0, total: 0 });
  const back = id ? { to: '/orders/$id', params: { id } } : { to: '/orders' };

  return (
    <>
      <Link {...back} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('orders.back')}</Link>
      <PageHeader title={existing.data ? `${t('orders.edit')} · ${t('orders.orderTitle', { n: existing.data.number })}` : t('orders.add')} />
      <form noValidate onSubmit={submit} className="space-y-6">
        {lineErr ? <Alert tone="error">{lineErr}</Alert> : form.error && <Alert tone="error">{form.error}</Alert>}
        <Card className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
          {can('crm.client.read') && <Field label={t('orders.company')} optional={t('common.optional')} error={f.companyId}>{(p) => <RecordPicker id={p.id} queryKey="companies" value={company} onChange={setCompany} search={searchCompanies} />}</Field>}
          {can('crm.client.read') && <Field label={t('orders.contact')} optional={t('common.optional')} error={f.contactId}>{(p) => <RecordPicker id={p.id} queryKey="contacts" value={contact} onChange={setContact} search={(q) => searchContacts(q, t('clients.unnamed'))} />}</Field>}
          {company && (contracts.data?.items.length || (contract && contract !== 'none')) ? (
            <Field label={t('contracts.contract')} error={f.contractId}>{(p) => (
              <Select {...p} value={contract} onChange={(e) => setContract(e.target.value)}>
                {!id && <option value="">{t('contracts.inForceAuto')}</option>}
                {(contracts.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{contractTitle(c)}</option>)}
                {existing.data?.contract && !contracts.data?.items.some((c) => c.id === existing.data!.contract!.id) && <option value={existing.data.contract.id}>{contractTitle(existing.data.contract)}</option>}
                <option value="none">{t('contracts.without')}</option>
              </Select>
            )}</Field>
          ) : null}
          {can('crm.deal.read') && <Field label={t('orders.deal')} optional={t('common.optional')} error={f.dealId}>{(p) => <RecordPicker id={p.id} queryKey="deals" value={deal} onChange={setDeal} search={searchDeals} />}</Field>}
          {(warehouses.data?.length ?? 0) > 1 && (
            <Field label={t('orders.warehouse')} error={f.warehouseId}>{(p) => (
              <Select {...p} value={head.warehouseId} onChange={(e) => setHead({ ...head, warehouseId: e.target.value })}>
                {warehouses.data!.filter((w) => w.isActive).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            )}</Field>
          )}
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold text-slate-900">{t('orders.items')}</h2>
            <span className="text-xs text-slate-500">{t('orders.pricesIncludeVat')}</span>
          </div>
          {f.items && <p className="mb-2 text-sm text-red-600">{f.items}</p>}
          <ol className="space-y-3">
            {lines.map((l, i) => (
              <li key={l.key} className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-12">
                <div className="sm:col-span-5">
                  <Field label={`${i + 1}. ${t('orders.product')}`} error={f[`items.${i}.variantId`]}>{(p) => (
                    <RecordPicker id={p.id} queryKey="order-variants" placeholder={t('inventory.pickProduct')} value={l.v ? { id: l.v.variantId, label: l.v.label } : null}
                      search={searchVariants} onChange={(it) => patch(i, { ...blank(it ? infos.current.get(it.id) ?? null : null), key: l.key })} />
                  )}</Field>
                </div>
                <div className="sm:col-span-2"><Field label={l.v?.unit ? `${t('orders.qty')}, ${l.v.unit}` : t('orders.qty')} error={f[`items.${i}.qty`]}>{(p) => <Input {...p} inputMode="decimal" value={l.qty} onChange={(e) => patch(i, { qty: e.target.value })} />}</Field></div>
                <div className="sm:col-span-2"><Field label={`${t('orders.price')}, ${currency}`} hint={l.auto ? priceSource(t, l.quote) : undefined} error={f[`items.${i}.unitPrice`]}>{(p) => <Input {...p} inputMode="decimal" value={l.price} onChange={(e) => patch(i, { price: e.target.value, auto: false })} />}</Field></div>
                <div className="sm:col-span-1"><Field label={t('orders.discount')} error={f[`items.${i}.discountPct`]}>{(p) => <Input {...p} inputMode="decimal" value={l.discount} placeholder="0" onChange={(e) => patch(i, { discount: e.target.value, auto: false })} />}</Field></div>
                <div className="flex items-end justify-between gap-2 sm:col-span-2">
                  <div className="pb-2 text-right text-sm font-medium text-slate-900">{priced[i] ? money(priced[i].total, currency) : ''}</div>
                  {lines.length > 1 && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>}
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
            <Button variant="ghost" size="sm" disabled={lines.length >= 300} onClick={() => setLines([...lines, blank()])}><Plus className="h-4 w-4" />{t('orders.addItem')}</Button>
            <dl className="min-w-56 space-y-1 text-sm">
              {totals.discount > 0 && <div className="flex justify-between gap-6 text-slate-500"><dt>{t('orders.subtotal')}</dt><dd>{money(totals.gross, currency)}</dd></div>}
              {totals.discount > 0 && <div className="flex justify-between gap-6 text-slate-500"><dt>{t('orders.discountTotal')}</dt><dd>−{money(totals.discount, currency)}</dd></div>}
              <div className="flex justify-between gap-6 text-base font-semibold text-slate-900"><dt>{t('orders.total')}</dt><dd>{money(totals.total, currency)}</dd></div>
              {totals.tax > 0 && <div className="flex justify-between gap-6 text-xs text-slate-500"><dt>{t('orders.taxTotal')}</dt><dd>{money(totals.tax, currency)}</dd></div>}
            </dl>
          </div>
        </Card>

        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label={t('orders.deliveryAddress')} optional={t('common.optional')} error={f.deliveryAddress}>{(p) => <Textarea {...p} rows={2} value={head.deliveryAddress} onChange={(e) => setHead({ ...head, deliveryAddress: e.target.value })} />}</Field>
          <Field label={t('orders.comment')} optional={t('common.optional')} error={f.comment}>{(p) => <Textarea {...p} rows={2} value={head.comment} onChange={(e) => setHead({ ...head, comment: e.target.value })} />}</Field>
        </Card>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => void navigate(back)}>{t('common.cancel')}</Button>
          <Button type="submit" loading={form.pending}>{t('common.save')}</Button>
        </div>
      </form>
    </>
  );
}
