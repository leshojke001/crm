import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Copy, ExternalLink, Link2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useMoney } from '../deals/common';
import { useSession } from '@/lib/session';
import type { OnlinePayment } from '@/lib/types';

const tone = { created: 'gray', processing: 'amber', success: 'green', failure: 'red', reversed: 'red', expired: 'gray' } as const;

/** Payment links of an invoice (LiqPay / Monobank) and what happened to them. */
export function OnlinePaymentsCard({ invoiceId, balance, active, currency }: { invoiceId: string; balance: number; active: boolean; currency: string }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const money = useMoney();
  const providers = useQuery({ queryKey: ['payment-providers', 'available'], queryFn: () => api.get<{ kind: 'liqpay' | 'monobank'; isTest: boolean }[]>('/payment-providers/available') });
  const list = useQuery({ queryKey: ['invoices', invoiceId, 'online-payments'], queryFn: () => api.get<OnlinePayment[]>(`/invoices/${invoiceId}/online-payments`) });
  const [copied, setCopied] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (provider: string) => api.post<OnlinePayment>(`/invoices/${invoiceId}/online-payments`, { provider }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['invoices', invoiceId, 'online-payments'] }),
  });
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const available = providers.data ?? [];
  if (!available.length && !list.data?.length) return null;
  const canCreate = active && balance > 0 && can('finance.invoice.manage');
  const copy = (o: OnlinePayment) => o.url && void navigator.clipboard.writeText(o.url).then(() => setCopied(o.id));
  return (
    <Card className="mt-6 p-5 print:hidden">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t('payments.title')}</h2>
        {canCreate && (
          <div className="flex flex-wrap gap-2">
            {available.map((p) => (
              <Button key={p.kind} variant="secondary" size="sm" onClick={() => create.mutate(p.kind)} loading={create.isPending && create.variables === p.kind}>
                <Link2 className="h-4 w-4" />{t('payments.linkVia', { provider: t(`payments.kind_${p.kind}`) })}{p.isTest && ` (${t('payments.test')})`}
              </Button>
            ))}
          </div>
        )}
      </div>
      {create.isError && <Alert tone="error" className="mb-3">{errorMessage(t, create.error)}</Alert>}
      {!list.data?.length ? <p className="text-sm text-slate-400">{t('payments.none')}</p> : (
        <ul className="divide-y divide-slate-100 text-sm">
          {list.data.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-3 py-2">
              <Badge tone={tone[o.status]}>{t(`payments.status_${o.status}`)}</Badge>
              <span className="text-slate-900">{t(`payments.kind_${o.kind}`)} · {money(o.amount, currency)}</span>
              <span className="text-xs text-slate-500">{when.format(new Date(o.createdAt))}</span>
              {o.error && <span className="text-xs text-red-600">{t(`errors.${o.error}`, { defaultValue: t('payments.notRecorded') })}</span>}
              {o.url && (o.status === 'created' || o.status === 'processing') && (
                <span className="ml-auto flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => copy(o)}><Copy className="h-4 w-4" />{copied === o.id ? t('integrations.copied') : t('payments.copyLink')}</Button>
                  <a href={o.url} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm text-brand-600 hover:bg-brand-50"><ExternalLink className="h-4 w-4" />{t('payments.open')}</a>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-slate-500">{t('payments.hint')}</p>
    </Card>
  );
}
