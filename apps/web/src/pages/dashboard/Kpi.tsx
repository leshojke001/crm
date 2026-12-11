import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { Card, EmptyState, Spinner } from '@/components/ui/misc';
import type { Dashboard } from '@/lib/types';
import { RevenueChart } from './RevenueChart';

export function useFormat(currency: string) {
  const { i18n } = useTranslation();
  const money = new Intl.NumberFormat(i18n.language, { style: 'currency', currency, maximumFractionDigits: 0 });
  const moneyCompact = new Intl.NumberFormat(i18n.language, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 });
  const num = new Intl.NumberFormat(i18n.language);
  return {
    money: (n: number) => money.format(n),
    /** Tiles shorten large amounts (1,2 млн ₴); the exact amount is in the tooltip. */
    moneyShort: (n: number) => (Math.abs(n) >= 1_000_000 ? moneyCompact.format(n) : money.format(n)),
    num: (n: number) => num.format(n),
  };
}

/** Change against the previous period of the same length; up is good for every metric shown with it. */
export function Delta({ cur, prev }: { cur: number; prev: number }) {
  const { t } = useTranslation();
  if (!prev) return null;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const up = pct >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${up ? 'text-emerald-700' : 'text-red-700'}`} title={t('dashboard.vsPrev')}>
      <Icon className="h-3.5 w-3.5" aria-hidden />{up ? '+' : '−'}{Math.abs(pct)}% <span className="font-normal text-slate-500">{t('dashboard.vsPrevShort')}</span>
    </span>
  );
}

function Tile({ label, value, title, hint, to, warn, children }: { label: string; value: string; title?: string; hint?: ReactNode; to: string; warn?: boolean; children?: ReactNode }) {
  return (
    <Link to={to} className="group">
      <Card className="h-full p-4 transition-shadow group-hover:shadow-md">
        <div className="text-sm text-slate-500">{label}</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="text-2xl font-semibold text-slate-900" title={title}>{value}</span>
          {children}
        </div>
        {hint && <div className={`mt-1 flex items-center gap-1 text-xs ${warn ? 'font-medium text-amber-700' : 'text-slate-500'}`}>{warn && <AlertTriangle className="h-3.5 w-3.5" aria-hidden />}{hint}</div>}
      </Card>
    </Link>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
    </section>
  );
}

export function Kpi({ data }: { data: Dashboard | undefined }) {
  const { t } = useTranslation();
  const f = useFormat(data?.currency ?? 'UAH');
  if (!data) return <div className="py-10"><Spinner /></div>;
  const { sales, deals, clients, tasks, finance, inventory } = data;
  if (!sales && !deals && !clients && !tasks && !finance && !inventory) return null;
  const openOrders = sales ? sales.open.new + sales.open.confirmed + sales.open.shipped : 0;

  return (
    <>
      {sales && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="p-5 lg:col-span-2">
            <div className="text-sm text-slate-500">{t('dashboard.revenue')}</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-3">
              <span className="text-5xl font-semibold text-slate-900">{f.money(sales.revenue)}</span>
              <Delta cur={sales.revenue} prev={sales.prevRevenue} />
            </div>
            <p className="mb-4 mt-1 text-xs text-slate-500">{t('dashboard.revenueHint', { currency: data.currency })}</p>
            <RevenueChart sales={sales} money={f.money} />
          </Card>
          <Card className="p-5">
            <h3 className="mb-3 font-semibold text-slate-900">{t('dashboard.topProducts')}</h3>
            {sales.top.length === 0 ? <EmptyState>{t('dashboard.noSales')}</EmptyState> : (
              <ol className="space-y-3">
                {sales.top.map((p) => (
                  <li key={p.variantId}>
                    <div className="flex justify-between gap-2 text-sm"><span className="truncate text-slate-700">{p.name}</span><span className="shrink-0 font-medium tabular-nums text-slate-900">{f.money(p.amount)}</span></div>
                    <div className="mt-1 h-2 rounded-full bg-brand-50" aria-hidden>
                      <div className="h-2 rounded-full bg-brand-600" style={{ width: `${Math.max(2, (p.amount / sales.top[0]!.amount) * 100)}%` }} />
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">{t('dashboard.sold', { qty: f.num(p.qty) })}</div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      )}

      {(sales || finance) && (
        <Section title={t('dashboard.salesAndMoney')}>
          {sales && <Tile label={t('dashboard.orders')} value={f.num(sales.orders)} to="/orders"><Delta cur={sales.orders} prev={sales.prevOrders} /></Tile>}
          {sales && <Tile label={t('dashboard.avgOrder')} value={f.moneyShort(sales.avgOrder)} title={f.money(sales.avgOrder)} to="/orders" />}
          {sales && <Tile label={t('dashboard.openOrders')} value={f.num(openOrders)} to="/orders" hint={t('dashboard.openOrdersHint', { new: sales.open.new, confirmed: sales.open.confirmed, shipped: sales.open.shipped })} />}
          {finance && <Tile label={t('dashboard.receivable')} value={f.moneyShort(finance.receivable)} title={f.money(finance.receivable)} to="/invoices"
            warn={finance.overdue > 0}
            hint={finance.overdue > 0 ? t('dashboard.overdueInvoices', { count: finance.overdue, amount: f.money(finance.overdueAmount) }) : t('dashboard.unpaidInvoices', { count: finance.unpaid })} />}
          {finance && <Tile label={t('dashboard.received')} value={f.moneyShort(finance.received)} title={f.money(finance.received)} to="/invoices"
            hint={finance.refunded > 0 ? t('dashboard.refunded', { amount: f.money(finance.refunded) }) : undefined} />}
        </Section>
      )}

      {(deals || clients || tasks) && (
        <Section title={t('dashboard.crm')}>
          {deals && <Tile label={t('dashboard.openDeals')} value={f.num(deals.open)} to="/deals" hint={t('dashboard.inPipeline', { amount: f.money(deals.openAmount) })} />}
          {deals && <Tile label={t('dashboard.wonDeals')} value={f.num(deals.won)} to="/deals"
            hint={deals.winRate === null ? f.money(deals.wonAmount) : t('dashboard.winRate', { amount: f.money(deals.wonAmount), rate: deals.winRate })} />}
          {clients && <Tile label={t('dashboard.companies')} value={f.num(clients.companies)} to="/clients" hint={t('dashboard.newInPeriod', { count: clients.newCompanies })}><Delta cur={clients.newCompanies} prev={clients.prevNewCompanies} /></Tile>}
          {clients && <Tile label={t('dashboard.contacts')} value={f.num(clients.contacts)} to="/clients" hint={t('dashboard.newInPeriod', { count: clients.newContacts })} />}
          {tasks && <Tile label={t('dashboard.myTasks')} value={f.num(tasks.open)} to="/tasks" warn={tasks.overdue > 0}
            hint={tasks.overdue > 0 ? t('dashboard.overdueTasks', { count: tasks.overdue }) : t('dashboard.doneTasks', { count: tasks.done })} />}
        </Section>
      )}

      {inventory && (
        <Section title={t('dashboard.stock')}>
          <Tile label={t('dashboard.productsInStock')} value={f.num(inventory.inStock)} to="/products" hint={t('dashboard.ofActive', { count: inventory.products })} />
          <Tile label={t('dashboard.lowStock')} value={f.num(inventory.low)} to="/products" warn={inventory.low > 0} hint={t('dashboard.lowStockHint')} />
          <Tile label={t('dashboard.expiring')} value={f.num(inventory.expiring)} to="/inventory" warn={inventory.expiring > 0} hint={t('dashboard.expiringHint')} />
          {inventory.value !== undefined && <Tile label={t('dashboard.stockValue')} value={f.moneyShort(inventory.value)} title={f.money(inventory.value)} to="/inventory" hint={t('dashboard.stockValueHint')} />}
        </Section>
      )}
    </>
  );
}
