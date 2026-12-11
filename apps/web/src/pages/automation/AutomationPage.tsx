import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { AlertTriangle, ArrowLeft, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { AUTOMATION_EVENTS, AUTOMATION_PLACEHOLDERS, automationConditions, createAutomationRuleSchema, SHIPMENT_STATUSES } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { AutomationRule, Pipeline } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { useActiveMembers } from '../clients/common';
import { usePipelines } from '../deals/common';

const useRules = () => useQuery({ queryKey: ['automation-rules'], queryFn: () => api.get<AutomationRule[]>('/automation-rules') });
const DUE_PRESETS = [0, 1, 4, 24, 72, 168];

/** "When … happens → create a task": rules that the organization's administrators set up. */
export function AutomationPage() {
  const { t } = useTranslation();
  const rules = useRules();
  const pipelines = usePipelines();
  const [editing, setEditing] = useState<AutomationRule | 'new' | null>(null);
  return (
    <>
      <Link to="/tasks" className="mb-2 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('tasks.title')}</Link>
      <PageHeader title={t('automation.title')} subtitle={t('automation.subtitle')}
        actions={<Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />{t('automation.add')}</Button>} />
      {rules.isPending ? <Spinner /> : rules.isError ? <Alert tone="error">{errorMessage(t, rules.error)}</Alert> : !rules.data.length ? <EmptyState>{t('automation.empty')}</EmptyState> : (
        <div className="space-y-3">
          {rules.data.map((r) => <RuleCard key={r.id} rule={r} pipelines={pipelines.data ?? []} onEdit={() => setEditing(r)} />)}
        </div>
      )}
      {editing && <RuleDialog rule={editing === 'new' ? null : editing} pipelines={pipelines.data ?? []} onClose={() => setEditing(null)} />}
    </>
  );
}

function conditionsText(t: TFunction, r: Pick<AutomationRule, 'event' | 'conditions'>, pipelines: Pipeline[]) {
  const c = r.conditions;
  const out: string[] = [];
  const p = pipelines.find((x) => x.id === c.pipelineId);
  if (p) out.push(c.stageId ? t('automation.cond_stage', { pipeline: p.name, stage: p.stages.find((s) => s.id === c.stageId)?.name ?? '—' }) : t('automation.cond_pipeline', { pipeline: p.name }));
  if (c.minAmount != null) out.push(t('automation.cond_minAmount', { amount: c.minAmount.toLocaleString() }));
  if (c.shipmentStatus) out.push(t('automation.cond_shipment', { status: t(`shipping.status_${c.shipmentStatus}`) }));
  return out.join(', ');
}

function RuleCard({ rule: r, pipelines, onEdit }: { rule: AutomationRule; pipelines: Pipeline[]; onEdit: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['automation-rules'] });
  const toggle = useMutation({ mutationFn: () => api.patch(`/automation-rules/${r.id}`, { isActive: !r.isActive }), onSuccess: refresh, onError: (e) => toast(errorMessage(t, e)) });
  const remove = useMutation({ mutationFn: () => api.delete(`/automation-rules/${r.id}`), onSuccess: async () => { setConfirm(false); await refresh(); } });
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const cond = conditionsText(t, r, pipelines);
  const who = r.assignee === 'member' ? r.member?.name ?? '—' : t(`automation.assignee_${r.assignee}`);
  return (
    <Card className="p-5" data-testid="automation-rule">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><Zap className="h-5 w-5" /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">{r.name}</span>
              {r.isActive ? <Badge tone="green">{t('automation.on')}</Badge> : <Badge tone="amber">{t('automation.off')}</Badge>}
            </div>
            <p className="mt-1 text-sm text-slate-700">
              <span className="text-slate-500">{t('automation.when')}</span> {t(`automation.event_${r.event.replace('.', '_')}`)}{cond && <span className="text-slate-500"> · {cond}</span>}
            </p>
            <p className="text-sm text-slate-700"><span className="text-slate-500">{t('automation.then')}</span> {t('automation.taskFor', { title: r.title, who })}</p>
            <p className="mt-1 text-xs text-slate-500">{r.runs ? t('automation.runs', { count: r.runs, date: r.lastRunAt ? when.format(new Date(r.lastRunAt)) : '—' }) : t('automation.neverRun')}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" loading={toggle.isPending} onClick={() => toggle.mutate()}>{r.isActive ? t('automation.disable') : t('automation.enable')}</Button>
          <Button variant="ghost" size="sm" onClick={onEdit}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>
          <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" />{t('common.delete')}</Button>
        </div>
      </div>
      {r.lastError && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t('automation.lastError', { date: r.lastErrorAt ? when.format(new Date(r.lastErrorAt)) : '' })} <span className="font-mono text-xs">{r.lastError}</span></span>
        </div>
      )}
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={t('automation.deleteConfirm', { name: r.name })} confirmLabel={t('common.delete')}
        onConfirm={() => remove.mutate()} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} />
    </Card>
  );
}

function RuleDialog({ rule, pipelines, onClose }: { rule: AutomationRule | null; pipelines: Pipeline[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const members = useActiveMembers();
  const [v, setV] = useState({
    name: rule?.name ?? '', event: rule?.event ?? 'deal.won', title: rule?.title ?? '', description: rule?.description ?? '',
    assignee: rule?.assignee ?? 'owner', memberId: rule?.memberId ?? '', dueInHours: rule?.dueInHours ?? 24, priority: rule?.priority ?? 2, isActive: rule?.isActive ?? true,
    pipelineId: rule?.conditions.pipelineId ?? '', stageId: rule?.conditions.stageId ?? '', minAmount: rule?.conditions.minAmount != null ? String(rule.conditions.minAmount) : '',
    shipmentStatus: rule?.conditions.shipmentStatus ?? '',
  });
  const used = automationConditions(v.event);
  const pipeline = pipelines.find((p) => p.id === v.pipelineId);
  const form = useForm(createAutomationRuleSchema, async (d) => {
    if (rule) await api.patch(`/automation-rules/${rule.id}`, d);
    else await api.post('/automation-rules', d);
    toast(t('common.saved'));
    await qc.invalidateQueries({ queryKey: ['automation-rules'] });
    onClose();
  });
  const f = form.fields;
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const amount = v.minAmount.trim() ? Number(v.minAmount.replace(',', '.').replace(/\s/g, '')) : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={rule ? t('automation.edit') : t('automation.add')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="rule-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="rule-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({
        name: v.name, event: v.event, title: v.title, description: v.description || null, assignee: v.assignee, memberId: v.assignee === 'member' ? v.memberId || null : null,
        dueInHours: v.dueInHours || null, priority: Number(v.priority), isActive: v.isActive,
        conditions: {
          pipelineId: used.includes('pipelineId') ? v.pipelineId || null : null, stageId: used.includes('stageId') && v.pipelineId ? v.stageId || null : null,
          minAmount: used.includes('minAmount') ? amount : null, shipmentStatus: used.includes('shipmentStatus') ? v.shipmentStatus || null : null,
        },
      }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('automation.name')} error={f.name}>{(p) => <Input {...p} value={v.name} maxLength={200} onChange={set('name')} autoFocus placeholder={t('automation.namePlaceholder')} />}</Field>
        <Field label={t('automation.event')} error={f.event}>{(p) => (
          <Select {...p} value={v.event} onChange={set('event')}>
            {AUTOMATION_EVENTS.map((e) => <option key={e} value={e}>{t(`automation.event_${e.replace('.', '_')}`)}</option>)}
          </Select>
        )}</Field>
        {used.length > 0 && (
          <div className="space-y-3 rounded-lg bg-slate-50 p-3">
            <p className="text-sm font-medium text-slate-700">{t('automation.conditions')}</p>
            {used.includes('pipelineId') && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('automation.pipeline')}>{(p) => (
                  <Select {...p} value={v.pipelineId} onChange={(e) => setV({ ...v, pipelineId: e.target.value, stageId: '' })}>
                    <option value="">{t('automation.anyPipeline')}</option>
                    {pipelines.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </Select>
                )}</Field>
                <Field label={t('automation.stage')}>{(p) => (
                  <Select {...p} value={v.stageId} onChange={set('stageId')} disabled={!pipeline}>
                    <option value="">{t('automation.anyStage')}</option>
                    {pipeline?.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                )}</Field>
              </div>
            )}
            {used.includes('minAmount') && (
              <Field label={t('automation.minAmount')} optional={t('common.optional')} error={f['conditions.minAmount']}>{(p) => <Input {...p} inputMode="decimal" value={v.minAmount} onChange={set('minAmount')} />}</Field>
            )}
            {used.includes('shipmentStatus') && (
              <Field label={t('automation.shipmentStatus')}>{(p) => (
                <Select {...p} value={v.shipmentStatus} onChange={set('shipmentStatus')}>
                  <option value="">{t('automation.anyStatus')}</option>
                  {SHIPMENT_STATUSES.map((s) => <option key={s} value={s}>{t(`shipping.status_${s}`)}</option>)}
                </Select>
              )}</Field>
            )}
          </div>
        )}
        <Field label={t('automation.taskTitle')} error={f.title} hint={t('automation.placeholders', { list: AUTOMATION_PLACEHOLDERS.join(' ') })}>{(p) => (
          <Input {...p} value={v.title} maxLength={300} onChange={set('title')} placeholder={t('automation.taskTitlePlaceholder', { client: '{{client}}' })} />
        )}</Field>
        <Field label={t('automation.taskDescription')} optional={t('common.optional')} error={f.description}>{(p) => <Textarea {...p} value={v.description} onChange={set('description')} />}</Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('automation.assignee')}>{(p) => (
            <Select {...p} value={v.assignee} onChange={set('assignee')}>
              {(['owner', 'actor', 'member'] as const).map((a) => <option key={a} value={a}>{t(`automation.assignee_${a}`)}</option>)}
            </Select>
          )}</Field>
          {v.assignee === 'member' && (
            <Field label={t('automation.member')} error={f.memberId}>{(p) => (
              <Select {...p} value={v.memberId} onChange={set('memberId')}>
                <option value="">—</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
              </Select>
            )}</Field>
          )}
          <Field label={t('automation.due')}>{(p) => (
            <Select {...p} value={String(v.dueInHours)} onChange={(e) => setV({ ...v, dueInHours: Number(e.target.value) })}>
              {[...new Set([...DUE_PRESETS, v.dueInHours])].sort((a, b) => a - b).map((h) => <option key={h} value={h}>{h ? t('automation.dueIn', { count: h }) : t('automation.noDue')}</option>)}
            </Select>
          )}</Field>
          <Field label={t('tasks.priority')}>{(p) => (
            <Select {...p} value={String(v.priority)} onChange={(e) => setV({ ...v, priority: Number(e.target.value) })}>
              {[1, 2, 3].map((n) => <option key={n} value={n}>{t(`tasks.priority_${n}`)}</option>)}
            </Select>
          )}</Field>
        </div>
        <p className="text-xs text-slate-500">{t('automation.assigneeHint')}</p>
        <Checkbox label={t('automation.on')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
      </form>
    </Dialog>
  );
}
