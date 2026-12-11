import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CheckSquare, PhoneIncoming, PhoneOutgoing, Search } from 'lucide-react';
import { CALL_STATUSES } from '@crm/shared';
import { Input, Select } from '@/components/ui/form';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { CallRow, Page } from '@/lib/types';
import { Pager } from '../catalog/common';
import { useActiveMembers } from '../clients/common';
import { CallClient, CallStatusBadge, duration, RecordingButton, useTelephony } from './common';

interface Search { q?: string; status?: string; direction?: string; member?: string; page?: number }
const LIMIT = 50;

/** Call log: every call the PBX reported, with the client it was matched to. */
export function CallsPage() {
  const { t, i18n } = useTranslation();
  const { can, me } = useSession();
  const navigate = useNavigate();
  const tel = useTelephony();
  const members = useActiveMembers();
  const s = useSearch({ strict: false }) as Search;
  const page = Math.max(1, Number(s.page) || 1);
  const [q, setQ] = useState(s.q ?? '');
  const go = (patch: Partial<Search>) => void navigate({ to: '/calls', search: { ...s, page: undefined, ...patch }, replace: true });
  useEffect(() => {
    if ((s.q ?? '') === q) return;
    const h = setTimeout(() => go({ q: q || undefined }), 300);
    return () => clearTimeout(h);
  }, [q, s.q]); // eslint-disable-line react-hooks/exhaustive-deps
  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
  if (s.q) params.set('q', s.q);
  if (s.status) params.set('status', s.status);
  if (s.direction) params.set('direction', s.direction);
  const memberId = s.member === 'me' ? me?.current?.memberId : s.member;
  if (memberId) params.set('memberId', memberId);
  const list = useQuery({ queryKey: ['calls', params.toString()], queryFn: () => api.get<Page<CallRow>>(`/calls?${params}`), placeholderData: keepPreviousData });
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  const filtered = !!(s.q || s.status || s.direction || s.member);

  return (
    <>
      <PageHeader title={t('telephony.callsTitle')} subtitle={t('telephony.callsSubtitle')} />
      {!tel.connected && <Alert tone="info" className="mb-4">{can('integration.telephony.manage') ? t('telephony.notConnectedAdmin') : t('telephony.notConnected')}</Alert>}
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('telephony.searchPlaceholder')} aria-label={t('common.search')} />
        </div>
        <Select className="w-auto" value={s.status ?? ''} onChange={(e) => go({ status: e.target.value || undefined })} aria-label={t('telephony.status')}>
          <option value="">{t('telephony.allStatuses')}</option>
          {CALL_STATUSES.map((x) => <option key={x} value={x}>{t(`telephony.status_${x}`)}</option>)}
        </Select>
        <Select className="w-auto" value={s.direction ?? ''} onChange={(e) => go({ direction: e.target.value || undefined })} aria-label={t('telephony.direction')}>
          <option value="">{t('telephony.allDirections')}</option>
          <option value="in">{t('telephony.dir_in')}</option><option value="out">{t('telephony.dir_out')}</option>
        </Select>
        <Select className="w-auto" value={s.member ?? ''} onChange={(e) => go({ member: e.target.value || undefined })} aria-label={t('telephony.employee')}>
          <option value="">{t('telephony.allEmployees')}</option><option value="me">{t('telephony.mine')}</option>
          {members.filter((m) => m.id !== me?.current?.memberId).map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
        </Select>
      </div>
      <Card>
        {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert> : !list.data.items.length ? <EmptyState>{filtered ? t('telephony.nothingFound') : t('telephony.empty')}</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t('telephony.when')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('telephony.client')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('telephony.status')}</th>
                  <th className="hidden px-4 py-2.5 text-right font-medium md:table-cell">{t('telephony.talk')}</th>
                  <th className="hidden px-4 py-2.5 font-medium lg:table-cell">{t('telephony.employee')}</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.data.items.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                      <span className="inline-flex items-center gap-1.5" title={t(`telephony.dir_${c.direction}`)}>
                        {c.direction === 'in' ? <PhoneIncoming className="h-4 w-4 text-slate-400" /> : <PhoneOutgoing className="h-4 w-4 text-slate-400" />}
                        {when.format(new Date(c.startedAt))}
                      </span>
                    </td>
                    <td className="px-4 py-3"><CallClient c={c} fallback={t('telephony.unknownCaller')} /><div className="font-mono text-xs text-slate-500">{c.phone}</div></td>
                    <td className="px-4 py-3">
                      <CallStatusBadge status={c.status} />
                      {c.taskId && can('task.task.read') && <Link to="/tasks" className="ml-2 inline-flex items-center gap-1 text-xs text-brand-700 hover:underline"><CheckSquare className="h-3.5 w-3.5" />{t('telephony.taskCreated')}</Link>}
                    </td>
                    <td className="hidden whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700 md:table-cell">{c.status === 'answered' ? duration(c.talkSec) : '—'}</td>
                    <td className="hidden px-4 py-3 text-slate-600 lg:table-cell">{c.member?.name ?? c.extension ?? '—'}</td>
                    <td className="px-4 py-3 text-right">{c.hasRecording && <RecordingButton callId={c.id} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={page} total={list.data.total} limit={LIMIT} onPage={(n) => void navigate({ to: '/calls', search: { ...s, page: n }, replace: true })} />
          </div>
        )}
      </Card>
    </>
  );
}
