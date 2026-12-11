import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ArrowLeft, Ban, Banknote, Check, CheckCheck, FileText, Pencil, Truck, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Order, ProductStock } from '@/lib/types';
import { InfoRow } from '../clients/common';
import { useQty } from '../catalog/common';
import { useContractTitle } from '../contracts/common';
import { DeliveryCard } from '../shipping/DeliveryCard';
import { useMoney } from '../deals/common';
import { OrderStatusBadge } from './common';
import { InvoiceStatusBadge, PaymentDialog } from '../invoices/common';

/** Error text that names the order line, as the API reports stock problems per line. */
function lineErrorText(t: TFunction, err: unknown) {
  const det = err instanceof ApiError ? (err.details as { line?: number; available?: number; serial?: string } | undefined) : undefined;
  if (!det?.line) return errorMessage(t, err);
  const extra = [det.available !== undefined && t('inventory.available', { n: det.available }), det.serial && t('inventory.serialNamed', { s: det.serial })].filter(Boolean).join(', ');
  return `${t('inventory.line', { n: det.line })}: ${t(`errors.${(err as ApiError).code}`)}${extra ? ` (${extra})` : ''}`;
}

const CREDIT_CODES = ['credit_limit_exceeded', 'company_blocked', 'company_overdue'];
const creditProblem = (err: unknown) => err instanceof ApiError && CREDIT_CODES.includes(err.code);

/** Credit control refused the order: why, and for finance a way to go ahead anyway. */
function CreditAlert({ err, currency, onOverride, pending }: { err: unknown; currency: string; onOverride: () => void; pending: boolean }) {
  const { t } = useTranslation();
  const money = useMoney();
  const e = err as ApiError;
  const d = (e.details ?? {}) as { limit?: number; exposure?: number; overdue?: number; reason?: string | null; canOverride?: boolean };
  const text = e.code === 'credit_limit_exceeded' ? t('credit.refusedLimit', { exposure: money(d.exposure ?? 0, currency), limit: money(d.limit ?? 0, currency) })
    : e.code === 'company_overdue' ? t('credit.refusedOverdue', { amount: money(d.overdue ?? 0, currency) })
      : `${t('credit.refusedBlocked')}${d.reason ? `: ${d.reason}` : ''}`;
  return (
    <Alert tone="error" className="mb-4">
      <span>{text}</span>
      {d.canOverride ? <Button size="sm" variant="secondary" className="ml-3" loading={pending} onClick={onOverride}>{t('credit.override')}</Button>
        : <span className="ml-1">{t('credit.askFinance')}</span>}
    </Alert>
  );
}

export function OrderPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams({ strict: false }) as { id: string };
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const money = useMoney();
  const qty = useQty();
  const q = useQuery({ queryKey: ['orders', 'card', id], queryFn: () => api.get<Order>(`/orders/${id}`) });
  const contractTitle = useContractTitle();
  const [dialog, setDialog] = useState<'ship' | 'return' | 'cancel' | null>(null);
  const [refundFor, setRefundFor] = useState<Order['returns'][number] | null>(null);
  const refresh = () => Promise.all(['orders', 'products', 'stock-documents', 'invoices', 'payments'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const act = useMutation({
    mutationFn: ({ a, override }: { a: 'confirm' | 'complete' | 'ship'; override?: boolean }) => api.post<Order>(`/orders/${id}/${a}`, override ? { override: true } : {}),
    onSuccess: async () => { toast(t('common.saved')); await refresh(); },
  });
  const invoice = useMutation({
    mutationFn: () => api.post<{ id: string }>('/invoices', { orderId: id }),
    onSuccess: async (inv) => { await refresh(); void navigate({ to: '/invoices/$id', params: { id: inv.id } }); },
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const o = q.data;
  const open = o.status === 'new' || o.status === 'confirmed';
  const dateTime = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const needsShipDialog = o.items.some((i) => i.kind === 'goods' && i.tracking !== 'none');
  const returnable = o.items.some((i) => i.qtyShipped > i.qtyReturned);

  return (
    <>
      <div className="mb-6">
        <Link to="/orders" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('orders.back')}</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">{t('orders.orderTitle', { n: o.number })}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <OrderStatusBadge status={o.status} />
              <span className="text-lg font-semibold text-slate-800">{money(o.total, o.currency)}</span>
              {o.invoiced > 0 && <Badge tone={o.paymentStatus === 'paid' ? 'green' : o.paymentStatus === 'partially_paid' ? 'amber' : 'gray'}>{t(`invoices.paymentStatus_${o.paymentStatus}`)}</Badge>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {o.status === 'new' && can('sales.order.manage') && <Button variant="secondary" title={t('orders.confirmHint')} loading={act.isPending && act.variables?.a === 'confirm'} onClick={() => act.mutate({ a: 'confirm' })}><Check className="h-4 w-4 text-brand-600" />{t('orders.confirm')}</Button>}
            {open && can('sales.order.ship') && <Button onClick={() => (needsShipDialog ? setDialog('ship') : act.mutate({ a: 'ship' }))} loading={act.isPending && act.variables?.a === 'ship'}><Truck className="h-4 w-4" />{t('orders.ship')}</Button>}
            {o.status === 'shipped' && can('sales.order.manage') && <Button variant="secondary" onClick={() => act.mutate({ a: 'complete' })}><CheckCheck className="h-4 w-4 text-emerald-600" />{t('orders.complete')}</Button>}
            {(o.status === 'shipped' || o.status === 'completed') && returnable && can('sales.return.manage') && <Button variant="secondary" onClick={() => setDialog('return')}><Undo2 className="h-4 w-4" />{t('orders.return')}</Button>}
            {o.status !== 'canceled' && !o.invoices.some((x) => x.status !== 'void') && can('finance.invoice.manage') && (
              <Button variant="secondary" loading={invoice.isPending} onClick={() => invoice.mutate()}><FileText className="h-4 w-4" />{t('invoices.fromOrder')}</Button>
            )}
            {open && can('sales.order.manage') && <Button variant="secondary" onClick={() => void navigate({ to: '/orders/$id/edit', params: { id } })}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>}
            {open && can('sales.order.manage') && <Button variant="danger-ghost" onClick={() => setDialog('cancel')}><Ban className="h-4 w-4" />{t('orders.cancel')}</Button>}
          </div>
        </div>
      </div>
      {act.error && (creditProblem(act.error)
        ? <CreditAlert err={act.error} currency={o.currency} onOverride={() => act.mutate({ ...act.variables!, override: true })} pending={act.isPending} />
        : <Alert tone="error" className="mb-4">{lineErrorText(t, act.error)}</Alert>)}
      {invoice.error && <Alert tone="error" className="mb-4">{errorMessage(t, invoice.error)}</Alert>}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6">
          <Card className="p-5">
            <dl className="divide-y divide-slate-50">
              <InfoRow label={t('orders.customer')}>
                {o.company && <Link to="/clients/companies/$id" params={{ id: o.company.id }} className="block text-brand-600 hover:underline">{o.company.name}</Link>}
                {o.contact && <Link to="/clients/contacts/$id" params={{ id: o.contact.id }} className="block text-brand-600 hover:underline">{o.contact.name}</Link>}
                {!o.company && !o.contact && t('orders.noCustomer')}
              </InfoRow>
              {o.source !== 'manual' && <InfoRow label={t('integrations.source')}>{t(`integrations.kind_${o.source}`)}{o.externalNumber && ` · #${o.externalNumber}`}</InfoRow>}
              {o.contract && <InfoRow label={t('contracts.contract')}>{contractTitle(o.contract)}</InfoRow>}
              {o.deal && <InfoRow label={t('orders.deal')}><Link to="/deals/$id" params={{ id: o.deal.id }} className="text-brand-600 hover:underline">{o.deal.title}</Link></InfoRow>}
              <InfoRow label={t('orders.warehouse')}>{o.warehouse.name}</InfoRow>
              {o.shipment && <InfoRow label={t('orders.shipped')}><Link to="/inventory/documents/$id" params={{ id: o.shipment.id }} className="text-brand-600 hover:underline">{t('orders.shipment', { n: o.shipment.number })}</Link></InfoRow>}
              {o.invoices.map((x) => (
                <InfoRow key={x.id} label={t('invoices.invoicesTab')}>
                  <Link to="/invoices/$id" params={{ id: x.id }} className="text-brand-600 hover:underline">{t('invoices.invoiceTitle', { n: x.number })}</Link> <InvoiceStatusBadge status={x.status} />
                </InfoRow>
              ))}
              {o.deliveryAddress && <InfoRow label={t('orders.deliveryAddress')}>{o.deliveryAddress}</InfoRow>}
              <InfoRow label={t('orders.owner')}>{o.ownerName ?? '—'}</InfoRow>
              <InfoRow label={t('orders.created')}>{dateTime.format(new Date(o.orderedAt))}{o.createdByName && ` · ${o.createdByName}`}</InfoRow>
            </dl>
            {o.comment && <p className="mt-3 whitespace-pre-wrap border-t border-slate-100 pt-3 text-sm text-slate-700">{o.comment}</p>}
          </Card>
          <Card className="p-5">
            <h2 className="mb-3 font-semibold text-slate-900">{t('orders.history')}</h2>
            <ol className="space-y-2 text-sm">
              {o.history.map((h, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-2">
                  <OrderStatusBadge status={h.to} />
                  <span className="text-xs text-slate-500">{dateTime.format(new Date(h.at))}{h.by && ` · ${h.by}`}</span>
                  {h.comment && <span className="w-full text-xs text-slate-600">{t('orders.canceledWhy', { r: h.comment })}</span>}
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <div className="space-y-6 lg:col-span-2">
          <Card className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t('orders.product')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('orders.qty')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('orders.price')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('orders.sum')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {o.items.map((i) => (
                  <tr key={i.id} className="align-top">
                    <td className="px-4 py-3">
                      <Link to="/products/$id" params={{ id: i.productId }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{i.name}</Link>
                      <div className="text-xs text-slate-500">
                        <span className="font-mono">{i.sku}</span>
                        {i.kind === 'service' && ` · ${t('orders.notStocked')}`}
                        {open && i.kind === 'goods' && i.onHand !== undefined && ` · ${t('catalog.stock')}: ${qty(i.onHand)}${i.reserved ? ` · ${t('orders.reserved')}: ${qty(i.reserved)}` : ''}`}
                        {i.qtyReturned > 0 && <span className="text-amber-700"> · {t('orders.returned')}: {qty(i.qtyReturned)}</span>}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">{qty(i.qty, i.unit)}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right text-slate-600">{money(i.unitPrice, o.currency)}{i.discountPct > 0 && <div className="text-xs text-emerald-700">−{i.discountPct}%</div>}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-slate-900">{money(i.lineTotal, o.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <dl className="ml-auto max-w-xs space-y-1 border-t border-slate-100 px-4 py-3 text-sm">
              {o.discountTotal > 0 && <div className="flex justify-between gap-6 text-slate-500"><dt>{t('orders.subtotal')}</dt><dd>{money(o.subtotal, o.currency)}</dd></div>}
              {o.discountTotal > 0 && <div className="flex justify-between gap-6 text-slate-500"><dt>{t('orders.discountTotal')}</dt><dd>−{money(o.discountTotal, o.currency)}</dd></div>}
              <div className="flex justify-between gap-6 text-base font-semibold text-slate-900"><dt>{t('orders.total')}</dt><dd>{money(o.total, o.currency)}</dd></div>
              {o.taxTotal > 0 && <div className="flex justify-between gap-6 text-xs text-slate-500"><dt>{t('orders.taxTotal')}</dt><dd>{money(o.taxTotal, o.currency)}</dd></div>}
              {o.returnedTotal > 0 && <div className="flex justify-between gap-6 text-amber-700"><dt>{t('orders.returnedTotal')}</dt><dd>{money(o.returnedTotal, o.currency)}</dd></div>}
            </dl>
          </Card>
          <DeliveryCard order={o} />
          {o.returns.length > 0 && (
            <Card className="p-5">
              <h2 className="mb-3 font-semibold text-slate-900">{t('orders.returns')}</h2>
              <ul className="divide-y divide-slate-100 text-sm">
                {o.returns.map((r) => (
                  <li key={r.id} className="py-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-medium text-slate-900">
                        {r.stockDocumentId ? <Link to="/inventory/documents/$id" params={{ id: r.stockDocumentId }} className="text-brand-600 hover:underline">{t('orders.returnNo', { n: r.number })}</Link> : t('orders.returnNo', { n: r.number })}
                      </span>
                      <span className="font-medium text-slate-900">{money(r.refundAmount, o.currency)}</span>
                    </div>
                    <div className="text-xs text-slate-500">
                      {dateTime.format(new Date(r.createdAt))}{r.by && ` · ${r.by}`}{r.reason && ` · ${r.reason}`}
                      {r.refunded > 0 && <span className="text-emerald-700"> · {t('invoices.refunded', { amount: money(r.refunded, o.currency) })}</span>}
                    </div>
                    {r.refunded < r.refundAmount && can('finance.payment.create') && (
                      <Button variant="ghost" size="sm" className="mt-1" onClick={() => setRefundFor(r)}><Banknote className="h-4 w-4" />{t('invoices.refund')}</Button>
                    )}
                    <ul className="mt-1 text-xs text-slate-600">
                      {r.items.map((x) => {
                        const it = o.items.find((i) => i.id === x.itemId);
                        return <li key={x.itemId}>{it?.name} — {qty(x.qty, it?.unit)}{!x.restock && it?.kind === 'goods' && ` · ${t('orders.restock')}: ✗`}{x.serials.length > 0 && ` · ${x.serials.join(', ')}`}</li>;
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
      {dialog === 'ship' && <ShipDialog order={o} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === 'return' && <ReturnDialog order={o} onClose={() => setDialog(null)} onDone={refresh} />}
      {refundFor && <PaymentDialog target={{ returnId: refundFor.id }} title={t('invoices.refundTitle', { n: refundFor.number })} due={Math.round((refundFor.refundAmount - refundFor.refunded) * 100) / 100}
        currency={o.currency} onClose={() => setRefundFor(null)} onDone={refresh} />}
      {dialog === 'cancel' && <CancelDialog order={o} onClose={() => setDialog(null)} onDone={refresh} />}
    </>
  );
}

function ShipDialog({ order: o, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const tracked = o.items.filter((i) => i.kind === 'goods' && i.tracking !== 'none');
  const [v, setV] = useState<Record<string, { serials: string; lotId: string }>>({});
  const stock = useQuery({
    queryKey: ['orders', 'ship-stock', o.id],
    queryFn: async () => Object.fromEntries(await Promise.all([...new Set(tracked.map((i) => i.productId))].map(async (p) => [p, await api.get<ProductStock>(`/products/${p}/stock`)] as const))),
  });
  const ship = useMutation({
    mutationFn: (override: boolean = false) => api.post(`/orders/${o.id}/ship`, {
      override,
      items: tracked.map((i) => ({ itemId: i.id, lotId: v[i.id]?.lotId || null, serials: i.tracking === 'serial' ? (v[i.id]?.serials ?? '').split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean) : undefined })),
    }),
    onSuccess: async () => { toast(t('common.saved')); onClose(); await onDone(); },
  });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  const set = (id: string, p: Partial<{ serials: string; lotId: string }>) => setV({ ...v, [id]: { serials: '', lotId: '', ...v[id], ...p } });
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()} title={t('orders.shipTitle')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button loading={ship.isPending} onClick={() => ship.mutate(false)}>{t('orders.ship')}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t('orders.shipHint', { wh: o.warehouse.name })}</p>
        {ship.error && (creditProblem(ship.error)
          ? <CreditAlert err={ship.error} currency={o.currency} onOverride={() => ship.mutate(true)} pending={ship.isPending} />
          : <Alert tone="error">{lineErrorText(t, ship.error)}</Alert>)}
        {stock.isPending ? <Spinner /> : tracked.map((i) => {
          const st = stock.data?.[i.productId];
          if (i.tracking === 'serial') {
            const inStock = (st?.serials ?? []).filter((x) => x.variantId === i.variantId && x.warehouseId === o.warehouse.id).map((x) => x.serial);
            return (
              <Field key={i.id} label={`${i.lineNo}. ${i.name} · ${t('orders.serials')} (${i.qty})`} hint={inStock.length ? inStock.slice(0, 20).join(', ') : undefined}>{(p) => (
                <Textarea {...p} rows={2} className="font-mono" value={v[i.id]?.serials ?? ''} placeholder={t('inventory.serialsHint')} onChange={(e) => set(i.id, { serials: e.target.value })} />
              )}</Field>
            );
          }
          const lots = (st?.lots ?? []).filter((x) => x.variantId === i.variantId && x.warehouseId === o.warehouse.id && x.onHand > 0);
          return (
            <Field key={i.id} label={`${i.lineNo}. ${i.name} · ${t('orders.lot')}`}>{(p) => (
              <Select {...p} value={v[i.id]?.lotId ?? ''} onChange={(e) => set(i.id, { lotId: e.target.value })}>
                <option value="">{t('inventory.lotAuto')}</option>
                {lots.map((l) => <option key={l.id} value={l.id}>{l.lotNumber}{l.expiresOn && ` · ${t('inventory.expires')} ${date.format(new Date(`${l.expiresOn}T00:00`))}`} · {l.onHand}</option>)}
              </Select>
            )}</Field>
          );
        })}
      </div>
    </Dialog>
  );
}

function ReturnDialog({ order: o, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const toast = useToast();
  const money = useMoney();
  const items = o.items.filter((i) => i.qtyShipped > i.qtyReturned);
  const [v, setV] = useState<Record<string, { qty: string; restock: boolean; serials: string }>>({});
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const num = (s: string) => { const n = Number(s.trim().replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : 0; };
  const chosen = items.filter((i) => num(v[i.id]?.qty ?? '') > 0);
  const refund = chosen.reduce((a, i) => a + (i.lineTotal * num(v[i.id]!.qty)) / i.qty, 0);
  const save = useMutation({
    mutationFn: () => api.post(`/orders/${o.id}/returns`, {
      reason: reason.trim() || null,
      items: chosen.map((i) => ({
        itemId: i.id, qty: v[i.id]!.qty.trim(), restock: v[i.id]!.restock,
        ...(i.tracking === 'serial' && { serials: v[i.id]!.serials.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean) }),
      })),
    }),
    onSuccess: async () => { toast(t('common.saved')); onClose(); await onDone(); },
    onError: (e) => setErr(lineErrorText(t, e)),
  });
  const set = (id: string, p: Partial<{ qty: string; restock: boolean; serials: string }>) => setV({ ...v, [id]: { qty: '', restock: true, serials: '', ...v[id], ...p } });
  return (
    <Dialog open wide onOpenChange={(x) => !x && onClose()} title={t('orders.returnTitle')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button loading={save.isPending} disabled={!chosen.length} onClick={() => { setErr(null); save.mutate(); }}>{t('orders.return')}</Button></>}>
      <div className="space-y-3">
        {err && <Alert tone="error">{err}</Alert>}
        {!items.length && <p className="text-sm text-slate-500">{t('orders.nothingToReturn')}</p>}
        {items.map((i) => (
          <div key={i.id} className="grid items-end gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-6">
            <div className="text-sm sm:col-span-3">
              <div className="font-medium text-slate-900">{i.lineNo}. {i.name}</div>
              <div className="text-xs text-slate-500">{t('orders.shipped')}: {i.qtyShipped} · {t('orders.returned')}: {i.qtyReturned}</div>
            </div>
            <Field label={`${t('orders.returnQty')}, ${i.unit}`}>{(p) => <Input {...p} inputMode="decimal" value={v[i.id]?.qty ?? ''} placeholder="0" onChange={(e) => set(i.id, { qty: e.target.value })} />}</Field>
            <div className="pb-2 sm:col-span-2">{i.kind === 'goods' && <Checkbox label={t('orders.restock')} checked={v[i.id]?.restock ?? true} onChange={(e) => set(i.id, { restock: e.target.checked })} />}</div>
            {i.tracking === 'serial' && num(v[i.id]?.qty ?? '') > 0 && (
              <div className="sm:col-span-6"><Field label={t('orders.serials')} hint={t('inventory.serialsHint')}>{(p) => <Textarea {...p} rows={2} className="font-mono" value={v[i.id]?.serials ?? ''} onChange={(e) => set(i.id, { serials: e.target.value })} />}</Field></div>
            )}
          </div>
        ))}
        <Field label={t('orders.reason')} optional={t('common.optional')}>{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        {chosen.length > 0 && <p className="text-right text-sm text-slate-700">{t('orders.refund')}: <b>{money(Math.round(refund * 100) / 100, o.currency)}</b></p>}
      </div>
    </Dialog>
  );
}

function CancelDialog({ order: o, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const cancel = useMutation({
    mutationFn: () => api.post(`/orders/${o.id}/cancel`, { reason: reason.trim() || null }),
    onSuccess: async () => { toast(t('common.saved')); onClose(); await onDone(); },
  });
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()} title={t('orders.cancel')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.back')}</Button><Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>{t('orders.cancel')}</Button></>}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">{t('orders.cancelConfirm')}</p>
        {cancel.error && <Alert tone="error">{errorMessage(t, cancel.error)}</Alert>}
        <Field label={t('orders.cancelReason')} optional={t('common.optional')}>{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}
