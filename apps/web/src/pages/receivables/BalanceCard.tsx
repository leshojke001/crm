import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Ban } from 'lucide-react';
import { Alert, Card, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Aging, CompanyBalance } from '@/lib/types';
import { useMoney } from '../deals/common';
import { StatementLink } from '../contracts/common';

export const AGING_KEYS: (keyof Aging)[] = ['notDue', 'd1_30', 'd31_60', 'd61_90', 'd90plus'];

/** Settlements with one company: debt, overdue by age, credit limit and what is left of it. */
export function BalanceCard({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const money = useMoney();
  const q = useQuery({ queryKey: ['companies', 'balance', companyId], queryFn: () => api.get<CompanyBalance>(`/companies/${companyId}/balance`), enabled: can('finance.invoice.read') });
  if (!can('finance.invoice.read')) return null;
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t('credit.title')}</h2>
        <StatementLink companyId={companyId} />
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : (() => {
        const b = q.data;
        const m = (n: number) => money(n, b.currency);
        return (
          <div className="space-y-3 text-sm">
            {b.isBlocked && <Alert tone="error"><Ban className="mr-1 inline h-4 w-4" />{t('credit.blocked')}{b.blockReason ? `: ${b.blockReason}` : ''}</Alert>}
            <dl className="grid grid-cols-2 gap-3">
              <div><dt className="text-slate-500">{b.balance < 0 ? t('credit.prepaid') : t('credit.debt')}</dt><dd className="text-lg font-semibold text-slate-900">{m(Math.abs(b.balance))}</dd></div>
              <div><dt className="text-slate-500">{t('credit.overdue')}</dt><dd className={`text-lg font-semibold ${b.overdue > 0 ? 'text-red-700' : 'text-slate-900'}`}>{m(b.overdue)}</dd></div>
              {b.creditLimit !== null && <div><dt className="text-slate-500">{t('credit.limit')}</dt><dd className="font-medium">{m(b.creditLimit)}</dd></div>}
              {b.available !== null && <div><dt className="text-slate-500">{t('credit.available')}</dt><dd className={`font-medium ${b.available < 0 ? 'text-red-700' : ''}`}>{m(b.available)}</dd></div>}
              {b.openOrders > 0 && <div className="col-span-2"><dt className="text-slate-500">{t('credit.openOrders')}</dt><dd className="font-medium">{m(b.openOrders)}</dd></div>}
            </dl>
            {b.overdue > 0 && (
              <dl className="grid grid-cols-4 gap-2 border-t border-slate-100 pt-3 text-xs">
                {AGING_KEYS.slice(1).map((k) => <div key={k}><dt className="text-slate-500">{t(`credit.aging_${k}`)}</dt><dd className="font-medium tabular-nums text-slate-900">{m(b.aging[k])}</dd></div>)}
              </dl>
            )}
            <p className="text-xs text-slate-500">
              {[t('credit.terms', { n: b.paymentTermsDays }), b.contract && t('credit.byContract', { number: b.contract.number }), b.blockOnOverdue && t('credit.blockOnOverdueShort')].filter(Boolean).join(' · ')}
            </p>
          </div>
        );
      })()}
    </Card>
  );
}
