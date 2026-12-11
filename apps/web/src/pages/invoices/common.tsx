import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createPaymentSchema, PAYMENT_METHODS } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { InvoiceStatus } from '@/lib/types';
import { useForm } from '@/lib/use-form';

const TONES: Record<InvoiceStatus, 'gray' | 'amber' | 'green' | 'red'> = { issued: 'gray', partially_paid: 'amber', paid: 'green', void: 'red' };

export function InvoiceStatusBadge({ status, overdue }: { status: InvoiceStatus; overdue?: boolean }) {
  const { t } = useTranslation();
  return <>{overdue ? <Badge tone="red">{t('invoices.overdue')}</Badge> : <Badge tone={TONES[status]}>{t(`invoices.status_${status}`)}</Badge>}</>;
}

export const todayIso = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };

/** Records a payment on an invoice (money in) or a refund on a customer return (money out). */
export function PaymentDialog({ target, title, due, currency, onClose, onDone }: {
  target: { invoiceId: string } | { returnId: string }; title: string; due: number; currency: string; onClose: () => void; onDone: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [v, setV] = useState({ method: 'bank_transfer', amount: String(due), paidOn: todayIso(), reference: '' });
  const form = useForm(createPaymentSchema, async (d) => {
    await api.post('/payments', d);
    toast(t('common.saved'));
    onClose();
    await onDone();
  });
  const err = form.error;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={title}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="payment-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="payment-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({
        ...target, method: v.method, amount: v.amount, paidOn: v.paidOn || undefined, reference: v.reference.trim() || null,
      }, e)}>
        {err && <Alert tone="error">{err}</Alert>}
        <Field label={`${t('invoices.amount')}, ${currency}`} hint={`${t('invoices.unpaidOf')}: ${due}`} error={form.fields.amount}>{(p) => <Input {...p} inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} autoFocus />}</Field>
        <Field label={t('invoices.method')}>{(p) => <Select {...p} value={v.method} onChange={(e) => setV({ ...v, method: e.target.value })}>
          {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{t(`invoices.method_${m}`)}</option>)}</Select>}</Field>
        <Field label={t('invoices.paidOn')} error={form.fields.paidOn}>{(p) => <Input {...p} type="date" value={v.paidOn} max={todayIso()} onChange={(e) => setV({ ...v, paidOn: e.target.value })} />}</Field>
        <Field label={t('invoices.reference')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} />}</Field>
      </form>
    </Dialog>
  );
}

