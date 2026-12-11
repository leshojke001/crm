import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { Alert, Card, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Statement } from '@/lib/types';

/** Act of reconciliation (акт звірки взаєморозрахунків) with one company for a period; printable. */
export function StatementPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams({ strict: false }) as { id: string };
  const [period, setPeriod] = useState({ from: '', to: '' });
  const q = useQuery({
    queryKey: ['companies', 'statement', id, period],
    queryFn: () => api.get<Statement>(`/companies/${id}/statement?${new URLSearchParams(Object.entries(period).filter(([, v]) => v)).toString()}`),
    placeholderData: (p) => p,
  });
  const num = new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  const d = (s: string) => date.format(new Date(`${s}T00:00:00`));
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const s = q.data;
  const doc = (l: Statement['lines'][number]) =>
    l.kind === 'invoice' ? t('credit.line_invoice', { n: l.number }) : l.kind === 'payment' ? t('credit.line_payment', { n: l.number, ref: l.ref ? `, ${l.ref}` : '' })
      : l.kind === 'refund' ? t('credit.line_refund', { n: l.number }) : t('credit.line_return', { n: l.number, order: l.ref });
  const owes = s.closing > 0 ? t('credit.closingOwes', { buyer: s.company.name, seller: s.seller?.name ?? t('credit.we'), amount: num.format(s.closing), currency: s.currency })
    : s.closing < 0 ? t('credit.closingOwes', { buyer: s.seller?.name ?? t('credit.we'), seller: s.company.name, amount: num.format(-s.closing), currency: s.currency })
      : t('credit.closingZero');

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 print:hidden">
        <Link to="/clients/companies/$id" params={{ id }} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{s.company.name}</Link>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm text-slate-600">{t('credit.from')}<Input type="date" className="mt-1 w-40" value={period.from || s.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></label>
          <label className="text-sm text-slate-600">{t('credit.to')}<Input type="date" className="mt-1 w-40" value={period.to || s.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></label>
          <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" />{t('invoices.print')}</Button>
        </div>
      </div>
      <Card className="p-8 print:border-0 print:p-0 print:shadow-none">
        <h1 className="text-center text-xl font-semibold text-slate-900">{t('credit.statementTitle')}</h1>
        <p className="mb-6 mt-1 text-center text-sm text-slate-600">
          {t('credit.statementSubtitle', { from: d(s.from), to: d(s.to), seller: s.seller?.name ?? t('credit.we'), buyer: s.company.name })}
        </p>
        <table className="w-full border-collapse text-sm tabular-nums">
          <thead>
            <tr className="border-y border-slate-300 text-left text-xs text-slate-600">
              <th className="py-2 pr-2 font-medium">{t('credit.date')}</th><th className="py-2 pr-2 font-medium">{t('credit.document')}</th>
              <th className="py-2 pr-2 text-right font-medium">{t('credit.debit')}</th><th className="py-2 text-right font-medium">{t('credit.credit')}</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-slate-200 font-medium"><td className="py-2" colSpan={2}>{t('credit.opening', { date: d(s.from) })}</td>
              <td className="py-2 pr-2 text-right">{s.opening >= 0 ? num.format(s.opening) : ''}</td><td className="py-2 text-right">{s.opening < 0 ? num.format(-s.opening) : ''}</td></tr>
            {s.lines.map((l) => (
              <tr key={`${l.kind}-${l.id}`} className="border-b border-slate-100">
                <td className="py-1.5 pr-2">{d(l.date)}</td><td className="py-1.5 pr-2">{doc(l)}</td>
                <td className="py-1.5 pr-2 text-right">{l.debit ? num.format(l.debit) : ''}</td><td className="py-1.5 text-right">{l.credit ? num.format(l.credit) : ''}</td>
              </tr>
            ))}
            <tr className="border-b border-slate-200 font-medium"><td className="py-2" colSpan={2}>{t('credit.turnover')}</td>
              <td className="py-2 pr-2 text-right">{num.format(s.debit)}</td><td className="py-2 text-right">{num.format(s.credit)}</td></tr>
            <tr className="border-b border-slate-300 font-semibold"><td className="py-2" colSpan={2}>{t('credit.closing', { date: d(s.to) })}</td>
              <td className="py-2 pr-2 text-right">{s.closing >= 0 ? num.format(s.closing) : ''}</td><td className="py-2 text-right">{s.closing < 0 ? num.format(-s.closing) : ''}</td></tr>
          </tbody>
        </table>
        <p className="mt-4 text-sm text-slate-800">{owes}</p>
        <p className="mt-1 text-xs text-slate-500">{t('credit.currencyNote', { currency: s.currency })}</p>
        <div className="mt-10 grid grid-cols-2 gap-10 text-sm">
          {[{ title: s.seller?.name ?? t('credit.we'), sub: s.seller?.taxId, who: s.seller?.directorName }, { title: s.company.name, sub: s.company.taxId, who: null }].map((p, i) => (
            <div key={i}>
              <div className="font-medium text-slate-900">{p.title}</div>
              {p.sub && <div className="text-xs text-slate-500">{t('credit.taxId', { id: p.sub })}</div>}
              <div className="mt-8 border-b border-slate-400" />
              <div className="mt-1 text-xs text-slate-500">{p.who ?? t('credit.signature')}</div>
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}
