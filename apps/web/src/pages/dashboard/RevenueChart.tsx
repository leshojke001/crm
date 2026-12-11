import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Dashboard } from '@/lib/types';

type Sales = NonNullable<Dashboard['sales']>;

/** Clean axis maximum and step: 1, 2 or 5 × 10^n. */
export function niceScale(max: number, ticks = 4) {
  if (max <= 0) return { max: 1, step: 1 };
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  return { max: Math.ceil(max / step) * step, step };
}

const parse = (d: string) => { const [y, m, day] = d.split('-').map(Number); return new Date(y!, m! - 1, day); };

export function useBucketLabel(bucket: Sales['bucket']) {
  const { i18n } = useTranslation();
  const short = new Intl.DateTimeFormat(i18n.language, bucket === 'month' ? { month: 'short' } : { day: 'numeric', month: 'short' });
  const long = new Intl.DateTimeFormat(i18n.language, bucket === 'month' ? { month: 'long', year: 'numeric' } : { day: 'numeric', month: 'long', year: 'numeric' });
  return { short: (d: string) => short.format(parse(d)), long: (d: string) => long.format(parse(d)) };
}

/**
 * Revenue by day / week / month: one series, so no legend; columns from one baseline,
 * hover or keyboard focus shows the value, and the same numbers are available as a table.
 */
export function RevenueChart({ sales, money }: { sales: Pick<Sales, 'bucket' | 'series'>; money: (n: number) => string }) {
  const { t, i18n } = useTranslation();
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const label = useBucketLabel(sales.bucket);
  const compact = new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 });
  const full = new Intl.NumberFormat(i18n.language);
  const data = sales.series;
  const { max, step } = niceScale(Math.max(...data.map((d) => d.revenue), 0));
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  const tick = (v: number) => (max >= 10_000 ? compact.format(v) : full.format(v));
  // label about six buckets along the axis, always the first and the last
  const every = Math.max(1, Math.ceil(data.length / 6));
  const showLabel = (i: number) => i === data.length - 1 || (i % every === 0 && data.length - 1 - i >= every / 2);
  const bucketTitle = (d: string) => (sales.bucket === 'week' ? t('dashboard.weekOf', { date: label.long(d) }) : label.long(d));

  return (
    <div>
      <div className="mb-2 flex justify-end">
        <button type="button" className="text-xs font-medium text-brand-600 hover:underline" onClick={() => setTable((v) => !v)}>
          {table ? t('dashboard.showChart') : t('dashboard.showTable')}
        </button>
      </div>
      {table ? (
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 font-medium">{t('dashboard.periodCol')}</th><th className="py-1 text-right font-medium">{t('dashboard.revenue')}</th><th className="py-1 text-right font-medium">{t('dashboard.orders')}</th></tr></thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.bucket} className="border-t border-slate-100"><td className="py-1">{bucketTitle(d.bucket)}</td><td className="py-1 text-right">{money(d.revenue)}</td><td className="py-1 text-right">{d.orders}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex gap-2" role="img" aria-label={t('dashboard.revenueChart')}>
          <div className="relative h-48 w-12 shrink-0 text-right text-[11px] tabular-nums text-slate-500" aria-hidden>
            {ticks.map((v) => <span key={v} className="absolute right-0 -translate-y-1/2" style={{ bottom: `${(v / max) * 100}%` }}>{tick(v)}</span>)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative h-48">
              {ticks.map((v) => <div key={v} className="absolute inset-x-0 border-t border-slate-100" style={{ bottom: `${(v / max) * 100}%` }} aria-hidden />)}
              <div className="absolute inset-0 flex items-end gap-[2px]">
                {data.map((d, i) => (
                  <div
                    key={d.bucket}
                    tabIndex={0}
                    aria-label={`${bucketTitle(d.bucket)}: ${money(d.revenue)}, ${t('dashboard.ordersCount', { count: d.orders })}`}
                    className="group relative flex h-full flex-1 items-end justify-center outline-none"
                    onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                  >
                    <div
                      className={`w-full max-w-6 rounded-t ${hover === i ? 'bg-brand-500' : 'bg-brand-600'}`}
                      style={{ height: d.revenue > 0 ? `max(2px, ${(d.revenue / max) * 100}%)` : 0 }}
                    />
                    {hover === i && (
                      <div className={`pointer-events-none absolute bottom-full z-10 mb-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-lg ${i < data.length / 2 ? 'left-0' : 'right-0'}`}>
                        <div className="font-semibold text-slate-900">{money(d.revenue)}</div>
                        <div className="text-slate-500">{bucketTitle(d.bucket)} · {t('dashboard.ordersCount', { count: d.orders })}</div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-1 flex gap-[2px] text-[11px] text-slate-500" aria-hidden>
              {data.map((d, i) => <div key={d.bucket} className="relative h-4 flex-1">{showLabel(i) && <span className={`absolute whitespace-nowrap ${i === data.length - 1 ? 'right-0' : i === 0 ? 'left-0' : 'left-1/2 -translate-x-1/2'}`}>{label.short(d.bucket)}</span>}</div>)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
