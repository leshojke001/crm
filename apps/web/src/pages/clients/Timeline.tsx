import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Mail, MapPin, MessageSquare, Phone, Pin, PinOff, StickyNote, Trash2, Users } from 'lucide-react';
import { ACTIVITY_KINDS, createActivitySchema, createNoteSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Card, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Timeline as TL, TimelineEntry } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { RecordingButton } from '../telephony/common';

const ICONS: Record<string, typeof Phone> = { call: Phone, email: Mail, meeting: Users, message: MessageSquare, visit: MapPin };

/** Notes and interaction history of one company or contact. */
export function Timeline({ refKey, id, canWrite }: { refKey: 'companyId' | 'contactId' | 'dealId'; id: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ['timeline', refKey, id];
  const q = useInfiniteQuery({
    queryKey: key,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api.get<TL>(`/timeline?${refKey}=${id}&limit=30${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    getNextPageParam: (last) => last.nextBefore,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const remove = useMutation({
    mutationFn: (e: TimelineEntry) => api.delete(`/${e.type === 'note' ? 'notes' : 'activities'}/${e.id}`),
    onSuccess: refresh,
  });
  const pin = useMutation({ mutationFn: (e: TimelineEntry) => api.patch(`/notes/${e.id}`, { isPinned: !e.isPinned }), onSuccess: refresh });

  const pinned = q.data?.pages[0]?.pinned ?? [];
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Card className="p-5">
      <h2 className="mb-3 font-semibold text-slate-900">{t('clients.timeline')}</h2>
      {canWrite && <Composer refKey={refKey} id={id} onDone={refresh} />}
      {(remove.error || pin.error) && <Alert tone="error" className="mt-3">{errorMessage(t, remove.error ?? pin.error)}</Alert>}
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : (
        <ol className="mt-4 space-y-3">
          {[...pinned, ...items].map((e) => (
            <Entry key={`${e.type}-${e.id}`} e={e} canPin={canWrite && e.type === 'note'} onPin={() => pin.mutate(e)} onDelete={() => remove.mutate(e)} />
          ))}
          {!pinned.length && !items.length && <li className="py-6 text-center text-sm text-slate-400">{t('clients.noHistory')}</li>}
        </ol>
      )}
      {q.hasNextPage && <Button variant="ghost" className="mt-3 w-full" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('clients.older')}</Button>}
    </Card>
  );
}

function Entry({ e, canPin, onPin, onDelete }: { e: TimelineEntry; canPin: boolean; onPin: () => void; onDelete: () => void }) {
  const { t, i18n } = useTranslation();
  const Icon = e.type === 'note' ? StickyNote : ICONS[e.kind ?? ''] ?? MessageSquare;
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(e.at));
  return (
    <li className={`flex gap-3 rounded-lg border p-3 ${e.isPinned ? 'border-amber-200 bg-amber-50/50' : 'border-slate-100'}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
          {e.type === 'activity' && <span className="font-medium text-slate-700">{t(`clients.kind_${e.kind}`)}{e.direction && ` · ${t(`clients.dir_${e.direction}`)}`}{e.durationMin ? ` · ${t('clients.minutes', { n: e.durationMin })}` : ''}</span>}
          {e.isPinned && <span className="font-medium text-amber-700">{t('clients.pinned')}</span>}
          <span>{when}</span>{e.authorName && <span>· {e.authorName}</span>}
        </div>
        {e.subject && <div className="mt-1 text-sm font-medium text-slate-900">{e.subject}</div>}
        {e.body && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{e.body}</p>}
        {e.meta?.callId && e.meta.status === 'answered' && <div className="mt-1 -ml-3"><RecordingButton callId={e.meta.callId} /></div>}
      </div>
      <div className="flex shrink-0 gap-1">
        {canPin && <Button variant="ghost" size="icon" aria-label={e.isPinned ? t('clients.unpin') : t('clients.pin')} onClick={onPin}>{e.isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}</Button>}
        {e.canDelete && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={onDelete}><Trash2 className="h-4 w-4" /></Button>}
      </div>
    </li>
  );
}

function localNow() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function Composer({ refKey, id, onDone }: { refKey: 'companyId' | 'contactId' | 'dealId'; id: string; onDone: () => Promise<void> }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'note' | 'activity'>('note');
  const [note, setNote] = useState('');
  const [a, setA] = useState({ kind: 'call', direction: 'out', subject: '', body: '', occurredAt: localNow(), durationMin: '' });
  const noteForm = useForm(createNoteSchema, async (d) => { await api.post('/notes', d); setNote(''); await onDone(); });
  const actForm = useForm(createActivitySchema, async (d) => {
    await api.post('/activities', d);
    setA({ ...a, subject: '', body: '', occurredAt: localNow(), durationMin: '' });
    await onDone();
  });
  const set = (k: keyof typeof a) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setA({ ...a, [k]: e.target.value });
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <Tabs<'note' | 'activity'> value={mode} onChange={setMode} tabs={[{ id: 'note', label: t('clients.addNote') }, { id: 'activity', label: t('clients.addActivity') }]} />
      {mode === 'note' ? (
        <form noValidate className="space-y-2" onSubmit={(e) => void noteForm.handle({ [refKey]: id, body: note }, e)}>
          {noteForm.error && <Alert tone="error">{noteForm.error}</Alert>}
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('clients.notePlaceholder')} aria-label={t('clients.addNote')} />
          <div className="flex justify-end"><Button type="submit" size="sm" loading={noteForm.pending} disabled={!note.trim()}>{t('common.save')}</Button></div>
        </form>
      ) : (
        <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void actForm.handle({
          [refKey]: id, kind: a.kind, direction: ['call', 'email', 'message'].includes(a.kind) ? a.direction : null, subject: a.subject || null, body: a.body || null,
          occurredAt: new Date(a.occurredAt).toISOString(), durationMin: a.durationMin ? Number(a.durationMin) : null,
        }, e)}>
          {actForm.error && <Alert tone="error" className="sm:col-span-2">{actForm.error}</Alert>}
          <Field label={t('clients.activityKind')}>{(p) => <Select {...p} value={a.kind} onChange={set('kind')}>{ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{t(`clients.kind_${k}`)}</option>)}</Select>}</Field>
          {['call', 'email', 'message'].includes(a.kind) ? (
            <Field label={t('clients.direction')}>{(p) => <Select {...p} value={a.direction} onChange={set('direction')}>
              <option value="out">{t('clients.dir_out')}</option><option value="in">{t('clients.dir_in')}</option></Select>}</Field>
          ) : <div className="hidden sm:block" />}
          <Field label={t('clients.occurredAt')}>{(p) => <Input {...p} type="datetime-local" value={a.occurredAt} onChange={set('occurredAt')} />}</Field>
          <Field label={t('clients.durationMin')} error={actForm.fields.durationMin} optional={t('common.optional')}>{(p) => <Input {...p} type="number" min={0} value={a.durationMin} onChange={set('durationMin')} />}</Field>
          <div className="sm:col-span-2"><Field label={t('clients.subject')} optional={t('common.optional')}>{(p) => <Input {...p} value={a.subject} onChange={set('subject')} />}</Field></div>
          <div className="sm:col-span-2"><Field label={t('clients.result')} optional={t('common.optional')}>{(p) => <Textarea {...p} value={a.body} onChange={set('body')} />}</Field></div>
          <div className="flex justify-end sm:col-span-2"><Button type="submit" size="sm" loading={actForm.pending}>{t('common.save')}</Button></div>
        </form>
      )}
    </div>
  );
}
