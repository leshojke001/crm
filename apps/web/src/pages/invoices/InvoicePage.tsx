import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Ban, Banknote, Pencil, Printer, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert, Card, Spinner } from '@/components/ui/misc';
import { OnlinePaymentsCard } from '../payments/OnlinePaymentsCard';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Invoice } from '@/lib/types';
import { useQty } from '../catalog/common';
import { useContractTitle } from '../contracts/common';
import { useMoney } from '../deals/common';
import { InvoiceStatusBadge, PaymentDialog } from './common';

export function InvoicePage() {
  const { t, i18n } = useTranslation();
  const contractTitle = useContractTitle();
  const { id } = useParams({ strict: false }) as { id: string };
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const money = useMoney();
  const qty = useQty();
  const q = useQuery({ queryKey: ['invoices', 'card', id], queryFn: () => api.get<Invoice>(`/invoices/${id}`) });
  const [dialog, setDialog] = useState<'pay' | 'void' | null>(null);
  const [delPayment, setDelPayment] = useState<{ id: string; amount: number } | null>(null);
  const refresh = () => Promise.all(['invoices', 'orders', 'payments'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const del = useMutation({
    mutationFn: (pid: string) => api.delete(`/payments/${pid}`),
    onSuccess: async () => { setDelPayment(null); toast(t('common.saved')); await refresh(); },
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const inv = q.data;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' });
  const short = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const d = (x: string, f = date) => f.format(new Date(`${x}T00:00`));
  const m = (n: number) => money(n, inv.currency);
  const active = inv.status !== 'void';
  const hasDiscount = inv.items.some((i) => i.discountPct > 0);

  return (
    <>
      <div className="mb-6 print:hidden">
        <Link to="/invoices" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('invoices.back')}</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <InvoiceStatusBadge status={inv.status} overdue={inv.overdue} />
            {active && inv.balance > 0 && <span className="text-sm text-slate-600">{t('invoices.balance')}: <b className="text-slate-900">{m(inv.balance)}</b></span>}
            {inv.order && <Link to="/orders/$id" params={{ id: inv.order.id }} className="text-sm text-brand-600 hover:underline">{t('inventory.orderRef', { n: inv.order.number })}</Link>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" />{t('invoices.print')}</Button>
            {active && inv.balance > 0 && can('finance.payment.create') && <Button onClick={() => setDialog('pay')}><Banknote className="h-4 w-4" />{t('invoices.pay')}</Button>}
            {active && can('finance.invoice.manage') && <Button variant="secondary" onClick={() => void navigate({ to: '/invoices/$id/edit', params: { id } })}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>}
            {active && inv.amountPaid === 0 && can('finance.invoice.manage') && <Button variant="danger-ghost" onClick={() => setDialog('void')}><Ban className="h-4 w-4" />{t('invoices.void')}</Button>}
          </div>
        </div>
        {inv.status === 'void' && <Alert tone="warning" className="mt-4">{t('invoices.voided', { r: inv.voidReason ?? '—' })}</Alert>}
        {!inv.seller && <Alert tone="info" className="mt-4">{t('invoices.noSeller')}</Alert>}
      </div>

      {/* the document: printed as is */}
      <Card className="p-6 sm:p-8 print:border-0 print:p-0 print:shadow-none">
        <h1 className="text-xl font-semibold text-slate-900">{t('invoices.invoiceTitle', { n: inv.number })} · {d(inv.issueDate)}</h1>
        <div className="mt-6 grid gap-6 text-sm sm:grid-cols-2 print:grid-cols-2">
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-500">{t('invoices.seller')}</div>
            {inv.seller ? (
              <div className="mt-1 space-y-0.5 text-slate-800">
                <div className="font-semibold">{inv.seller.name}</div>
                {inv.seller.taxId && <div>{t('invoices.taxId')}: {inv.seller.taxId}</div>}
                {inv.seller.vatPayer && inv.seller.vatNumber && <div>{t('invoices.vatNumber')}: {inv.seller.vatNumber}</div>}
                {inv.seller.iban && <div>{t('invoices.iban')}: <span className="font-mono">{inv.seller.iban}</span></div>}
                {inv.seller.bankName && <div>{t('invoices.bank')}: {inv.seller.bankName}</div>}
                {inv.seller.address && <div>{t('invoices.address')}: {inv.seller.address}</div>}
              </div>
            ) : <div className="mt-1 text-slate-400">—</div>}
          </div>
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-500">{t('invoices.customer')}</div>
            <div className="mt-1 space-y-0.5 text-slate-800">
              {inv.buyer ? (
                <>
                  <div className="font-semibold">{inv.buyer.name}</div>
                  {inv.buyer.taxId && <div>{t('invoices.taxId')}: {inv.buyer.taxId}</div>}
                  {inv.buyer.address && <div>{t('invoices.address')}: {inv.buyer.address}</div>}
                  {inv.buyer.phone && <div>{inv.buyer.phone}</div>}
                </>
              ) : <div className="font-semibold">{inv.contact?.name ?? '—'}</div>}
            </div>
          </div>
        </div>
        {inv.contract && <p className="mt-4 text-sm text-slate-700">{t('contracts.basis', { contract: contractTitle(inv.contract) })}</p>}
        <table className="mt-6 w-full text-left text-sm">
          <thead className="border-y border-slate-300 text-xs text-slate-600">
            <tr>
              <th className="py-2 pr-2 font-medium">№</th>
              <th className="py-2 pr-2 font-medium">{t('invoices.description')}</th>
              <th className="py-2 pr-2 font-medium">{t('invoices.unit')}</th>
              <th className="py-2 pr-2 text-right font-medium">{t('invoices.qty')}</th>
              <th className="py-2 pr-2 text-right font-medium">{t('invoices.price')}</th>
              {hasDiscount && <th className="py-2 pr-2 text-right font-medium">{t('invoices.discount')}</th>}
              <th className="py-2 text-right font-medium">{t('invoices.sum')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {inv.items.map((i) => (
              <tr key={i.id}>
                <td className="py-2 pr-2 text-slate-500">{i.lineNo}</td>
                <td className="py-2 pr-2 text-slate-900">{i.description}</td>
                <td className="py-2 pr-2 text-slate-600">{i.unit}</td>
                <td className="whitespace-nowrap py-2 pr-2 text-right">{qty(i.qty)}</td>
                <td className="whitespace-nowrap py-2 pr-2 text-right">{m(i.unitPrice)}</td>
                {hasDiscount && <td className="py-2 pr-2 text-right">{i.discountPct ? `${i.discountPct}%` : ''}</td>}
                <td className="whitespace-nowrap py-2 text-right font-medium">{m(i.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="ml-auto mt-4 max-w-xs space-y-1 text-sm">
          {inv.discountTotal > 0 && <div className="flex justify-between gap-6 text-slate-600"><dt>{t('invoices.subtotal')}</dt><dd>{m(inv.subtotal)}</dd></div>}
          {inv.discountTotal > 0 && <div className="flex justify-between gap-6 text-slate-600"><dt>{t('invoices.discountTotal')}</dt><dd>−{m(inv.discountTotal)}</dd></div>}
          <div className="flex justify-between gap-6 text-base font-semibold text-slate-900"><dt>{t('orders.total')}</dt><dd>{m(inv.total)}</dd></div>
          <div className="flex justify-between gap-6 text-slate-600"><dt>{inv.taxTotal > 0 ? t('invoices.taxTotal') : t('invoices.withoutVat')}</dt><dd>{inv.taxTotal > 0 ? m(inv.taxTotal) : ''}</dd></div>
        </dl>
        <div className="mt-6 space-y-1 border-t border-slate-200 pt-4 text-sm text-slate-700">
          {inv.dueDate && <p>{t('invoices.dueDate')}: <b>{d(inv.dueDate)}</b></p>}
          {inv.comment && <p className="whitespace-pre-wrap">{inv.comment}</p>}
          <p className="pt-6">{t('invoices.signature')}: ____________________ {inv.createdByName}</p>
        </div>
      </Card>

      <Card className="mt-6 p-5 print:hidden">
        <h2 className="mb-3 font-semibold text-slate-900">{t('invoices.payments')}</h2>
        {!inv.payments.length ? <p className="text-sm text-slate-400">{t('invoices.noPayments')}</p> : (
          <ul className="divide-y divide-slate-100 text-sm">
            {inv.payments.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-slate-900">{d(p.paidOn, short)} · {t(`invoices.method_${p.method}`)}{p.reference && ` · ${p.reference}`}</div>
                  {p.by && <div className="text-xs text-slate-500">{p.by}</div>}
                </div>
                <span className="font-medium text-emerald-700">{m(p.amount)}</span>
                {can('finance.payment.delete') && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDelPayment(p)}><Trash2 className="h-4 w-4" /></Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {can('finance.invoice.read') && <OnlinePaymentsCard invoiceId={inv.id} balance={inv.balance} active={active} currency={inv.currency} />}

      {dialog === 'pay' && <PaymentDialog target={{ invoiceId: inv.id }} title={t('invoices.payTitle', { n: inv.number })} due={inv.balance} currency={inv.currency} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === 'void' && <VoidDialog id={inv.id} onClose={() => setDialog(null)} onDone={refresh} />}
      <ConfirmDialog open={!!delPayment} onOpenChange={(o) => { if (!o) { setDelPayment(null); del.reset(); } }} title={delPayment ? t('invoices.deletePayment', { amount: m(delPayment.amount) }) : ''}
        confirmLabel={t('common.delete')} loading={del.isPending} error={del.error ? errorMessage(t, del.error) : undefined} onConfirm={() => delPayment && del.mutate(delPayment.id)} />
    </>
  );
}

function VoidDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => api.post(`/invoices/${id}/void`, { reason: reason.trim() || null }), onSuccess: async () => { onClose(); await onDone(); } });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('invoices.voidTitle')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.back')}</Button><Button variant="danger" loading={m.isPending} onClick={() => m.mutate()}>{t('invoices.void')}</Button></>}>
      {m.error && <Alert tone="error" className="mb-3">{errorMessage(t, m.error)}</Alert>}
      <Field label={t('invoices.voidReason')} optional={t('common.optional')}>{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
    </Dialog>
  );
}
