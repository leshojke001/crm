import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlarmClock, Briefcase, Building2, Pencil, Plus, Trash2, User } from 'lucide-react';
import { createTaskSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Page, Task } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { cn } from '@/lib/utils';
import { useActiveMembers } from '../clients/common';
import { searchCompanies, searchContacts, searchDeals } from '../deals/common';

/** "2026-12-10T14:30" in local time for <input type="datetime-local">. */
export function toLocalInput(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

type Links = { company?: PickerItem; contact?: PickerItem; deal?: PickerItem };

/** Refreshes everything that shows tasks (lists, record sections, the reminders bell). */
export function useInvalidateTasks() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['tasks'] }), qc.invalidateQueries({ queryKey: ['reminders'] })]);
}

export function TaskDialog({ item, preset, onClose }: { item: Task | null; preset?: Links; onClose: () => void }) {
  const { t } = useTranslation();
  const { me, can } = useSession();
  const toast = useToast();
  const members = useActiveMembers();
  const refresh = useInvalidateTasks();
  const [v, setV] = useState({
    title: item?.title ?? '', description: item?.description ?? '', priority: String(item?.priority ?? 2),
    dueAt: toLocalInput(item?.dueAt ?? null), remindAt: toLocalInput(item?.remindAt ?? null),
    assigneeId: item ? item.assigneeId ?? '' : me?.current?.memberId ?? '',
  });
  const [company, setCompany] = useState<PickerItem | null>(item?.company ? { id: item.company.id, label: item.company.name ?? '—' } : preset?.company ?? null);
  const [contact, setContact] = useState<PickerItem | null>(item?.contact ? { id: item.contact.id, label: item.contact.name ?? '—' } : preset?.contact ?? null);
  const [deal, setDeal] = useState<PickerItem | null>(item?.deal ? { id: item.deal.id, label: item.deal.title ?? '—' } : preset?.deal ?? null);
  const form = useForm(createTaskSchema, async (d) => {
    if (item) await api.patch(`/tasks/${item.id}`, d); else await api.post('/tasks', d);
    await refresh();
    toast(t('common.saved'));
    onClose();
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const submit = (e: React.FormEvent) => void form.handle({
    title: v.title, description: v.description.trim() || null, priority: Number(v.priority), dueAt: fromLocalInput(v.dueAt), remindAt: fromLocalInput(v.remindAt),
    assigneeId: v.assigneeId || null, companyId: company?.id ?? null, contactId: contact?.id ?? null, dealId: deal?.id ?? null,
  }, e);
  const f = form.fields;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={item ? t('tasks.edit') : t('tasks.add')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="task-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="task-form" noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        <div className="sm:col-span-2"><Field label={t('tasks.taskTitle')} error={f.title}>{(p) => <Input {...p} value={v.title} onChange={set('title')} autoFocus />}</Field></div>
        <Field label={t('tasks.due')} error={f.dueAt} optional={t('common.optional')}>{(p) => <Input {...p} type="datetime-local" value={v.dueAt} onChange={set('dueAt')} />}</Field>
        <Field label={t('tasks.remind')} error={f.remindAt} optional={t('common.optional')}>{(p) => <Input {...p} type="datetime-local" value={v.remindAt} onChange={set('remindAt')} />}</Field>
        {members.length > 0 && (
          <Field label={t('tasks.assignee')} error={f.assigneeId}>{(p) => <Select {...p} value={v.assigneeId} onChange={set('assigneeId')}>
            <option value="">{t('tasks.unassigned')}</option>{members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}</Select>}</Field>
        )}
        <Field label={t('tasks.priority')}>{(p) => <Select {...p} value={v.priority} onChange={set('priority')}>
          {[1, 2, 3].map((n) => <option key={n} value={n}>{t(`tasks.priority_${n}`)}</option>)}</Select>}</Field>
        {can('crm.client.read') && <>
          <Field label={t('deals.company')} error={f.companyId} optional={t('common.optional')}>{(p) => <RecordPicker id={p.id} queryKey="companies" value={company} onChange={setCompany} search={searchCompanies} />}</Field>
          <Field label={t('deals.contact')} error={f.contactId} optional={t('common.optional')}>{(p) => <RecordPicker id={p.id} queryKey="contacts" value={contact} onChange={setContact} search={(q) => searchContacts(q, t('clients.unnamed'))} />}</Field>
        </>}
        {can('crm.deal.read') && (
          <Field label={t('nav.deals')} error={f.dealId} optional={t('common.optional')}>{(p) => <RecordPicker id={p.id} queryKey="deals" value={deal} onChange={setDeal} search={searchDeals} />}</Field>
        )}
        <div className="sm:col-span-2"><Field label={t('tasks.description')} optional={t('common.optional')}>{(p) => <Textarea {...p} value={v.description} onChange={set('description')} />}</Field></div>
      </form>
    </Dialog>
  );
}

/** One task line with a "done" checkbox, links and actions. */
export function TaskItem({ task, showLinks = true }: { task: Task; showLinks?: boolean }) {
  const { t, i18n } = useTranslation();
  const refresh = useInvalidateTasks();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const toggle = useMutation({
    mutationFn: () => api.patch(`/tasks/${task.id}`, { status: task.status === 'done' ? 'open' : 'done' }),
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: () => api.delete(`/tasks/${task.id}`), onSuccess: refresh });
  const when = task.dueAt ? new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(task.dueAt)) : null;
  const done = task.status === 'done';
  return (
    <li className="flex items-start gap-3 py-3">
      <input type="checkbox" checked={done} disabled={!task.canEdit || toggle.isPending || task.status === 'canceled'} onChange={() => toggle.mutate()}
        aria-label={done ? t('tasks.reopen') : t('tasks.complete')} title={done ? t('tasks.reopen') : t('tasks.complete')}
        className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 text-brand-600 focus:ring-brand-500" />
      <div className="min-w-0 flex-1">
        <div className={cn('text-sm font-medium text-slate-900', done && 'text-slate-400 line-through')}>
          {task.title}
          {task.priority === 1 && !done && <Badge tone="red" className="ml-2">{t('tasks.priority_1')}</Badge>}
          {task.status === 'canceled' && <Badge className="ml-2">{t('tasks.status_canceled')}</Badge>}
        </div>
        {task.description && <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap text-xs text-slate-500">{task.description}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
          {when && <span className={cn('inline-flex items-center gap-1', task.overdue && 'font-medium text-red-600')}><AlarmClock className="h-3 w-3" />{when}{task.overdue && ` · ${t('tasks.overdue')}`}</span>}
          <span className="inline-flex items-center gap-1"><User className="h-3 w-3" />{task.assigneeName ?? t('tasks.unassigned')}</span>
          {showLinks && task.company && <Link to="/clients/companies/$id" params={{ id: task.company.id }} className="inline-flex items-center gap-1 text-brand-600 hover:underline"><Building2 className="h-3 w-3" />{task.company.name}</Link>}
          {showLinks && task.contact && <Link to="/clients/contacts/$id" params={{ id: task.contact.id }} className="inline-flex items-center gap-1 text-brand-600 hover:underline"><User className="h-3 w-3" />{task.contact.name}</Link>}
          {showLinks && task.deal && <Link to="/deals/$id" params={{ id: task.deal.id }} className="inline-flex items-center gap-1 text-brand-600 hover:underline"><Briefcase className="h-3 w-3" />{task.deal.title}</Link>}
        </div>
        {(toggle.error || remove.error) && <p className="mt-1 text-xs text-red-600">{errorMessage(t, toggle.error ?? remove.error)}</p>}
      </div>
      <div className="flex shrink-0 gap-1">
        {task.canEdit && <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /></Button>}
        {task.canDelete && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" /></Button>}
      </div>
      {editing && <TaskDialog item={task} onClose={() => setEditing(false)} />}
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={t('tasks.deleteConfirm', { name: task.title })} confirmLabel={t('common.delete')}
        loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} onConfirm={() => remove.mutate()} />
    </li>
  );
}

/** Open tasks of a company, contact or deal, shown on its card. */
export function TasksSection({ filter, preset, canCreate }: { filter: 'companyId' | 'contactId' | 'dealId'; preset: Links; canCreate: boolean }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const id = (filter === 'companyId' ? preset.company : filter === 'contactId' ? preset.contact : preset.deal)!.id;
  const [adding, setAdding] = useState(false);
  const q = useQuery({ queryKey: ['tasks', filter, id], queryFn: () => api.get<Page<Task>>(`/tasks?${filter}=${id}&status=open&limit=50`), enabled: can('task.task.read') });
  if (!can('task.task.read')) return null;
  return (
    <Card className="p-5">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t('tasks.tasksOf')}{q.data ? ` · ${q.data.total}` : ''}</h2>
        {canCreate && can('task.task.create') && <Button variant="ghost" size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" />{t('tasks.addForRecord')}</Button>}
      </div>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : !q.data.items.length ? <p className="py-2 text-sm text-slate-400">{t('tasks.empty')}</p> : (
        <ul className="divide-y divide-slate-100">{q.data.items.map((x) => <TaskItem key={x.id} task={x} showLinks={false} />)}</ul>
      )}
      {adding && <TaskDialog item={null} preset={preset} onClose={() => setAdding(false)} />}
    </Card>
  );
}
