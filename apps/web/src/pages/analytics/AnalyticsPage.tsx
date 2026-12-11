import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { CLIENT_SEGMENTS, SALES_GROUPS, STOCK_STATUSES, type SalesGroup } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { ClientRef, ClientsReport, SalesReport, StockReport, TeamReport } from '@/lib/types';
import { useWarehouses } from '../catalog/common';
import { Delta, useFormat } from '../dashboard/Kpi';
import { RevenueChart, useBucketLabel } from '../dashboard/RevenueChart';
import { RangePicker, downloadCsv, useRange } from './common';

type Tab = 'sales' | 'team' | 'clients' | 'stock';

/** Reports: sales (more tabs follow: team, clients, stock). */
export function AnalyticsPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const tabs = ([{ id: 'sales', label: t('analytics.sales'), perm: 'sales.order.read' }, { id: 'team', label: t('analytics.team'), perm: null }, { id: 'clients', label: t('analytics.clients'), perm: 'crm.client.read' }, { id: 'stock', label: t('analytics.stock'), perm: 'inventory.stock.read' }] as const)
    .filter((x) => !x.perm || can(x.perm));
  const [tab, setTab] = useState<Tab>(tabs[0]?.id ?? 'sales');
  return (
    <>
      <PageHeader title={t('analytics.title')} subtitle={t('analytics.subtitle')} />
      {tabs.length > 1 && <Tabs<Tab> value={tab} onChange={setTab} tabs={tabs.map((x) => ({ id: x.id, label: x.label }))} />}
      {tab === 'sales' && <SalesTab />}
      {tab === 'team' && <TeamTab />}
      {tab === 'clients' && <ClientsTab />}
      {tab === 'stock' && <StockTab />}
    </>
  );
}

function SalesTab() {
  const { t } = useTranslation();
  const r = useRange('month');
  const [groupBy, setGroupBy] = useState<SalesGroup>('period');
  const q = useQuery({
    queryKey: ['analytics-sales', r.range, groupBy], placeholderData: keepPreviousData,
    queryFn: () => api.get<SalesReport>(`/analytics/sales?from=${r.range.from}&to=${r.range.to}&groupBy=${groupBy}`),
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <RangePicker r={r} />
        <Select className="w-auto" aria-label={t('analytics.groupBy')} value={groupBy} onChange={(e) => setGroupBy(e.target.value as SalesGroup)}>
          {SALES_GROUPS.map((g) => <option key={g} value={g}>{t(`analytics.by_${g}`)}</option>)}
        </Select>
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : <SalesBody data={q.data} />}
    </div>
  );
}

function SalesBody({ data }: { data: SalesReport }) {
  const { t, i18n } = useTranslation();
  const f = useFormat(data.currency);
  const label = useBucketLabel(data.bucket ?? 'day');
  const pct = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  const rowLabel = (x: SalesReport['rows'][number]) => (data.groupBy === 'period' ? (data.bucket === 'week' ? t('dashboard.weekOf', { date: label.long(x.key!) }) : label.long(x.key!))
    : x.label ?? t(`analytics.none_${data.groupBy}`));
  const tiles = [
    { label: t('analytics.revenue'), value: f.money(data.totals.revenue), cur: data.totals.revenue, prev: data.previous.revenue },
    { label: t('analytics.orders'), value: f.num(data.totals.orders), cur: data.totals.orders, prev: data.previous.orders },
    { label: t('analytics.avgOrder'), value: f.money(data.totals.orders ? data.totals.revenue / data.totals.orders : 0), cur: data.totals.orders ? data.totals.revenue / data.totals.orders : 0, prev: data.previous.orders ? data.previous.revenue / data.previous.orders : 0 },
    ...(data.withCost ? [{ label: t('analytics.margin'), value: f.money(data.totals.margin!), cur: data.totals.margin!, prev: data.previous.margin!, hint: data.totals.marginPct === null ? undefined : `${pct.format(data.totals.marginPct!)}%` }] : []),
  ];
  const exportCsv = () => downloadCsv(`sales-${data.groupBy}-${data.from}-${data.to}.csv`,
    [t(`analytics.by_${data.groupBy}`), t('analytics.orders'), t('analytics.qty'), t('analytics.revenue'), t('analytics.net'), ...(data.withCost ? [t('analytics.cost'), t('analytics.margin'), t('analytics.marginPct')] : []), t('analytics.share')],
    data.rows.map((x) => [rowLabel(x), x.orders, x.qty, x.revenue, x.net, ...(data.withCost ? [x.cost!, x.margin!, x.marginPct ?? null] : []), x.share]));
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map((x) => (
          <Card key={x.label} className="p-4">
            <div className="text-sm text-slate-500">{x.label}</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-2"><span className="text-2xl font-semibold text-slate-900">{x.value}</span><Delta cur={x.cur} prev={x.prev} /></div>
            {'hint' in x && x.hint && <div className="mt-1 text-xs text-slate-500">{t('analytics.marginPct')}: {x.hint}</div>}
          </Card>
        ))}
      </div>
      <p className="text-xs text-slate-500">{t('analytics.salesNote')}</p>
      {data.groupBy === 'period' && data.bucket && (
        <Card className="p-4"><RevenueChart sales={{ bucket: data.bucket, series: data.rows.map((x) => ({ bucket: x.key!, revenue: x.revenue, orders: x.orders })) }} money={f.money} /></Card>
      )}
      <Card className="overflow-x-auto">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
          <span className="text-sm font-medium text-slate-700">{t(`analytics.by_${data.groupBy}`)}</span>
          <Button variant="ghost" size="sm" onClick={exportCsv} disabled={!data.rows.length}><Download className="h-4 w-4" />{t('analytics.exportCsv')}</Button>
        </div>
        {!data.rows.length ? <EmptyState>{t('analytics.noSales')}</EmptyState> : (
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2">{t(`analytics.by_${data.groupBy}`)}</th><th className="px-4 py-2 text-right">{t('analytics.orders')}</th>
                <th className="px-4 py-2 text-right">{t('analytics.revenue')}</th><th className="px-4 py-2 text-right">{t('analytics.net')}</th>
                {data.withCost && <><th className="px-4 py-2 text-right">{t('analytics.cost')}</th><th className="px-4 py-2 text-right">{t('analytics.margin')}</th></>}
                <th className="px-4 py-2 text-right">{t('analytics.share')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {data.rows.map((x) => (
                <tr key={x.key ?? 'none'} className={x.orders ? '' : 'text-slate-400'}>
                  <td className="px-4 py-2">{rowLabel(x)}</td><td className="px-4 py-2 text-right">{f.num(x.orders)}</td>
                  <td className="px-4 py-2 text-right">{f.money(x.revenue)}</td><td className="px-4 py-2 text-right">{f.money(x.net)}</td>
                  {data.withCost && <><td className="px-4 py-2 text-right">{f.money(x.cost!)}</td>
                    <td className="px-4 py-2 text-right">{f.money(x.margin!)}{x.marginPct !== null && <span className="ml-1 text-xs text-slate-500">{pct.format(x.marginPct!)}%</span>}</td></>}
                  <td className="px-4 py-2 text-right">{pct.format(x.share)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

function TeamTab() {
  const { t, i18n } = useTranslation();
  const r = useRange('month');
  const q = useQuery({
    queryKey: ['analytics-team', r.range], placeholderData: keepPreviousData,
    queryFn: () => api.get<TeamReport>(`/analytics/team?from=${r.range.from}&to=${r.range.to}`),
  });
  const pct = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  const d = q.data;
  const f = useFormat(d?.currency ?? 'UAH');
  const has = (k: 'sales' | 'deals' | 'tasks' | 'calls' | 'newClients') => !!d?.rows.some((x) => x[k] !== undefined);
  const p = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${pct.format(v)}%`);
  type Row = TeamReport['rows'][number];
  type Col = { group: string; label: string; get: (x: Row) => string | number; raw: (x: Row) => string | number | null; show: boolean };
  const all: Col[] = !d ? [] : [
    { group: 'sales', label: t('analytics.orders'), get: (x) => f.num(x.sales?.orders ?? 0), raw: (x) => x.sales?.orders ?? 0, show: has('sales') },
    { group: 'sales', label: t('analytics.revenue'), get: (x) => f.money(x.sales?.revenue ?? 0), raw: (x) => x.sales?.revenue ?? 0, show: has('sales') },
    { group: 'sales', label: t('analytics.margin'), get: (x) => f.money(x.sales?.margin ?? 0), raw: (x) => x.sales?.margin ?? 0, show: has('sales') && d.withCost },
    { group: 'deals', label: t('analytics.dealsNew'), get: (x) => x.deals?.created ?? 0, raw: (x) => x.deals?.created ?? 0, show: has('deals') },
    { group: 'deals', label: t('analytics.dealsWon'), get: (x) => `${x.deals?.won ?? 0} · ${f.money(x.deals?.wonAmount ?? 0)}`, raw: (x) => x.deals?.wonAmount ?? 0, show: has('deals') },
    { group: 'deals', label: t('analytics.winRate'), get: (x) => p(x.deals?.winRate), raw: (x) => x.deals?.winRate ?? null, show: has('deals') },
    { group: 'tasks', label: t('analytics.tasksDone'), get: (x) => x.tasks?.done ?? 0, raw: (x) => x.tasks?.done ?? 0, show: has('tasks') },
    { group: 'tasks', label: t('analytics.onTime'), get: (x) => p(x.tasks?.onTimePct), raw: (x) => x.tasks?.onTimePct ?? null, show: has('tasks') },
    { group: 'tasks', label: t('analytics.overdueNow'), get: (x) => x.tasks?.overdue ?? 0, raw: (x) => x.tasks?.overdue ?? 0, show: has('tasks') },
    { group: 'calls', label: t('analytics.callsOut'), get: (x) => x.calls?.outgoing ?? 0, raw: (x) => x.calls?.outgoing ?? 0, show: has('calls') },
    { group: 'calls', label: t('analytics.callsIn'), get: (x) => x.calls?.answered ?? 0, raw: (x) => x.calls?.answered ?? 0, show: has('calls') },
    { group: 'calls', label: t('analytics.callsMissed'), get: (x) => x.calls?.missed ?? 0, raw: (x) => x.calls?.missed ?? 0, show: has('calls') },
    { group: 'calls', label: t('analytics.talkMin'), get: (x) => x.calls?.talkMin ?? 0, raw: (x) => x.calls?.talkMin ?? 0, show: has('calls') },
    { group: 'clients', label: t('analytics.newClients'), get: (x) => x.newClients ?? 0, raw: (x) => x.newClients ?? 0, show: has('newClients') },
  ];
  const cols = all.filter((c) => c.show);
  const groups = cols.reduce<{ group: string; span: number }[]>((a, c) => (a.at(-1)?.group === c.group ? (a.at(-1)!.span++, a) : [...a, { group: c.group, span: 1 }]), []);
  const exportCsv = () => d && downloadCsv(`team-${d.from}-${d.to}.csv`, [t('analytics.employee'), ...cols.map((c) => `${t(`analytics.group_${c.group}`)}: ${c.label}`)],
    d.rows.map((x) => [x.name, ...cols.map((c) => c.raw(x))]));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <RangePicker r={r} />
        {d && !d.all && <span className="text-sm text-slate-500">{t('analytics.onlyMine')}</span>}
      </div>
      <Card className="overflow-x-auto">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
          <span className="text-sm font-medium text-slate-700">{t('analytics.team')}</span>
          <Button variant="ghost" size="sm" onClick={exportCsv} disabled={!d?.rows.length}><Download className="h-4 w-4" />{t('analytics.exportCsv')}</Button>
        </div>
        {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error" className="m-4">{errorMessage(t, q.error)}</Alert> : !d!.rows.length ? <EmptyState>{t('analytics.noTeam')}</EmptyState> : (
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="text-xs text-slate-500">
              <tr className="uppercase"><th className="px-4 pt-2" />{groups.map((g) => <th key={g.group} colSpan={g.span} className="border-l border-slate-100 px-3 pt-2 text-center">{t(`analytics.group_${g.group}`)}</th>)}</tr>
              <tr><th className="px-4 py-2">{t('analytics.employee')}</th>{cols.map((c, i) => <th key={i} className="whitespace-nowrap px-3 py-2 text-right font-medium">{c.label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {d!.rows.map((x) => (
                <tr key={x.memberId} className={x.active ? '' : 'text-slate-400'}>
                  <td className="whitespace-nowrap px-4 py-2">{x.name}{!x.active && <span className="ml-1 text-xs">({t('analytics.former')})</span>}</td>
                  {cols.map((c, i) => <td key={i} className="whitespace-nowrap px-3 py-2 text-right">{c.get(x)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <p className="text-xs text-slate-500">{t('analytics.teamNote')}</p>
    </div>
  );
}

function ClientLink({ c }: { c: ClientRef }) {
  return c.type === 'company'
    ? <Link to="/clients/companies/$id" params={{ id: c.id }} className="text-brand-700 hover:underline">{c.name}</Link>
    : <Link to="/clients/contacts/$id" params={{ id: c.id }} className="text-brand-700 hover:underline">{c.name}</Link>;
}

const SEGMENT_TONE: Record<string, 'green' | 'brand' | 'amber' | 'red' | 'gray'> = { champions: 'green', loyal: 'green', new: 'brand', promising: 'brand', at_risk: 'red', sleeping: 'gray' };

function ClientsTab() {
  const { t, i18n } = useTranslation();
  const r = useRange('quarter');
  const [segment, setSegment] = useState<string>('');
  const q = useQuery({
    queryKey: ['analytics-clients', r.range], placeholderData: keepPreviousData,
    queryFn: () => api.get<ClientsReport>(`/analytics/clients?from=${r.range.from}&to=${r.range.to}`),
  });
  const d = q.data;
  const f = useFormat(d?.currency ?? 'UAH');
  const pct = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  const day = (x: string) => date.format(new Date(`${x}T12:00:00`));
  const rows = d?.rows.filter((x) => !segment || x.segment === segment) ?? [];
  const exportCsv = () => d && downloadCsv(`clients-${d.from}-${d.to}.csv`,
    [t('analytics.client'), t('analytics.orders'), t('analytics.revenue'), t('analytics.avgOrder'), t('analytics.share'), 'ABC', 'R', 'F', 'M', t('analytics.segment'), t('analytics.firstOrder'), t('analytics.lastOrder')],
    rows.map((x) => [x.name, x.orders, x.revenue, x.avgOrder, x.share, x.abc, x.rfm.r, x.rfm.f, x.rfm.m, t(`analytics.seg_${x.segment}`), x.firstOn, x.lastOn]));
  return (
    <div className="space-y-4">
      <RangePicker r={r} />
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : <>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="p-4"><div className="text-sm text-slate-500">{t('analytics.buyers')}</div><div className="mt-1 text-2xl font-semibold text-slate-900">{f.num(d!.summary.clients)}</div>
            <div className="mt-1 text-xs text-slate-500">{t('analytics.newReturning', { n: d!.summary.new, r: d!.summary.returning })}</div></Card>
          <Card className="p-4"><div className="text-sm text-slate-500">{t('analytics.newRevenue')}</div><div className="mt-1 text-2xl font-semibold text-slate-900">{f.money(d!.summary.newRevenue)}</div>
            <div className="mt-1 text-xs text-slate-500">{d!.summary.revenue ? `${pct.format((d!.summary.newRevenue / d!.summary.revenue) * 100)}% ${t('analytics.ofRevenue')}` : ''}</div></Card>
          <Card className="p-4"><div className="text-sm text-slate-500">ABC</div>
            <div className="mt-1 space-y-0.5 text-sm">{(['A', 'B', 'C'] as const).map((c) => (
              <div key={c} className="flex justify-between gap-2"><span><b>{c}</b> · {t('analytics.clientsCount', { n: d!.summary.abc[c].clients })}</span><span className="tabular-nums">{f.money(d!.summary.abc[c].revenue)}</span></div>))}</div></Card>
          <Card className="p-4"><div className="text-sm text-slate-500">{t('analytics.lapsed')}</div><div className="mt-1 text-2xl font-semibold text-slate-900">{f.num(d!.summary.lapsed)}</div>
            <div className="mt-1 text-xs text-slate-500">{t('analytics.lapsedHint')}</div></Card>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={segment ? 'ghost' : 'secondary'} onClick={() => setSegment('')}>{t('analytics.allSegments')} · {d!.rows.length}</Button>
          {CLIENT_SEGMENTS.filter((s) => d!.summary.segments[s]).map((s) => (
            <Button key={s} size="sm" variant={segment === s ? 'secondary' : 'ghost'} title={t(`analytics.segHint_${s}`)} onClick={() => setSegment(s)}>{t(`analytics.seg_${s}`)} · {d!.summary.segments[s]}</Button>
          ))}
        </div>
        <Card className="overflow-x-auto">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
            <span className="text-sm font-medium text-slate-700">{segment ? t(`analytics.segHint_${segment}`) : t('analytics.clientsRanked')}</span>
            <Button variant="ghost" size="sm" onClick={exportCsv} disabled={!rows.length}><Download className="h-4 w-4" />{t('analytics.exportCsv')}</Button>
          </div>
          {!rows.length ? <EmptyState>{t('analytics.noSales')}</EmptyState> : (
            <table className="w-full text-left text-sm tabular-nums">
              <thead className="text-xs uppercase text-slate-500"><tr>
                <th className="px-4 py-2">{t('analytics.client')}</th><th className="px-3 py-2 text-right">{t('analytics.orders')}</th><th className="px-3 py-2 text-right">{t('analytics.revenue')}</th>
                <th className="px-3 py-2 text-right">{t('analytics.avgOrder')}</th><th className="px-3 py-2 text-right">{t('analytics.share')}</th><th className="px-3 py-2">ABC</th>
                <th className="px-3 py-2" title={t('analytics.rfmHint')}>RFM</th><th className="px-3 py-2">{t('analytics.segment')}</th><th className="px-3 py-2">{t('analytics.lastOrder')}</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-50">
                {rows.map((x) => (
                  <tr key={x.key}>
                    <td className="px-4 py-2"><ClientLink c={x} /></td><td className="px-3 py-2 text-right">{x.orders}</td><td className="px-3 py-2 text-right">{f.money(x.revenue)}</td>
                    <td className="px-3 py-2 text-right">{f.money(x.avgOrder)}</td><td className="px-3 py-2 text-right">{pct.format(x.share)}%</td>
                    <td className="px-3 py-2"><Badge tone={x.abc === 'A' ? 'green' : x.abc === 'B' ? 'amber' : 'gray'}>{x.abc}</Badge></td>
                    <td className="px-3 py-2 font-mono text-xs">{x.rfm.r}{x.rfm.f}{x.rfm.m}</td>
                    <td className="px-3 py-2"><Badge tone={SEGMENT_TONE[x.segment] ?? 'gray'}>{t(`analytics.seg_${x.segment}`)}</Badge></td>
                    <td className="whitespace-nowrap px-3 py-2">{day(x.lastOn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {d!.lapsed.length > 0 && (
          <Card className="overflow-x-auto">
            <div className="border-b border-slate-100 px-4 py-2 text-sm font-medium text-slate-700">{t('analytics.lapsedTitle')}</div>
            <table className="w-full text-left text-sm tabular-nums">
              <thead className="text-xs uppercase text-slate-500"><tr><th className="px-4 py-2">{t('analytics.client')}</th><th className="px-3 py-2">{t('analytics.lastOrder')}</th>
                <th className="px-3 py-2 text-right">{t('analytics.ordersEver')}</th><th className="px-3 py-2 text-right">{t('analytics.revenueEver')}</th></tr></thead>
              <tbody className="divide-y divide-slate-50">
                {d!.lapsed.map((x) => (
                  <tr key={x.key}><td className="px-4 py-2"><ClientLink c={x} /></td><td className="px-3 py-2">{day(x.lastOn)}</td>
                    <td className="px-3 py-2 text-right">{x.ordersEver}</td><td className="px-3 py-2 text-right">{f.money(x.revenueEver)}</td></tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
        <p className="text-xs text-slate-500">{t('analytics.clientsNote')}</p>
      </>}
    </div>
  );
}

const STOCK_TONE = { out: 'red', low: 'amber', dead: 'gray', ok: 'green' } as const;

function StockTab() {
  const { t, i18n } = useTranslation();
  const r = useRange('30d');
  const warehouses = useWarehouses();
  const [wh, setWh] = useState('');
  const [status, setStatus] = useState<string>('');
  const q = useQuery({
    queryKey: ['analytics-stock', r.range, wh], placeholderData: keepPreviousData,
    queryFn: () => api.get<StockReport>(`/analytics/stock?from=${r.range.from}&to=${r.range.to}${wh ? `&warehouseId=${wh}` : ''}`),
  });
  const d = q.data;
  const num = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  const { me } = useSession();
  const base = me?.current?.organization.baseCurrency ?? 'UAH';
  const money = useFormat(base).money;
  const rows = d?.rows.filter((x) => !status || x.status === status) ?? [];
  const exportCsv = () => d && downloadCsv(`stock-${d.from}-${d.to}.csv`,
    [t('analytics.product'), 'SKU', t('analytics.category'), t('analytics.onHand'), t('analytics.reserved'), t('analytics.soldQty'), t('analytics.perDay'), t('analytics.coverDays'), t('analytics.turnover'), t('analytics.lastSale'), ...(d.withCost ? [t('analytics.stockValue')] : []), t('analytics.status')],
    rows.map((x) => [x.name, x.sku, x.category, x.onHand, x.reserved, x.sold, x.perDay, x.coverDays, x.turnover, x.lastSale, ...(d.withCost ? [x.value ?? 0] : []), t(`analytics.st_${x.status}`)]));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <RangePicker r={r} />
        {(warehouses.data?.length ?? 0) > 1 && (
          <Select className="w-auto" aria-label={t('analytics.warehouse')} value={wh} onChange={(e) => setWh(e.target.value)}>
            <option value="">{t('analytics.allWarehouses')}</option>
            {warehouses.data!.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        )}
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : <>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="p-4"><div className="text-sm text-slate-500">{t('analytics.inStock')}</div><div className="mt-1 text-2xl font-semibold text-slate-900">{num.format(d!.summary.inStock)}</div>
            <div className="mt-1 text-xs text-slate-500">{t('analytics.unitsTotal', { n: num.format(d!.summary.units) })}</div></Card>
          {d!.withCost && <Card className="p-4"><div className="text-sm text-slate-500">{t('analytics.stockValue')}</div><div className="mt-1 text-2xl font-semibold text-slate-900">{money(d!.summary.value ?? 0)}</div>
            <div className="mt-1 text-xs text-slate-500">{t('analytics.atCost')}</div></Card>}
          <Card className="p-4"><div className="text-sm text-slate-500">{t('analytics.runningOut')}</div><div className="mt-1 text-2xl font-semibold text-slate-900">{d!.summary.low + d!.summary.out}</div>
            <div className="mt-1 text-xs text-slate-500">{t('analytics.runningOutHint', { out: d!.summary.out, days: d!.lowCoverDays })}</div></Card>
          <Card className="p-4"><div className="text-sm text-slate-500">{t('analytics.deadStock')}</div><div className="mt-1 text-2xl font-semibold text-slate-900">{d!.summary.dead}</div>
            <div className="mt-1 text-xs text-slate-500">{d!.withCost ? money(d!.summary.deadValue ?? 0) : t('analytics.deadHint')}</div></Card>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={status ? 'ghost' : 'secondary'} onClick={() => setStatus('')}>{t('analytics.allSegments')} · {d!.rows.length}</Button>
          {STOCK_STATUSES.map((s) => { const c = d!.rows.filter((x) => x.status === s).length; return c ? (
            <Button key={s} size="sm" variant={status === s ? 'secondary' : 'ghost'} onClick={() => setStatus(s)}>{t(`analytics.st_${s}`)} · {c}</Button>) : null; })}
        </div>
        <Card className="overflow-x-auto">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
            <span className="text-sm font-medium text-slate-700">{t('analytics.stock')}</span>
            <Button variant="ghost" size="sm" onClick={exportCsv} disabled={!rows.length}><Download className="h-4 w-4" />{t('analytics.exportCsv')}</Button>
          </div>
          {!rows.length ? <EmptyState>{t('analytics.noStock')}</EmptyState> : (
            <table className="w-full text-left text-sm tabular-nums">
              <thead className="text-xs uppercase text-slate-500"><tr>
                <th className="px-4 py-2">{t('analytics.product')}</th><th className="px-3 py-2 text-right">{t('analytics.onHand')}</th><th className="px-3 py-2 text-right">{t('analytics.soldQty')}</th>
                <th className="px-3 py-2 text-right">{t('analytics.perDay')}</th><th className="px-3 py-2 text-right">{t('analytics.coverDays')}</th><th className="px-3 py-2 text-right">{t('analytics.turnover')}</th>
                <th className="px-3 py-2">{t('analytics.lastSale')}</th>{d!.withCost && <th className="px-3 py-2 text-right">{t('analytics.stockValue')}</th>}<th className="px-3 py-2">{t('analytics.status')}</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-50">
                {rows.map((x) => (
                  <tr key={x.variantId}>
                    <td className="px-4 py-2"><Link to="/products/$id" params={{ id: x.productId }} className="text-brand-700 hover:underline">{x.name}</Link>
                      <div className="text-xs text-slate-500">{x.sku}{x.category && ` · ${x.category}`}</div></td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">{num.format(x.onHand)} {x.unit}{x.reserved > 0 && <div className="text-xs text-slate-500">{t('analytics.reservedN', { n: num.format(x.reserved) })}</div>}</td>
                    <td className="px-3 py-2 text-right">{num.format(x.sold)}</td><td className="px-3 py-2 text-right">{num.format(x.perDay)}</td>
                    <td className="px-3 py-2 text-right">{x.coverDays ?? '—'}</td><td className="px-3 py-2 text-right">{x.turnover === null ? '—' : num.format(x.turnover)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{x.lastSale ? date.format(new Date(`${x.lastSale}T12:00:00`)) : '—'}</td>
                    {d!.withCost && <td className="whitespace-nowrap px-3 py-2 text-right">{money(x.value ?? 0)}</td>}
                    <td className="px-3 py-2"><Badge tone={STOCK_TONE[x.status]}>{t(`analytics.st_${x.status}`)}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <p className="text-xs text-slate-500">{t('analytics.stockNote', { days: d!.lowCoverDays })}</p>
      </>}
    </div>
  );
}
