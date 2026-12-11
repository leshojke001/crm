import { useTranslation } from 'react-i18next';
import { FEATURE_CODES, type Feature } from '@crm/shared';
import { Check, Minus } from 'lucide-react';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import type { Plan, Subscription } from '@/lib/types';

/** "499 ₴ / міс" or "Безкоштовно". */
export function PlanPrice({ plan, className }: { plan: Plan; className?: string }) {
  const { t } = useTranslation();
  const money = useMoney(plan.currency);
  if (!plan.priceMonth && !plan.priceYear) return <span className={className}>{t('billing.free')}</span>;
  return (
    <span className={className}>
      {t('billing.perMonth', { price: money(plan.priceMonth) })}
      {plan.priceYear != null && <span className="ml-2 text-sm font-normal text-slate-500">{t('billing.perYear', { price: money(plan.priceYear) })}</span>}
    </span>
  );
}

/** Every paid feature with a check or a dash. */
export function FeatureList({ features, className }: { features: Feature[]; className?: string }) {
  const { t } = useTranslation();
  return (
    <ul className={cn('grid gap-1.5 text-sm sm:grid-cols-2', className)}>
      {FEATURE_CODES.map((code) => {
        const on = features.includes(code);
        return (
          <li key={code} className={cn('flex items-center gap-2', on ? 'text-slate-800' : 'text-slate-400')} data-feature={code} data-on={on}>
            {on ? <Check className="h-4 w-4 shrink-0 text-emerald-600" /> : <Minus className="h-4 w-4 shrink-0" />}
            {t(`billing.feature_${code}`)}
          </li>
        );
      })}
    </ul>
  );
}

export function SubscriptionBadge({ status }: { status: Subscription['status'] }) {
  const { t } = useTranslation();
  const tone = status === 'active' ? 'green' : status === 'trial' ? 'brand' : status === 'past_due' ? 'amber' : 'gray';
  return <Badge tone={tone}>{t(`billing.status_${status}`)}</Badge>;
}

export function useDate() {
  const { i18n } = useTranslation();
  const fmt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  return (iso: string) => fmt.format(new Date(`${iso.slice(0, 10)}T00:00:00`));
}

/** Amounts with kopecks only when there are any. */
export function useMoney(currency: string) {
  const { i18n } = useTranslation();
  const fmt = new Intl.NumberFormat(i18n.language, { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return (n: number) => fmt.format(n);
}

export function InvoiceStatusBadge({ status }: { status: 'issued' | 'paid' | 'canceled' }) {
  const { t } = useTranslation();
  return <Badge tone={status === 'paid' ? 'green' : status === 'issued' ? 'amber' : 'gray'}>{t(`billing.invoice_${status}`)}</Badge>;
}

/** "Старт · 1 січ. – 31 січ." for a subscription, "Поповнення балансу" for a top-up. */
export function InvoiceSubject({ invoice: i }: { invoice: import('@/lib/types').BillingInvoice }) {
  const { t } = useTranslation();
  const date = useDate();
  if (i.kind === 'topup') return <>{t('billing.topupSubject')}</>;
  return <>{i.planName}<div className="text-xs text-slate-500">{date(i.periodFrom!)} – {date(i.periodTo!)}</div></>;
}
