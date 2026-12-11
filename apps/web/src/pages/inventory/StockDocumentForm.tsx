import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { createStockDocumentSchema, STOCK_DOCUMENT_KINDS, type StockDocumentKind } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Page, Product, ProductRow, ProductStock, StockDoc, Tracking } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { useQty, useWarehouses } from '../catalog/common';
import { searchCompanies } from '../deals/common';

interface VariantInfo { variantId: string; productId: string; label: string; tracking: Tracking; unit: string; costPrice: number | null }
interface Line {
  key: string; v: VariantInfo | null; qty: string; unitCost: string; lotNumber: string; manufacturedOn: string; expiresOn: string; lotId: string; serials: string;
}
let seq = 0;
const blank = (v: VariantInfo | null = null): Line => ({
  key: `l${++seq}`, v, qty: '', unitCost: v?.costPrice != null ? String(v.costPrice) : '', lotNumber: '', manufacturedOn: '', expiresOn: '', lotId: '', serials: '',
});
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };

function variantInfos(p: ProductRow): VariantInfo[] {
  return p.variants.filter((v) => v.isActive).map((v) => ({
    variantId: v.id, productId: p.id, tracking: p.tracking, unit: p.unit?.code ?? '', costPrice: v.costPrice ?? null,
    label: `${p.name}${v.name ? ` · ${v.name}` : ''}`,
  }));
}

export function StockDocumentForm() {
  const { t } = useTranslation();
  const { can, me } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const s = useSearch({ strict: false }) as { kind?: string; productId?: string };
  const kind: StockDocumentKind = (STOCK_DOCUMENT_KINDS as readonly string[]).includes(s.kind ?? '') ? (s.kind as StockDocumentKind) : 'receipt';
  const warehouses = useWarehouses();
  const active = (warehouses.data ?? []).filter((w) => w.isActive);
  const [head, setHead] = useState({ warehouseId: '', toWarehouseId: '', docDate: today(), supplierRef: '', comment: '' });
  const [supplier, setSupplier] = useState<PickerItem | null>(null);
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [lineErr, setLineErr] = useState<{ line: number; text: string } | null>(null);
  const infos = useRef(new Map<string, VariantInfo>());
  const canCost = !!me?.current?.permissions.includes('catalog.cost.read');
  const currency = me?.current?.organization.baseCurrency ?? 'UAH';

  // default warehouse once loaded
  useEffect(() => {
    if (!head.warehouseId && active.length) setHead((h) => ({ ...h, warehouseId: (active.find((w) => w.isDefault) ?? active[0]!).id }));
  }, [active.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // "Receive" from a product card: start with its first variant
  const preset = useQuery({ queryKey: ['products', 'card', s.productId], queryFn: () => api.get<Product>(`/products/${s.productId}`), enabled: !!s.productId });
  useEffect(() => {
    const p = preset.data;
    if (!p || p.kind !== 'goods') return;
    const vs = variantInfos(p);
    for (const v of vs) infos.current.set(v.variantId, v);
    if (vs.length) setLines([blank(vs[0])]);
  }, [preset.data]);

  const searchVariants = async (q: string): Promise<PickerItem[]> => {
    const res = await api.get<Page<ProductRow>>(`/products?kind=goods&limit=10&sort=name${q ? `&q=${encodeURIComponent(q)}` : ''}`);
    const out: PickerItem[] = [];
    for (const p of res.items) for (const v of variantInfos(p)) {
      infos.current.set(v.variantId, v);
      out.push({ id: v.variantId, label: v.label, hint: [p.variants.find((x) => x.id === v.variantId)?.sku, t(`catalog.tracking_${p.tracking}`)].join(' · ') });
    }
    return out;
  };

  const form = useForm(createStockDocumentSchema, async (d) => {
    setLineErr(null);
    try {
      const doc = await api.post<StockDoc>('/stock-documents', d);
      await Promise.all(['stock-documents', 'products', 'warehouses'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      toast(t('inventory.posted'));
      void navigate({ to: '/inventory/documents/$id', params: { id: doc.id } });
    } catch (err) {
      const det = err instanceof ApiError ? (err.details as { line?: number; available?: number; serial?: string } | undefined) : undefined;
      if (det?.line) {
        const extra = [det.available !== undefined && t('inventory.available', { n: det.available }), det.serial && t('inventory.serialNamed', { s: det.serial })].filter(Boolean).join(', ');
        const msg = t(`errors.${(err as ApiError).code}`);
        setLineErr({ line: det.line, text: `${t('inventory.line', { n: det.line })}: ${msg}${extra ? ` (${extra})` : ''}` });
      }
      throw err;
    }
  });

  const patch = (i: number, p: Partial<Line>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const submit = (e: React.FormEvent) => {
    const filled = lines.filter((l) => l.v);
    if (!filled.length) { e.preventDefault(); form.setError(t('inventory.noLines')); return; }
    void form.handle({
      kind, warehouseId: head.warehouseId, toWarehouseId: kind === 'transfer' ? head.toWarehouseId || null : null,
      supplierId: kind === 'receipt' ? supplier?.id ?? null : null, docDate: head.docDate || undefined,
      supplierRef: kind === 'receipt' ? head.supplierRef.trim() || null : null, comment: head.comment.trim() || null,
      ...(kind === 'receipt' && { currency }),
      lines: filled.map((l) => {
        const serials = l.serials.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
        return {
          variantId: l.v!.variantId, qty: l.v!.tracking === 'serial' && !l.qty.trim() ? serials.length : l.qty.trim(),
          ...(kind === 'receipt' && canCost && { unitCost: l.unitCost.trim() === '' ? null : l.unitCost.trim() }),
          ...(kind === 'receipt' && l.v!.tracking === 'lot' && { lotNumber: l.lotNumber.trim() || null, manufacturedOn: l.manufacturedOn || null, expiresOn: l.expiresOn || null }),
          ...(kind !== 'receipt' && l.v!.tracking === 'lot' && { lotId: l.lotId || null }),
          ...(l.v!.tracking === 'serial' && { serials }),
        };
      }),
    }, e);
  };

  if (!can('inventory.document.post')) return <Alert tone="warning">{t('errors.permission_denied')}</Alert>;
  if (warehouses.isPending) return <Spinner />;
  const f = form.fields;
  const total = lines.reduce((sum, l) => sum + (Number(l.qty.replace(',', '.')) || 0) * (Number(l.unitCost.replace(',', '.')) || 0), 0);
  const qtyLabel = kind === 'count' ? t('inventory.counted') : t('inventory.qty');

  return (
    <>
      <Link to="/inventory" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('inventory.back')}</Link>
      <PageHeader title={`${t('inventory.newDocument')}: ${t(`inventory.kind_${kind}`)}`} />
      <form noValidate onSubmit={submit} className="space-y-6">
        {lineErr ? <Alert tone="error">{lineErr.text}</Alert> : form.error && <Alert tone="error">{form.error}</Alert>}
        <Card className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={kind === 'transfer' ? t('inventory.from') : t('inventory.warehouse')} error={f.warehouseId}>{(p) => (
            <Select {...p} value={head.warehouseId} onChange={(e) => setHead({ ...head, warehouseId: e.target.value })}>{active.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>
          )}</Field>
          {kind === 'transfer' && (
            <Field label={t('inventory.to')} error={f.toWarehouseId}>{(p) => (
              <Select {...p} value={head.toWarehouseId} onChange={(e) => setHead({ ...head, toWarehouseId: e.target.value })}>
                <option value="">—</option>{active.filter((w) => w.id !== head.warehouseId).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            )}</Field>
          )}
          <Field label={t('inventory.date')} error={f.docDate}>{(p) => <Input {...p} type="date" value={head.docDate} max={today()} onChange={(e) => setHead({ ...head, docDate: e.target.value })} />}</Field>
          {kind === 'receipt' && can('crm.client.read') && (
            <Field label={t('inventory.supplier')} optional={t('common.optional')}>{(p) => <RecordPicker id={p.id} queryKey="companies" value={supplier} onChange={setSupplier} search={searchCompanies} />}</Field>
          )}
          {kind === 'receipt' && <Field label={t('inventory.supplierRef')} optional={t('common.optional')} error={f.supplierRef}>{(p) => <Input {...p} value={head.supplierRef} onChange={(e) => setHead({ ...head, supplierRef: e.target.value })} />}</Field>}
        </Card>

        <Card className="p-5">
          <h2 className="mb-3 font-semibold text-slate-900">{t('inventory.lines')}</h2>
          {f.lines && <p className="mb-2 text-sm text-red-600">{f.lines}</p>}
          <ol className="space-y-3">
            {lines.map((l, i) => (
              <LineEditor key={l.key} n={i + 1} line={l} kind={kind} warehouseId={head.warehouseId} canCost={canCost} currency={currency} qtyLabel={qtyLabel}
                highlight={lineErr?.line === i + 1} errors={(k) => f[`lines.${i}.${k}`]} search={searchVariants}
                onPick={(id) => patch(i, { ...blank(id ? infos.current.get(id) ?? null : null), key: l.key })}
                onChange={(p) => patch(i, p)} onRemove={lines.length > 1 ? () => setLines(lines.filter((_, j) => j !== i)) : undefined} />
            ))}
          </ol>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" size="sm" disabled={lines.length >= 500} onClick={() => setLines([...lines, blank()])}><Plus className="h-4 w-4" />{t('inventory.addLine')}</Button>
            {kind === 'receipt' && canCost && total > 0 && (
              <span className="text-sm text-slate-600">{t('inventory.total')}: <b className="text-slate-900">{new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(total)}</b></span>
            )}
          </div>
        </Card>

        <Card className="p-5">
          <Field label={t('inventory.comment')} optional={t('common.optional')} error={f.comment}>{(p) => <Textarea {...p} value={head.comment} onChange={(e) => setHead({ ...head, comment: e.target.value })} />}</Field>
        </Card>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => void navigate({ to: '/inventory' })}>{t('common.cancel')}</Button>
          <Button type="submit" loading={form.pending}>{t('inventory.post')}</Button>
        </div>
      </form>
    </>
  );
}

function LineEditor({ n, line: l, kind, warehouseId, canCost, currency, qtyLabel, highlight, errors, search, onPick, onChange, onRemove }: {
  n: number; line: Line; kind: StockDocumentKind; warehouseId: string; canCost: boolean; currency: string; qtyLabel: string; highlight: boolean;
  errors: (k: string) => string | undefined; search: (q: string) => Promise<PickerItem[]>; onPick: (variantId: string | null) => void;
  onChange: (p: Partial<Line>) => void; onRemove?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const qty = useQty();
  const v = l.v;
  const needStock = !!v && (kind !== 'receipt') && !!warehouseId;
  const stock = useQuery({ queryKey: ['products', 'stock', v?.productId], queryFn: () => api.get<ProductStock>(`/products/${v!.productId}/stock`), enabled: needStock });
  const level = stock.data?.levels.find((x) => x.variantId === v?.variantId && x.warehouseId === warehouseId);
  const lots = (stock.data?.lots ?? []).filter((x) => x.variantId === v?.variantId && x.warehouseId === warehouseId && x.onHand > 0);
  const lot = lots.find((x) => x.id === l.lotId);
  const current = kind === 'count' && v?.tracking === 'lot' ? lot?.onHand ?? 0 : level?.onHand ?? 0;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  return (
    <li className={`rounded-lg border p-3 ${highlight ? 'border-red-300 bg-red-50/40' : 'border-slate-200'}`}>
      <div className="grid gap-3 sm:grid-cols-12">
        <div className="sm:col-span-6">
          <Field label={`${n}. ${t('inventory.product')}`} error={errors('variantId')}>{(p) => (
            <RecordPicker id={p.id} queryKey="stock-variants" placeholder={t('inventory.pickProduct')} value={v ? { id: v.variantId, label: v.label } : null}
              onChange={(it) => onPick(it?.id ?? null)} search={search} />
          )}</Field>
          {needStock && v && v.tracking !== 'serial' && kind !== 'count' && <p className="mt-1 text-xs text-slate-500">{t('inventory.current', { n: qty(level?.onHand ?? 0, v.unit) })}</p>}
        </div>
        {v?.tracking !== 'serial' && (
          <div className="sm:col-span-2">
            <Field label={v?.unit ? `${qtyLabel}, ${v.unit}` : qtyLabel} error={errors('qty')}>{(p) => <Input {...p} inputMode="decimal" value={l.qty} onChange={(e) => onChange({ qty: e.target.value })} />}</Field>
            {kind === 'count' && v && (v.tracking === 'none' || lot) && (
              <p className="mt-1 text-xs text-slate-500">{t('inventory.current', { n: qty(current) })}{l.qty.trim() !== '' && !Number.isNaN(Number(l.qty.replace(',', '.'))) && ` · ${t('inventory.change')}: ${qty(Number(l.qty.replace(',', '.')) - current)}`}</p>
            )}
          </div>
        )}
        {kind === 'receipt' && canCost && (
          <div className="sm:col-span-3"><Field label={`${t('inventory.unitCost')}, ${currency}`} optional={t('common.optional')} error={errors('unitCost')}>{(p) => <Input {...p} inputMode="decimal" value={l.unitCost} onChange={(e) => onChange({ unitCost: e.target.value })} />}</Field></div>
        )}
        {onRemove && (
          <div className="flex items-end justify-end sm:col-span-1 sm:col-start-12">
            <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={onRemove}><Trash2 className="h-4 w-4" /></Button>
          </div>
        )}
      </div>
      {v?.tracking === 'lot' && kind === 'receipt' && (
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label={t('inventory.lotNumber')} error={errors('lotNumber')}>{(p) => <Input {...p} value={l.lotNumber} onChange={(e) => onChange({ lotNumber: e.target.value })} />}</Field>
          <Field label={t('inventory.manufactured')} optional={t('common.optional')} error={errors('manufacturedOn')}>{(p) => <Input {...p} type="date" value={l.manufacturedOn} onChange={(e) => onChange({ manufacturedOn: e.target.value })} />}</Field>
          <Field label={t('inventory.expires')} optional={t('common.optional')} error={errors('expiresOn')}>{(p) => <Input {...p} type="date" value={l.expiresOn} onChange={(e) => onChange({ expiresOn: e.target.value })} />}</Field>
        </div>
      )}
      {v?.tracking === 'lot' && kind !== 'receipt' && (
        <div className="mt-3 sm:w-1/2">
          <Field label={t('inventory.lot')} error={errors('lotId')}>{(p) => (
            <Select {...p} value={l.lotId} onChange={(e) => onChange({ lotId: e.target.value })}>
              <option value="">{kind === 'count' ? t('inventory.chooseLot') : t('inventory.lotAuto')}</option>
              {lots.map((x) => <option key={x.id} value={x.id}>{x.lotNumber}{x.expiresOn && ` · ${t('inventory.expires')} ${date.format(new Date(`${x.expiresOn}T00:00`))}`} · {qty(x.onHand, v.unit)}</option>)}
            </Select>
          )}</Field>
        </div>
      )}
      {v?.tracking === 'serial' && (
        <div className="mt-3">
          <Field label={t('inventory.serials')} hint={t('inventory.serialsHint')} error={errors('serials') ?? errors('qty')}>{(p) => (
            <Textarea {...p} rows={3} className="font-mono" value={l.serials} onChange={(e) => onChange({ serials: e.target.value })} />
          )}</Field>
          {kind !== 'receipt' && stock.data && (
            <p className="mt-1 text-xs text-slate-500">{t('inventory.current', { n: stock.data.serials.filter((x) => x.variantId === v.variantId && x.warehouseId === warehouseId).length })}</p>
          )}
        </div>
      )}
    </li>
  );
}
