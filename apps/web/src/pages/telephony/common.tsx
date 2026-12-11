import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PhoneCall, PhoneIncoming, Play, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { CallRow, CallStatus, TelephonyAvailable } from '@/lib/types';

/** Whether a PBX is connected for the organization, and the current employee's line. */
export function useTelephony() {
  const { can } = useSession();
  const q = useQuery({
    queryKey: ['telephony-available'], queryFn: () => api.get<TelephonyAvailable>('/telephony/available'),
    enabled: can('crm.client.read'), staleTime: 5 * 60_000,
  });
  const providers = q.data?.providers ?? [];
  return { connected: providers.length > 0, extension: q.data?.extension ?? null };
}

export const duration = (s: number | null) => (s === null ? '—' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

const TONES: Record<CallStatus, 'green' | 'red' | 'amber' | 'brand'> = { answered: 'green', missed: 'red', no_answer: 'amber', ringing: 'brand' };
export function CallStatusBadge({ status }: { status: CallStatus }) {
  const { t } = useTranslation();
  return <Badge tone={TONES[status]}>{t(`telephony.status_${status}`)}</Badge>;
}

/** Calls the client through the PBX: the employee's phone rings first, then the client's. */
export function CallButton({ phone, contactId, companyId }: { phone: string; contactId?: string; companyId?: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const tel = useTelephony();
  const call = useMutation({
    mutationFn: () => api.post('/calls', { phone, contactId, companyId }),
    onSuccess: () => toast(t('telephony.calling')),
    onError: (e) => toast(errorMessage(t, e)),
  });
  if (!tel.connected) return null;
  const title = tel.extension ? t('telephony.call') : t('errors.extension_not_set');
  return (
    <Button variant="ghost" size="sm" className="ml-2 h-7 px-2" title={title} aria-label={title} disabled={!tel.extension} loading={call.isPending} onClick={() => call.mutate()}>
      <PhoneCall className="h-4 w-4" />{t('telephony.call')}
    </Button>
  );
}

/** Opens the call recording (Binotel gives a short-lived link, so it is asked for on click). */
export function RecordingButton({ callId }: { callId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const { url } = await api.get<{ url: string }>(`/calls/${callId}/recording`);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) { toast(errorMessage(t, e)); } finally { setBusy(false); }
  };
  return <Button variant="ghost" size="sm" loading={busy} onClick={() => void open()}><Play className="h-4 w-4" />{t('telephony.recording')}</Button>;
}

export function CallClient({ c, fallback = '—' }: { c: Pick<CallRow, 'contact' | 'company'>; fallback?: string }) {
  if (c.contact) return <Link to="/clients/contacts/$id" params={{ id: c.contact.id }} className="font-medium text-brand-700 hover:underline">{c.contact.name ?? '—'}</Link>;
  if (c.company) return <Link to="/clients/companies/$id" params={{ id: c.company.id }} className="font-medium text-brand-700 hover:underline">{c.company.name}</Link>;
  return <span className="text-slate-500">{fallback}</span>;
}

/** Pop-up with the caller's card while an incoming call rings (polls the server; the PBX notifies andQ). */
export function IncomingCalls() {
  const { t } = useTranslation();
  const tel = useTelephony();
  const { can } = useSession();
  const [hidden, setHidden] = useState<string[]>([]);
  const q = useQuery({
    queryKey: ['calls-ringing'], queryFn: () => api.get<CallRow[]>('/calls/ringing'),
    enabled: tel.connected, refetchInterval: 4000, refetchIntervalInBackground: false, retry: false,
  });
  const calls = (q.data ?? []).filter((c) => !hidden.includes(c.id));
  if (!calls.length) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 w-80 space-y-2 print:hidden" aria-live="polite">
      {calls.map((c) => (
        <div key={c.id} role="status" className="rounded-xl border border-brand-200 bg-white p-4 shadow-lg">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 animate-pulse place-items-center rounded-full bg-brand-50 text-brand-700"><PhoneIncoming className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <div className="text-xs text-slate-500">{t('telephony.incoming')}</div>
              <div className="truncate"><CallClient c={c} fallback={t('telephony.unknownCaller')} /></div>
              <div className="font-mono text-sm text-slate-700">{c.phone}</div>
            </div>
            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t('common.close')} onClick={() => setHidden([...hidden, c.id])}><X className="h-4 w-4" /></Button>
          </div>
          {!c.contact && !c.company && can('crm.client.create') && (
            <Link to="/clients" search={{ tab: 'contacts', phone: c.phone }} className="mt-2 inline-block text-sm text-brand-700 hover:underline">{t('telephony.addClient')}</Link>
          )}
        </div>
      ))}
    </div>
  );
}
