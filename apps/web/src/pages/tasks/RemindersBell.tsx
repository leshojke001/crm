import { useNavigate } from '@tanstack/react-router';
import * as Popover from '@radix-ui/react-popover';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Bell, X } from 'lucide-react';
import { api } from '@/lib/api';
import type { Reminders } from '@/lib/types';

/** Bell in the top bar: due reminders of the current member, refreshed every minute. */
export function RemindersBell() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['reminders'], queryFn: () => api.get<Reminders>('/tasks/reminders'), refetchInterval: 60_000 });
  const dismiss = useMutation({ mutationFn: (id: string) => api.post(`/tasks/${id}/dismiss-reminder`), onSuccess: () => qc.invalidateQueries({ queryKey: ['reminders'] }) });
  const r = q.data;
  const badge = r?.reminders.length ?? 0;
  const fmt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Popover.Root>
      <Popover.Trigger className="relative rounded-md p-2 text-slate-600 hover:bg-slate-100" aria-label={`${t('tasks.reminders')}${badge ? `: ${badge}` : ''}${r?.overdue ? `, ${t('tasks.overdueCount', { n: r.overdue })}` : ''}`}>
        <Bell className="h-5 w-5" />
        {badge === 0 && !!r?.overdue && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-500" />}
        {badge > 0 && <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white">{badge > 99 ? '99+' : badge}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} className="z-50 w-80 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
          <div className="flex items-center justify-between px-2 py-1.5">
            <span className="text-sm font-semibold text-slate-900">{t('tasks.reminders')}</span>
            <span className="text-xs text-slate-500">
              {!!r?.overdue && <span className="text-red-600">{t('tasks.overdueCount', { n: r.overdue })}</span>}
              {!!r?.overdue && !!r?.today && ' · '}{!!r?.today && t('tasks.todayCount', { n: r.today })}
            </span>
          </div>
          {!r?.reminders.length ? <p className="px-2 py-4 text-center text-sm text-slate-400">{t('tasks.noReminders')}</p> : (
            <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
              {r.reminders.map((x) => (
                <li key={x.id} className="flex items-start gap-2 px-2 py-2">
                  <Popover.Close asChild>
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => void navigate({ to: '/tasks' })}>
                      <div className="text-sm font-medium text-slate-900">{x.title}</div>
                      <div className="text-xs text-slate-500">{x.dueAt ? fmt.format(new Date(x.dueAt)) : x.remindAt ? fmt.format(new Date(x.remindAt)) : ''}{x.deal?.title || x.company?.name ? ` · ${x.deal?.title ?? x.company?.name}` : ''}</div>
                    </button>
                  </Popover.Close>
                  <button type="button" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={t('tasks.dismiss')} title={t('tasks.dismiss')} onClick={() => dismiss.mutate(x.id)}><X className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
          )}
          <Popover.Close asChild>
            <button type="button" className="mt-1 w-full rounded-lg px-2 py-2 text-sm font-medium text-brand-600 hover:bg-slate-50" onClick={() => void navigate({ to: '/tasks', search: { due: 'overdue' } })}>{t('tasks.open')}</button>
          </Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
