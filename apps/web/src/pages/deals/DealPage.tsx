import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check, Pencil, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Alert, Card, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Deal } from '@/lib/types';
import { cn } from '@/lib/utils';
import { InfoRow, TagBadge } from '../clients/common';
import { Timeline } from '../clients/Timeline';
import { TasksSection } from '../tasks/common';
import { OrdersSection } from '../orders/common';
import { DealDialog, LostReasonDialog, STAGE_DOT, StatusBadge, useMoney, usePipelines } from './common';

export function DealPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams({ strict: false }) as { id: string };
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const money = useMoney();
  const pipelines = usePipelines();
  const q = useQuery({ queryKey: ['deals', 'card', id], queryFn: () => api.get<Deal>(`/deals/${id}`) });
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [lostTo, setLostTo] = useState<string | null>(null);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['deals'] }), qc.invalidateQueries({ queryKey: ['pipelines'] })]);
  const move = useMutation({
    mutationFn: (m: { stageId: string; lostReason?: string | null }) => api.post<Deal>(`/deals/${id}/move`, { stageId: m.stageId, lostReason: m.lostReason ?? null }),
    onSuccess: async () => { toast(t('deals.moved')); await refresh(); },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/deals/${id}`),
    onSuccess: async () => { await refresh(); toast(t('clients.deleted')); void navigate({ to: '/deals' }); },
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const d = q.data;
  const pipeline = pipelines.data?.find((p) => p.id === d.pipelineId);
  const stages = pipeline?.stages ?? [];
  const currentIdx = stages.findIndex((s) => s.id === d.stageId);
  const won = stages.find((s) => s.kind === 'won');
  const lost = stages.find((s) => s.kind === 'lost');
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const dateTime = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const goTo = (stageId: string, kind: string) => { if (stageId === d.stageId) return; if (kind === 'lost') setLostTo(stageId); else move.mutate({ stageId }); };
  const company = d.companyId ? { id: d.companyId, label: d.companyName ?? '—' } : undefined;
  const contact = d.contactId ? { id: d.contactId, label: d.contactName ?? '—' } : undefined;

  return (
    <>
      <div className="mb-6">
        <Link to="/deals" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('deals.backToDeals')}</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-slate-900">{d.title}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={d.status} />
              {d.amount !== null && <span className="text-lg font-semibold text-slate-800">{money(d.amount, d.currency)}</span>}
              {d.tags.map((tag) => <TagBadge key={tag.id} tag={tag} />)}
            </div>
          </div>
          <div className="flex gap-2">
            {d.canEdit && d.status === 'open' && won && <Button variant="secondary" onClick={() => goTo(won.id, 'won')} loading={move.isPending}><Check className="h-4 w-4 text-emerald-600" />{t('deals.status_won')}</Button>}
            {d.canEdit && d.status === 'open' && lost && <Button variant="secondary" onClick={() => goTo(lost.id, 'lost')}><X className="h-4 w-4 text-red-600" />{t('deals.status_lost')}</Button>}
            {d.canEdit && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>}
            {d.canDelete && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" /></Button>}
          </div>
        </div>
      </div>
      {move.error && <Alert tone="error" className="mb-4">{errorMessage(t, move.error)}</Alert>}
      {!d.canEdit && <Alert tone="info" className="mb-4">{t('clients.readOnly')}</Alert>}
      {stages.length > 0 && (
        <nav aria-label={t('deals.stage')} className="mb-6 overflow-x-auto">
          <ol className="flex min-w-max gap-1">
            {stages.map((s, i) => {
              const active = s.id === d.stageId;
              const passed = d.status === 'open' ? i < currentIdx && s.kind === 'open' : s.kind === 'open';
              return (
                <li key={s.id}>
                  <button type="button" disabled={!d.canEdit || active || move.isPending} onClick={() => goTo(s.id, s.kind)} aria-current={active ? 'step' : undefined}
                    title={d.canEdit && !active ? t('deals.moveTo') : undefined}
                    className={cn('flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm transition',
                      active ? (s.kind === 'won' ? 'border-emerald-600 bg-emerald-600 text-white' : s.kind === 'lost' ? 'border-red-600 bg-red-600 text-white' : 'border-brand-600 bg-brand-600 text-white')
                        : passed ? 'border-brand-200 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-slate-600',
                      d.canEdit && !active && 'hover:border-slate-400')}>
                    <span className={cn('h-2 w-2 rounded-full', STAGE_DOT[s.color] ?? STAGE_DOT.slate)} />{s.name}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      )}
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-2">
          <Card className="p-5">
            <dl className="divide-y divide-slate-50">
              <InfoRow label={t('deals.pipeline')}>{pipeline?.name ?? '—'}</InfoRow>
              <InfoRow label={t('deals.stage')}>{d.stage?.name}</InfoRow>
              {d.companyId && <InfoRow label={t('deals.company')}><Link to="/clients/companies/$id" params={{ id: d.companyId }} className="text-brand-600 hover:underline">{d.companyName}</Link></InfoRow>}
              {d.contactId && <InfoRow label={t('deals.contact')}><Link to="/clients/contacts/$id" params={{ id: d.contactId }} className="text-brand-600 hover:underline">{d.contactName}</Link></InfoRow>}
              {d.expectedCloseDate && <InfoRow label={t('deals.expectedClose')}>{date.format(new Date(`${d.expectedCloseDate}T00:00`))}</InfoRow>}
              {d.closedAt && <InfoRow label={t('deals.closedAt')}>{date.format(new Date(d.closedAt))}</InfoRow>}
              {d.status === 'lost' && d.lostReason && <InfoRow label={t('deals.lostReason')}>{d.lostReason}</InfoRow>}
              {d.source && <InfoRow label={t('deals.source')}>{d.source}</InfoRow>}
              <InfoRow label={t('deals.owner')}>{d.ownerName ?? t('clients.notSet')}</InfoRow>
              <InfoRow label={t('deals.created')}>{date.format(new Date(d.createdAt))}{d.createdByName && ` · ${d.createdByName}`}</InfoRow>
            </dl>
            {d.description && <p className="mt-3 whitespace-pre-wrap border-t border-slate-100 pt-3 text-sm text-slate-700">{d.description}</p>}
          </Card>
          <TasksSection filter="dealId" preset={{ deal: { id: d.id, label: d.title }, company, contact }} canCreate={d.canEdit} />
          <OrdersSection filter="dealId" id={d.id} />
          <Card className="p-5">
            <h2 className="mb-3 font-semibold text-slate-900">{t('deals.history')}</h2>
            <ol className="space-y-2 text-sm">
              {d.history.map((h, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <span className="text-slate-800">{h.from ? t('deals.movedFrom', { from: h.from, to: h.to }) : t('deals.created_in', { stage: h.to })}</span>
                  <span className="text-xs leading-5 text-slate-500">{dateTime.format(new Date(h.at))}{h.by && ` · ${h.by}`}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <div className="lg:col-span-3"><Timeline refKey="dealId" id={id} canWrite={d.canEdit} /></div>
      </div>
      {editing && <DealDialog item={d} onClose={() => setEditing(false)} />}
      {lostTo && <LostReasonDialog onClose={() => setLostTo(null)} onConfirm={async (lostReason) => { await move.mutateAsync({ stageId: lostTo, lostReason }); }} />}
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={t('deals.deleteConfirm', { name: d.title })} confirmLabel={t('common.delete')}
        loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} onConfirm={() => remove.mutate()} />
    </>
  );
}
