import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Copy, KeyRound, List, Pencil, Plus, Send, Trash2, Webhook as WebhookIcon } from 'lucide-react';
import { createWebhookSchema, WEBHOOK_EVENTS, WEBHOOK_GROUPS } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Webhook, WebhookDelivery } from '@/lib/types';
import { useForm } from '@/lib/use-form';

const useWebhooks = () => useQuery({ queryKey: ['webhooks'], queryFn: () => api.get<Webhook[]>('/webhooks') });

/** Webhooks: andQ posts events (new order, payment…) to other systems, signed with a secret. */
export function WebhooksPanel() {
  const { t } = useTranslation();
  const list = useWebhooks();
  const [editing, setEditing] = useState<Webhook | 'new' | null>(null);
  const [secret, setSecret] = useState<Webhook | null>(null);
  const [log, setLog] = useState<Webhook | null>(null);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <p className="max-w-2xl text-sm text-slate-600">{t('webhooks.intro')}</p>
        <Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />{t('webhooks.add')}</Button>
      </div>
      {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error">{errorMessage(t, list.error)}</Alert> : !list.data.length ? <EmptyState>{t('webhooks.empty')}</EmptyState> : (
        <div className="space-y-4">
          {list.data.map((w) => <WebhookCard key={w.id} item={w} onEdit={() => setEditing(w)} onSecret={setSecret} onLog={() => setLog(w)} />)}
        </div>
      )}
      {editing && <WebhookDialog item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onCreated={setSecret} />}
      {secret && <SecretDialog item={secret} onClose={() => setSecret(null)} />}
      {log && <DeliveriesDialog item={log} onClose={() => setLog(null)} />}
    </>
  );
}

function WebhookCard({ item: w, onEdit, onSecret, onLog }: { item: Webhook; onEdit: () => void; onSecret: (w: Webhook) => void; onLog: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState<'secret' | 'delete' | null>(null);
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const refresh = () => qc.invalidateQueries({ queryKey: ['webhooks'] });
  const test = useMutation({ mutationFn: () => api.post(`/webhooks/${w.id}/test`, {}), onSuccess: () => toast(t('webhooks.testQueued')) });
  const rotate = useMutation({ mutationFn: () => api.post<Webhook>(`/webhooks/${w.id}/secret`, {}), onSuccess: async (r) => { setConfirm(null); await refresh(); onSecret(r); } });
  const remove = useMutation({ mutationFn: () => api.delete(`/webhooks/${w.id}`), onSuccess: async () => { setConfirm(null); toast(t('webhooks.deleted')); await refresh(); } });
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><WebhookIcon className="h-5 w-5" /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-all font-mono text-sm font-medium text-slate-900">{w.url}</span>
              {w.isActive ? <Badge tone="green">{t('integrations.active')}</Badge> : <Badge tone="amber">{t('integrations.disabled')}</Badge>}
            </div>
            {w.description && <div className="text-sm text-slate-600">{w.description}</div>}
            <div className="mt-1 flex flex-wrap gap-1">{w.events.map((e) => <Badge key={e}>{eventLabel(t, e)}</Badge>)}</div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => test.mutate()} loading={test.isPending} disabled={!w.isActive}><Send className="h-4 w-4" />{t('webhooks.test')}</Button>
          <Button variant="ghost" onClick={onLog}><List className="h-4 w-4" />{t('webhooks.log')}</Button>
          <Button variant="ghost" onClick={onEdit}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>
          <Button variant="ghost" onClick={() => setConfirm('secret')}><KeyRound className="h-4 w-4" />{t('webhooks.newSecret')}</Button>
          <Button variant="ghost" onClick={() => setConfirm('delete')}><Trash2 className="h-4 w-4" />{t('common.delete')}</Button>
        </div>
      </div>
      <div className="mt-3 text-sm text-slate-600">
        {t('webhooks.week', { delivered: w.week.delivered, failed: w.week.failed, pending: w.week.pending })}
        {w.lastSuccessAt && <> · {t('webhooks.lastSuccess', { date: when.format(new Date(w.lastSuccessAt)) })}</>}
      </div>
      {w.disabledReason && <Alert tone="warning" className="mt-3">{t('webhooks.autoDisabled')}</Alert>}
      {!w.disabledReason && w.failureCount > 0 && <Alert tone="warning" className="mt-3">{t('webhooks.failing', { count: w.failureCount })}</Alert>}
      <ConfirmDialog open={confirm === 'secret'} onOpenChange={(o) => !o && setConfirm(null)} title={t('webhooks.newSecretConfirm')} confirmLabel={t('webhooks.newSecret')}
        onConfirm={() => rotate.mutate()} loading={rotate.isPending} error={rotate.error ? errorMessage(t, rotate.error) : undefined} />
      <ConfirmDialog open={confirm === 'delete'} onOpenChange={(o) => !o && setConfirm(null)} title={t('webhooks.deleteConfirm')} confirmLabel={t('common.delete')}
        onConfirm={() => remove.mutate()} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} />
    </Card>
  );
}

const eventLabel = (t: (k: string) => string, e: string) =>
  e === '*' ? t('webhooks.allEvents') : e.endsWith('.*') ? `${t(`webhooks.group_${e.slice(0, -2)}`)}: ${t('webhooks.any')}` : t(`webhooks.event_${e.replace('.', '_')}`);

function WebhookDialog({ item, onClose, onCreated }: { item: Webhook | null; onClose: () => void; onCreated: (w: Webhook) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ url: item?.url ?? 'https://', description: item?.description ?? '', isActive: item?.isActive ?? true });
  const [events, setEvents] = useState<Set<string>>(new Set(item?.events ?? []));
  const form = useForm(createWebhookSchema, async (d) => {
    if (item) {
      await api.patch(`/webhooks/${item.id}`, { ...d, isActive: v.isActive });
      toast(t('common.saved'));
    } else {
      onCreated(await api.post<Webhook>('/webhooks', d));
    }
    await qc.invalidateQueries({ queryKey: ['webhooks'] });
    onClose();
  });
  const toggle = (e: string) => {
    const next = new Set(events);
    if (next.has(e)) next.delete(e); else next.add(e);
    setEvents(next);
  };
  const all = events.has('*');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('webhooks.edit') : t('webhooks.add')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="webhook-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="webhook-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({ url: v.url, description: v.description, events: [...events] }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('webhooks.url')} hint={t('webhooks.urlHint')} error={form.fields.url}>{(p) => <Input {...p} type="url" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} autoFocus />}</Field>
        <Field label={t('webhooks.description')} optional={t('common.optional')} error={form.fields.description}>{(p) => <Input {...p} value={v.description} maxLength={200} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">{t('webhooks.events')}</legend>
          {form.fields.events && <p className="mb-2 text-sm text-red-600">{form.fields.events}</p>}
          <Checkbox label={t('webhooks.allEvents')} description={t('webhooks.allEventsHint')} checked={all} onChange={() => toggle('*')} />
          {!all && (
            <div className="mt-3 grid max-h-72 gap-3 overflow-y-auto sm:grid-cols-2">
              {WEBHOOK_GROUPS.map((g) => {
                const any = events.has(`${g}.*`);
                return (
                  <div key={g} className="rounded-lg border border-slate-100 p-3">
                    <Checkbox label={`${t(`webhooks.group_${g}`)}: ${t('webhooks.any')}`} checked={any} onChange={() => toggle(`${g}.*`)} />
                    {!any && WEBHOOK_EVENTS.filter((e) => e.startsWith(`${g}.`)).map((e) => (
                      <Checkbox key={e} className="ml-5 mt-1" label={t(`webhooks.event_${e.replace('.', '_')}`)} checked={events.has(e)} onChange={() => toggle(e)} />
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </fieldset>
        {item && <Checkbox label={t('integrations.active')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />}
      </form>
    </Dialog>
  );
}

function SecretDialog({ item, onClose }: { item: Webhook; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('webhooks.secretTitle')} footer={<Button onClick={onClose}>{t('integrations.keySaved')}</Button>}>
      <div className="space-y-4">
        <Alert tone="info">{t('webhooks.secretOnce')}</Alert>
        <Field label={t('webhooks.secret')}>{(p) => (
          <div className="flex gap-2"><Input {...p} readOnly value={item.secret ?? ''} className="font-mono" onFocus={(e) => e.target.select()} />
            <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(item.secret ?? '').then(() => setCopied(true))}><Copy className="h-4 w-4" />{copied ? t('integrations.copied') : t('integrations.copy')}</Button></div>
        )}</Field>
        <p className="text-xs text-slate-500">{t('webhooks.verifyHint')}</p>
      </div>
    </Dialog>
  );
}

function DeliveriesDialog({ item, onClose }: { item: Webhook; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['webhooks', item.id, 'deliveries'], queryFn: () => api.get<WebhookDelivery[]>(`/webhooks/${item.id}/deliveries`) });
  const retry = useMutation({ mutationFn: (id: string) => api.post(`/webhooks/deliveries/${id}/retry`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['webhooks'] }) });
  const [open, setOpen] = useState<string | null>(null);
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium' });
  const tone = { delivered: 'green', failed: 'red', pending: 'amber' } as const;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('webhooks.log')} footer={<Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>}>
      {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error">{errorMessage(t, list.error)}</Alert> : !list.data.length ? <EmptyState>{t('webhooks.noDeliveries')}</EmptyState> : (
        <ul className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto text-sm">
          {list.data.map((d) => (
            <li key={d.id} className="py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={tone[d.status]}>{t(`webhooks.status_${d.status}`)}</Badge>
                <button type="button" className="font-medium text-slate-900 hover:text-brand-700" onClick={() => setOpen(open === d.id ? null : d.id)}>{d.eventType === 'webhook.test' ? t('webhooks.testEvent') : eventLabel(t, d.eventType)}</button>
                <span className="text-xs text-slate-500">{when.format(new Date(d.createdAt))}</span>
                <span className="text-xs text-slate-500">{d.responseStatus ? `HTTP ${d.responseStatus}` : d.error}</span>
                {d.status === 'pending' && d.attempts > 0 && d.nextAttemptAt && <span className="text-xs text-slate-500">{t('webhooks.nextAttempt', { date: when.format(new Date(d.nextAttemptAt)) })}</span>}
                {d.status === 'failed' && <Button size="sm" variant="secondary" onClick={() => retry.mutate(d.id)} loading={retry.isPending && retry.variables === d.id}>{t('webhooks.retry')}</Button>}
              </div>
              {open === d.id && <pre className="mt-2 max-h-60 overflow-auto rounded bg-slate-50 p-2 text-xs text-slate-700">{JSON.stringify(d.payload, null, 2)}</pre>}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
