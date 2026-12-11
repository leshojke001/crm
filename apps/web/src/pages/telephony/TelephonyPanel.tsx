import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Copy, Phone, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage, fieldErrors } from '@/lib/errors';
import type { PhoneExtension, TelephonyKind, TelephonyProviderInfo } from '@/lib/types';

/** JSON body for Ringostat's webhooks (one for the call start, one for the end), built from its call variables. */
export const ringostatBody = (event: 'start' | 'end') => (event === 'start'
  ? '{"event":"start","call_id":"$cdr_id","type":"$call_type","caller":"$caller","callee":"$dst","employee":"$staffid","date":"$calldate"}'
  : '{"event":"end","call_id":"$cdr_id","type":"$call_type","caller":"$caller","callee":"$dst","status":"$disposition","duration":"$billsec","record":"$recording_wav","employee":"$staffid","date":"$calldate"}');

/** Connection of the organization's PBX (Binotel, Ringostat) and the employees' lines. */
export function TelephonyPanel() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['telephony-providers'], queryFn: () => api.get<TelephonyProviderInfo[]>('/telephony/providers') });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const binotel = q.data.find((p) => p.kind === 'binotel');
  const ringostat = q.data.find((p) => p.kind === 'ringostat');
  return (
    <>
      <p className="mb-4 max-w-2xl text-sm text-slate-600">{t('telephony.intro')}</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <ProviderCard key={binotel?.updatedAt ?? 'b'} kind="binotel" current={binotel} />
        <ProviderCard key={ringostat?.updatedAt ?? 'r'} kind="ringostat" current={ringostat} />
      </div>
      {q.data.length > 0 && <ExtensionsCard />}
    </>
  );
}

function CopyField({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Field label={label} hint={hint}>{(p) => (
      <div className="flex gap-2">
        <Input {...p} readOnly value={value} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}><Copy className="h-4 w-4" />{copied ? t('integrations.copied') : t('integrations.copy')}</Button>
      </div>
    )}</Field>
  );
}

function ProviderCard({ kind, current }: { kind: TelephonyKind; current?: TelephonyProviderInfo }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ key: '', secret: '', authKey: '', projectId: current?.projectId ?? '', isActive: current?.isActive ?? true, missedTasks: current?.missedTasks ?? true });
  const [confirm, setConfirm] = useState(false);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['telephony-providers'] }), qc.invalidateQueries({ queryKey: ['telephony-available'] })]);
  const save = useMutation({
    mutationFn: () => api.put<TelephonyProviderInfo>('/telephony/providers', kind === 'binotel'
      ? { kind, key: v.key || undefined, secret: v.secret || undefined, isActive: v.isActive, missedTasks: v.missedTasks }
      : { kind, authKey: v.authKey || undefined, projectId: v.projectId || undefined, isActive: v.isActive, missedTasks: v.missedTasks }),
    onSuccess: async () => { toast(t('common.saved')); await refresh(); },
  });
  const remove = useMutation({ mutationFn: () => api.delete(`/telephony/providers/${kind}`), onSuccess: async () => { setConfirm(false); await refresh(); } });
  const fe = fieldErrors(t, save.error);
  const secretField = (k: 'key' | 'secret' | 'authKey') => (
    <Field label={t(`telephony.${k}`)} hint={current ? t('payments.secretKept') : undefined}>{(p) => (
      <Input {...p} type="password" autoComplete="new-password" value={v[k]} placeholder={current ? '••••••••' : ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    )}</Field>
  );
  return (
    <Card className="p-5" data-testid={`pbx-${kind}`}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Phone className="h-5 w-5 text-brand-600" />
          <h2 className="font-semibold text-slate-900">{t(`telephony.kind_${kind}`)}</h2>
          {current ? (current.isActive ? <Badge tone="green">{t('payments.connected')}</Badge> : <Badge tone="amber">{t('integrations.disabled')}</Badge>) : <Badge>{t('payments.notConnected')}</Badge>}
        </div>
        {current && <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" />{t('payments.disconnect')}</Button>}
      </div>
      <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isError && !Object.keys(fe).length && <Alert tone="error">{errorMessage(t, save.error)}</Alert>}
        <p className="text-xs text-slate-500">{t(`telephony.where_${kind}`)}</p>
        {kind === 'binotel' ? <>{secretField('key')}{secretField('secret')}</> : (
          <>
            {secretField('authKey')}
            <Field label={t('telephony.projectId')} error={fe.projectId}>{(p) => <Input {...p} inputMode="numeric" value={v.projectId} onChange={(e) => setV({ ...v, projectId: e.target.value })} />}</Field>
          </>
        )}
        <Checkbox label={t('telephony.missedTasks')} description={t('telephony.missedTasksHint', { name: current?.member.name ?? '' })} checked={v.missedTasks} onChange={(e) => setV({ ...v, missedTasks: e.target.checked })} />
        <Checkbox label={t('integrations.active')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
        <div className="flex justify-end"><Button type="submit" loading={save.isPending}>{current ? t('common.save') : t('payments.connect')}</Button></div>
      </form>
      {current && (
        <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
          <CopyField label={t('telephony.webhookUrl')} value={current.webhookUrl} hint={t(`telephony.webhookHint_${kind}`)} />
          {kind === 'ringostat' && (['start', 'end'] as const).map((ev) => <CopyField key={ev} label={t(`telephony.webhookBody_${ev}`)} value={ringostatBody(ev)} />)}
        </div>
      )}
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={t('telephony.disconnectConfirm', { name: t(`telephony.kind_${kind}`) })} confirmLabel={t('payments.disconnect')}
        onConfirm={() => remove.mutate()} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} />
    </Card>
  );
}

/** Which PBX line belongs to which employee: calls are assigned and click-to-call rings that line. */
function ExtensionsCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['phone-extensions'], queryFn: () => api.get<PhoneExtension[]>('/telephony/extensions') });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: () => api.put<PhoneExtension[]>('/telephony/extensions', {
      items: Object.entries(edits).map(([memberId, ext]) => ({ memberId, extension: ext.trim() || null })),
    }),
    onSuccess: async () => {
      setEdits({}); toast(t('common.saved'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['phone-extensions'] }), qc.invalidateQueries({ queryKey: ['telephony-available'] })]);
    },
  });
  return (
    <Card className="mt-6 p-5">
      <h2 className="font-semibold text-slate-900">{t('telephony.extensions')}</h2>
      <p className="mb-4 mt-1 max-w-2xl text-sm text-slate-600">{t('telephony.extensionsHint')}</p>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : (
        <form noValidate onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {save.isError && <Alert tone="error" className="mb-3">{errorMessage(t, save.error)}</Alert>}
          <div className="divide-y divide-slate-100">
            {q.data.map((m) => (
              <div key={m.memberId} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <div className="min-w-0"><div className="font-medium text-slate-900">{m.name}</div><div className="text-xs text-slate-500">{m.email}</div></div>
                <Input className="w-48" aria-label={t('telephony.extensionOf', { name: m.name })} placeholder={t('telephony.extensionPlaceholder')} maxLength={60}
                  value={edits[m.memberId] ?? m.extension ?? ''} onChange={(e) => setEdits({ ...edits, [m.memberId]: e.target.value })} />
              </div>
            ))}
          </div>
          <div className="mt-4 flex justify-end"><Button type="submit" loading={save.isPending} disabled={!Object.keys(edits).length}>{t('common.save')}</Button></div>
        </form>
      )}
    </Card>
  );
}
