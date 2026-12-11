import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Card, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { BillingInvoice } from '@/lib/types';
import { InvoiceStatusBadge, useDate, useMoney } from './common';

/** A subscription invoice as a printable document (bank transfer to the platform owner). */
export function InvoiceDocument({ admin = false }: { admin?: boolean }) {
  const { t } = useTranslation();
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useQuery({ queryKey: ['billing-invoice', id], queryFn: () => api.get<BillingInvoice>(`${admin ? '/platform' : '/billing'}/invoices/${id}`) });
  const date = useDate();
  const money = useMoney(q.data?.currency ?? 'UAH');
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const inv = q.data;
  const s = inv.seller ?? { name: '', code: '', iban: '', bank: '', address: '', details: '' };
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link to={admin ? '/platform' : '/billing'} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{admin ? t('platform.title') : t('billing.title')}</Link>
        <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" />{t('billing.print')}</Button>
      </div>
      <Card className="mx-auto max-w-3xl p-8 print:border-0 print:shadow-none" data-testid="billing-invoice">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">{t('billing.invoiceNo', { number: inv.number })}</h1>
            <p className="text-sm text-slate-600">{t('billing.issuedOn', { date: date(inv.issuedOn) })}</p>
          </div>
          <InvoiceStatusBadge status={inv.status} />
        </div>
        {!s.name && <Alert tone="warning" className="mt-4 print:hidden">{t('billing.noSeller')}</Alert>}
        <dl className="mt-6 grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs uppercase text-slate-500">{t('billing.seller')}</dt>
            <dd className="mt-1 space-y-0.5 text-slate-800">
              <div className="font-medium">{s.name || '—'}</div>
              {s.code && <div>{t('billing.sellerCode', { code: s.code })}</div>}
              {s.iban && <div className="font-mono">IBAN {s.iban}</div>}
              {s.bank && <div>{s.bank}</div>}
              {s.address && <div>{s.address}</div>}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-slate-500">{t('billing.buyer')}</dt>
            <dd className="mt-1 font-medium text-slate-800">{inv.organization}</dd>
          </div>
        </dl>
        <table className="mt-6 w-full text-left text-sm">
          <thead className="border-b border-slate-300 text-xs uppercase text-slate-500">
            <tr><th className="py-2">{t('billing.service')}</th><th className="py-2 text-right">{t('billing.amount')}</th></tr>
          </thead>
          <tbody>
            <tr className="border-b border-slate-200">
              <td className="py-3">{inv.kind === 'topup' ? t('billing.topupLine') : t('billing.serviceLine', { plan: inv.planName, from: date(inv.periodFrom!), to: date(inv.periodTo!) })}</td>
              <td className="py-3 text-right tabular-nums">{money(inv.amount)}</td>
            </tr>
          </tbody>
          <tfoot><tr><td className="pt-3 text-right font-semibold">{t('billing.total')}</td><td className="pt-3 text-right font-semibold tabular-nums">{money(inv.amount)}</td></tr></tfoot>
        </table>
        {s.details && <p className="mt-4 whitespace-pre-line text-sm text-slate-700">{s.details}</p>}
        <p className="mt-4 text-sm text-slate-700">{t('billing.payBy', { date: date(inv.dueOn), number: inv.number })}</p>
        {inv.paidOn && <p className="mt-2 text-sm font-medium text-emerald-700">{t('billing.paidOn', { date: date(inv.paidOn) })}</p>}
      </Card>
    </>
  );
}
