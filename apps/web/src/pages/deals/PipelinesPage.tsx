import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowLeft, ArrowUp, Pencil, Plus, Trash2, X } from 'lucide-react';
import { createPipelineSchema, STAGE_COLORS, STAGE_KINDS, SUPPORTED_CURRENCIES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Pipeline, StageKind } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useForm } from '@/lib/use-form';
import { STAGE_DOT, usePipelines } from './common';

export function PipelinesPage() {
  const { t } = useTranslation();
  const pipelines = usePipelines();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<Pipeline | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Pipeline | null>(null);
  const remove = useMutation({
    mutationFn: (p: Pipeline) => api.delete(`/pipelines/${p.id}`),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['pipelines'] }); toast(t('clients.deleted')); setDeleting(null); },
  });
  return (
    <>
      <Link to="/deals" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('deals.backToDeals')}</Link>
      <PageHeader title={t('deals.pipelinesTitle')} subtitle={t('deals.pipelinesHint')}
        actions={<Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />{t('deals.addPipeline')}</Button>} />
      {pipelines.isPending ? <Spinner /> : pipelines.isError ? <Alert tone="error">{errorMessage(t, pipelines.error)}</Alert> : (
        <div className="space-y-4">
          {pipelines.data.map((p) => (
            <Card key={p.id} className="p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="font-semibold text-slate-900">{p.name}</h2>
                  {p.isDefault && <Badge tone="brand">{t('deals.default')}</Badge>}
                  <span className="text-xs text-slate-500">{p.currency ?? t('deals.baseCurrency')}</span>
                </div>
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(p)}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>
                  {!p.isDefault && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDeleting(p)}><Trash2 className="h-4 w-4" /></Button>}
                </div>
              </div>
              <ol className="flex flex-wrap gap-2">
                {p.stages.map((s) => (
                  <li key={s.id} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-sm text-slate-700">
                    <span className={cn('h-2 w-2 rounded-full', STAGE_DOT[s.color] ?? STAGE_DOT.slate)} />{s.name}
                    {s.kind !== 'open' && <span className="text-xs text-slate-400">· {t(`deals.kind_${s.kind}`)}</span>}
                    {s.dealCount > 0 && <span className="text-xs text-slate-400">· {s.dealCount}</span>}
                  </li>
                ))}
              </ol>
            </Card>
          ))}
        </div>
      )}
      {editing && <PipelineDialog item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)} title={t('deals.deletePipeline', { name: deleting?.name })} confirmLabel={t('common.delete')}
        loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} onConfirm={() => deleting && remove.mutate(deleting)} />
    </>
  );
}

interface StageDraft { key: string; id?: string; name: string; kind: StageKind; probability: string; color: string; dealCount: number }
let seq = 0;

function PipelineDialog({ item, onClose }: { item: Pipeline | null; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(item?.name ?? '');
  const [currency, setCurrency] = useState(item?.currency ?? '');
  const [isDefault, setIsDefault] = useState(item?.isDefault ?? false);
  const [stages, setStages] = useState<StageDraft[]>(() => item
    ? item.stages.map((s) => ({ key: s.id, id: s.id, name: s.name, kind: s.kind, probability: s.probability == null ? '' : String(s.probability), color: s.color, dealCount: s.dealCount }))
    : [
      { key: 'n1', name: t('deals.kind_open'), kind: 'open', probability: '', color: 'blue', dealCount: 0 },
      { key: 'n2', name: t('deals.kind_won'), kind: 'won', probability: '100', color: 'green', dealCount: 0 },
      { key: 'n3', name: t('deals.kind_lost'), kind: 'lost', probability: '0', color: 'red', dealCount: 0 },
    ]);
  const form = useForm(createPipelineSchema, async (d) => {
    if (item) await api.patch(`/pipelines/${item.id}`, d); else await api.post('/pipelines', d);
    await qc.invalidateQueries({ queryKey: ['pipelines'] });
    await qc.invalidateQueries({ queryKey: ['deals'] });
    toast(t('common.saved'));
    onClose();
  });
  const patch = (i: number, p: Partial<StageDraft>) => setStages(stages.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const swap = (i: number, j: number) => { const n = [...stages]; [n[i], n[j]] = [n[j]!, n[i]!]; setStages(n); };
  const submit = (e: React.FormEvent) => void form.handle({
    name, currency: currency || null, isDefault,
    stages: stages.map((s) => ({ ...(s.id && { id: s.id }), name: s.name, kind: s.kind, color: s.color, probability: s.probability === '' ? null : Number(s.probability) })),
  }, e);
  const f = form.fields;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={item ? item.name : t('deals.addPipeline')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="pipeline-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="pipeline-form" noValidate onSubmit={submit} className="space-y-4">
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('deals.pipelineName')} error={f.name}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus />}</Field>
          <Field label={t('deals.currency')}>{(p) => <Select {...p} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option value="">{t('deals.baseCurrency')}</option>{SUPPORTED_CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select>}</Field>
        </div>
        {!item?.isDefault && <Checkbox label={t('deals.makeDefault')} checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />}
        <div>
          <div className="mb-2 text-sm font-medium text-slate-700">{t('deals.stages')}</div>
          {f.stages && <p className="mb-2 text-sm text-red-600">{f.stages}</p>}
          <ol className="space-y-2">
            {stages.map((s, i) => (
              <li key={s.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 p-2">
                <button type="button" title={t('clients.color')} aria-label={`${t('clients.color')}: ${s.color}`}
                  onClick={() => patch(i, { color: STAGE_COLORS[(STAGE_COLORS.indexOf(s.color as never) + 1) % STAGE_COLORS.length]! })}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100"><span className={cn('h-4 w-4 rounded-full', STAGE_DOT[s.color] ?? STAGE_DOT.slate)} /></button>
                <Input className="h-9 min-w-40 flex-1" value={s.name} onChange={(e) => patch(i, { name: e.target.value })} aria-label={t('deals.stageName')} aria-invalid={!!f[`stages.${i}.name`]} />
                <Select className="h-9 w-auto" value={s.kind} onChange={(e) => patch(i, { kind: e.target.value as StageKind })} aria-label={t('deals.kind')} disabled={s.dealCount > 0}>
                  {STAGE_KINDS.map((k) => <option key={k} value={k}>{t(`deals.kind_${k}`)}</option>)}
                </Select>
                <Input className="h-9 w-20" type="number" min={0} max={100} value={s.probability} onChange={(e) => patch(i, { probability: e.target.value })} aria-label={t('deals.probability')} placeholder="%" />
                <div className="flex">
                  <Button variant="ghost" size="icon" aria-label={t('deals.moveUp')} disabled={i === 0} onClick={() => swap(i, i - 1)}><ArrowUp className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label={t('deals.moveDown')} disabled={i === stages.length - 1} onClick={() => swap(i, i + 1)}><ArrowDown className="h-4 w-4" /></Button>
                  <Button variant="danger-ghost" size="icon" aria-label={t('deals.removeStage')} title={s.dealCount > 0 ? t('deals.dealCount', { n: s.dealCount }) : t('deals.removeStage')}
                    disabled={s.dealCount > 0 || stages.length <= 3} onClick={() => setStages(stages.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
                </div>
              </li>
            ))}
          </ol>
          <Button variant="ghost" size="sm" className="mt-2" disabled={stages.length >= 20}
            onClick={() => { const at = stages.findIndex((s) => s.kind !== 'open'); const n = [...stages]; n.splice(at === -1 ? n.length : at, 0, { key: `x${++seq}`, name: '', kind: 'open', probability: '', color: 'slate', dealCount: 0 }); setStages(n); }}>
            <Plus className="h-4 w-4" />{t('deals.addStage')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
