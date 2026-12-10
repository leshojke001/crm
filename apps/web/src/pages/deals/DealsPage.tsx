import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Building2, CalendarDays, Columns3, List, Plus, Search, Settings2, User } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Board, DealRow, Page } from '@/lib/types';
import { cn } from '@/lib/utils';
import { TagBadge } from '../clients/common';
import { DealDialog, LostReasonDialog, STAGE_DOT, StatusBadge, useMoney, usePipelines } from './common';

interface Search { view?: 'board' | 'list'; pipelineId?: string; q?: string; owner?: string; status?: string; page?: number }
const LIMIT = 25;

export function DealsPage() {
  const { t } = useTranslation();
  const { can, me } = useSession();
  const navigate = useNavigate();
  const s = useSearch({ strict: false }) as Search;
  const view = s.view ?? 'board';
  const pipelines = usePipelines();
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState(s.q ?? '');
  const go = (patch: Partial<Search>) => void navigate({ to: '/deals', search: { ...s, page: undefined, ...patch }, replace: true });
  useEffect(() => {
    if ((s.q ?? '') === q) return;
    const h = setTimeout(() => go({ q: q || undefined }), 300);
    return () => clearTimeout(h);
  }, [q, s.q]); // eslint-disable-line react-hooks/exhaustive-deps
  const ownerId = s.owner === 'mine' ? me?.current?.memberId : s.owner;
  const pipelineId = s.pipelineId ?? pipelines.data?.find((p) => p.isDefault)?.id;

  return (
    <>
      <PageHeader title={t('deals.title')} subtitle={t('deals.subtitle')} actions={<>
        {can('crm.pipeline.manage') && <Button variant="ghost" onClick={() => void navigate({ to: '/deals/pipelines' })}><Settings2 className="h-4 w-4" />{t('deals.settings')}</Button>}
        {can('crm.deal.create') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" />{t('deals.add')}</Button>}
      </>} />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5" role="group">
          {(['board', 'list'] as const).map((x) => (
            <button key={x} type="button" aria-pressed={view === x} onClick={() => go({ view: x })}
              className={cn('inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm', view === x ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100')}>
              {x === 'board' ? <Columns3 className="h-4 w-4" /> : <List className="h-4 w-4" />}{t(`deals.${x}`)}
            </button>
          ))}
        </div>
        {(pipelines.data?.length ?? 0) > 1 && (
          <Select className="w-auto" value={pipelineId ?? ''} onChange={(e) => go({ pipelineId: e.target.value || undefined })} aria-label={t('deals.pipeline')}>
            {view === 'list' && <option value="">{t('deals.allPipelines')}</option>}
            {pipelines.data!.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('deals.searchPlaceholder')} aria-label={t('common.search')} />
        </div>
        <Select className="w-auto" value={s.owner ?? ''} onChange={(e) => go({ owner: e.target.value || undefined })} aria-label={t('deals.owner')}>
          <option value="">{t('clients.allOwners')}</option><option value="mine">{t('clients.mine')}</option><option value="none">{t('clients.noOwner')}</option>
        </Select>
        {view === 'list' && (
          <Select className="w-auto" value={s.status ?? ''} onChange={(e) => go({ status: e.target.value || undefined })} aria-label={t('deals.status')}>
            <option value="">{t('deals.allStatuses')}</option>
            {(['open', 'won', 'lost'] as const).map((x) => <option key={x} value={x}>{t(`deals.status_${x}`)}</option>)}
          </Select>
        )}
      </div>
      {view === 'board'
        ? <BoardView pipelineId={s.pipelineId} q={s.q} ownerId={ownerId} />
        : <ListView pipelineId={s.pipelineId} q={s.q} ownerId={ownerId} status={s.status} page={Math.max(1, Number(s.page) || 1)} onPage={(n) => void navigate({ to: '/deals', search: { ...s, page: n }, replace: true })} />}
      {creating && <DealDialog item={null} preset={{ pipelineId }} onClose={() => setCreating(false)} />}
    </>
  );
}

function BoardView({ pipelineId, q, ownerId }: { pipelineId?: string; q?: string; ownerId?: string }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const money = useMoney();
  const params = new URLSearchParams();
  if (pipelineId) params.set('pipelineId', pipelineId);
  if (q) params.set('q', q);
  if (ownerId) params.set('ownerId', ownerId);
  const board = useQuery({ queryKey: ['deals', 'board', params.toString()], queryFn: () => api.get<Board>(`/deals/board?${params}`), placeholderData: keepPreviousData });
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [lost, setLost] = useState<{ dealId: string; stageId: string } | null>(null);
  const move = useMutation({
    mutationFn: (m: { dealId: string; stageId: string; lostReason?: string | null }) => api.post(`/deals/${m.dealId}/move`, { stageId: m.stageId, lostReason: m.lostReason ?? null }),
    onSuccess: () => toast(t('deals.moved')),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ['deals'] }), qc.invalidateQueries({ queryKey: ['pipelines'] })]),
  });
  if (board.isPending) return <Spinner />;
  if (board.isError) return <Alert tone="error">{errorMessage(t, board.error)}</Alert>;
  const canMove = can('crm.deal.update');
  const drop = (stageId: string, kind: string) => {
    const dealId = dragging;
    setDragging(null); setOver(null);
    if (!dealId) return;
    const from = board.data.stages.find((st) => st.deals.some((d) => d.id === dealId));
    if (from?.id === stageId) return;
    if (kind === 'lost') setLost({ dealId, stageId });
    else move.mutate({ dealId, stageId });
  };
  return (
    <>
      {move.error && <Alert tone="error" className="mb-3">{errorMessage(t, move.error)}</Alert>}
      {canMove && <p className="mb-3 text-xs text-slate-500">{t('deals.dragHint')}</p>}
      <div className="-mx-4 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <div className="flex gap-3" style={{ minWidth: `${board.data.stages.length * 17}rem` }}>
          {board.data.stages.map((st) => (
            <section key={st.id} aria-label={st.name}
              onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(st.id); } }}
              onDragLeave={() => setOver((o) => (o === st.id ? null : o))}
              onDrop={(e) => { e.preventDefault(); drop(st.id, st.kind); }}
              className={cn('flex w-68 shrink-0 flex-col rounded-xl border bg-slate-50 transition', over === st.id ? 'border-brand-400 bg-brand-50/50' : 'border-slate-200')}>
              <header className="border-b border-slate-200 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className={cn('h-2.5 w-2.5 rounded-full', STAGE_DOT[st.color] ?? STAGE_DOT.slate)} />
                  <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800">{st.name}</h2>
                  <span className="rounded-full bg-white px-2 text-xs font-medium text-slate-600 ring-1 ring-slate-200">{st.count}</span>
                </div>
                <div className="mt-0.5 min-h-4 text-xs text-slate-500">{st.sums.map((x) => money(x.amount, x.currency)).join(' + ')}</div>
              </header>
              <ul className="flex min-h-24 flex-1 flex-col gap-2 p-2">
                {st.deals.map((d) => (
                  <li key={d.id} draggable={canMove} onDragStart={(e) => { e.dataTransfer.setData('text/plain', d.id); e.dataTransfer.effectAllowed = 'move'; setDragging(d.id); }}
                    onDragEnd={() => { setDragging(null); setOver(null); }}
                    className={cn('rounded-lg border border-slate-200 bg-white p-3 shadow-sm', canMove && 'cursor-grab active:cursor-grabbing', dragging === d.id && 'opacity-50')}>
                    <DealCard d={d} />
                  </li>
                ))}
                {!st.deals.length && <li className="py-6 text-center text-xs text-slate-400">{t('deals.emptyStage')}</li>}
                {st.count > st.deals.length && <li className="text-center text-xs text-slate-500">{t('deals.more', { n: st.count - st.deals.length })}</li>}
              </ul>
            </section>
          ))}
        </div>
      </div>
      {lost && <LostReasonDialog onClose={() => setLost(null)} onConfirm={async (lostReason) => { await move.mutateAsync({ ...lost, lostReason }); }} />}
    </>
  );
}

function DealCard({ d }: { d: DealRow }) {
  const { t, i18n } = useTranslation();
  const money = useMoney();
  const overdue = d.status === 'open' && d.expectedCloseDate && d.expectedCloseDate < new Date().toISOString().slice(0, 10);
  return (
    <>
      <Link to="/deals/$id" params={{ id: d.id }} draggable={false} className="block text-sm font-medium text-slate-900 hover:text-brand-700 hover:underline">{d.title}</Link>
      {d.amount !== null && <div className="mt-1 text-sm font-semibold text-slate-700">{money(d.amount, d.currency)}</div>}
      <div className="mt-1.5 space-y-0.5 text-xs text-slate-500">
        {(d.companyName || d.contactName) && <div className="flex items-center gap-1 truncate"><Building2 className="h-3 w-3 shrink-0" />{d.companyName ?? d.contactName}</div>}
        {d.expectedCloseDate && <div className={cn('flex items-center gap-1', overdue && 'text-red-600')}><CalendarDays className="h-3 w-3 shrink-0" />{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(`${d.expectedCloseDate}T00:00`))}</div>}
        {d.ownerName && <div className="flex items-center gap-1 truncate"><User className="h-3 w-3 shrink-0" />{d.ownerName}</div>}
      </div>
      {!!d.tags.length && <div className="mt-2 flex flex-wrap gap-1">{d.tags.map((tag) => <TagBadge key={tag.id} tag={tag} />)}</div>}
      {d.status !== 'open' && <div className="mt-2"><StatusBadge status={d.status} /></div>}
      <span className="sr-only">{t('deals.stage')}: {d.stage?.name}</span>
    </>
  );
}

function ListView({ pipelineId, q, ownerId, status, page, onPage }: { pipelineId?: string; q?: string; ownerId?: string; status?: string; page: number; onPage: (n: number) => void }) {
  const { t, i18n } = useTranslation();
  const money = useMoney();
  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
  if (pipelineId) params.set('pipelineId', pipelineId);
  if (q) params.set('q', q);
  if (ownerId) params.set('ownerId', ownerId);
  if (status) params.set('status', status);
  const list = useQuery({ queryKey: ['deals', 'list', params.toString()], queryFn: () => api.get<Page<DealRow>>(`/deals?${params}`), placeholderData: keepPreviousData });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  let body;
  if (list.isPending) body = <Spinner />;
  else if (list.isError) body = <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert>;
  else if (!list.data.items.length) body = <EmptyState>{q || ownerId || status ? t('clients.nothingFound') : t('deals.empty')}</EmptyState>;
  else {
    const pages = Math.max(1, Math.ceil(list.data.total / LIMIT));
    body = (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">{t('deals.dealTitle')}</th>
              <th className="px-4 py-2.5 font-medium">{t('deals.stage')}</th>
              <th className="px-4 py-2.5 text-right font-medium">{t('deals.amount')}</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">{t('deals.company')}</th>
              <th className="hidden px-4 py-2.5 font-medium lg:table-cell">{t('deals.expectedClose')}</th>
              <th className="hidden px-4 py-2.5 font-medium sm:table-cell">{t('deals.owner')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.data.items.map((d) => (
              <tr key={d.id} className="hover:bg-slate-50">
                <td className="px-4 py-3">
                  <Link to="/deals/$id" params={{ id: d.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">{d.title}</Link>
                  {!!d.tags.length && <div className="mt-1 flex flex-wrap gap-1">{d.tags.map((tag) => <TagBadge key={tag.id} tag={tag} />)}</div>}
                </td>
                <td className="px-4 py-3">
                  <span className="inline-flex items-center gap-1.5 text-slate-700"><span className={cn('h-2 w-2 rounded-full', STAGE_DOT[d.stage?.color ?? 'slate'])} />{d.stage?.name}</span>
                  {d.status !== 'open' && <div className="mt-1"><StatusBadge status={d.status} /></div>}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right text-slate-700">{money(d.amount, d.currency)}</td>
                <td className="hidden px-4 py-3 text-slate-600 md:table-cell">{d.companyName ?? d.contactName ?? '—'}</td>
                <td className="hidden px-4 py-3 text-slate-600 lg:table-cell">{d.expectedCloseDate ? date.format(new Date(`${d.expectedCloseDate}T00:00`)) : '—'}</td>
                <td className="hidden px-4 py-3 text-slate-600 sm:table-cell">{d.ownerName ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
          <span>{t('clients.shown', { from: (page - 1) * LIMIT + 1, to: Math.min(page * LIMIT, list.data.total), total: list.data.total })}</span>
          {pages > 1 && (
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>{t('clients.prev')}</Button>
              <Button variant="ghost" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>{t('clients.next')}</Button>
            </div>
          )}
        </div>
      </div>
    );
  }
  return <Card>{body}</Card>;
}
