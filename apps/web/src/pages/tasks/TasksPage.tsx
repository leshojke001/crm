import { useEffect, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, Search, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Page, Task } from '@/lib/types';
import { TaskDialog, TaskItem } from './common';

type View = 'mine' | 'delegated' | 'all';
interface Search { view?: View; status?: string; due?: string; q?: string; page?: number }
const LIMIT = 50;

export function TasksPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const s = useSearch({ strict: false }) as Search;
  const view: View = s.view ?? 'mine';
  const page = Math.max(1, Number(s.page) || 1);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState(s.q ?? '');
  const go = (patch: Partial<Search>) => void navigate({ to: '/tasks', search: { ...s, page: undefined, ...patch }, replace: true });
  useEffect(() => {
    if ((s.q ?? '') === q) return;
    const h = setTimeout(() => go({ q: q || undefined }), 300);
    return () => clearTimeout(h);
  }, [q, s.q]); // eslint-disable-line react-hooks/exhaustive-deps

  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT), status: s.status ?? 'active' });
  if (view === 'mine') params.set('assigneeId', 'me');
  if (view === 'delegated') params.set('createdBy', 'me');
  if (s.due) params.set('due', s.due);
  if (s.q) params.set('q', s.q);
  const list = useQuery({ queryKey: ['tasks', 'list', params.toString()], queryFn: () => api.get<Page<Task>>(`/tasks?${params}`), placeholderData: keepPreviousData });

  let body;
  if (list.isPending) body = <Spinner />;
  else if (list.isError) body = <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert>;
  else if (!list.data.items.length) body = <EmptyState>{t('tasks.empty')}</EmptyState>;
  else {
    const pages = Math.max(1, Math.ceil(list.data.total / LIMIT));
    body = (
      <>
        <ul className="divide-y divide-slate-100 px-4">{list.data.items.map((x) => <TaskItem key={x.id} task={x} />)}</ul>
        {pages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
            <span>{t('clients.shown', { from: (page - 1) * LIMIT + 1, to: Math.min(page * LIMIT, list.data.total), total: list.data.total })}</span>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => void navigate({ to: '/tasks', search: { ...s, page: page - 1 }, replace: true })}>{t('clients.prev')}</Button>
              <Button variant="ghost" size="sm" disabled={page >= pages} onClick={() => void navigate({ to: '/tasks', search: { ...s, page: page + 1 }, replace: true })}>{t('clients.next')}</Button>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <PageHeader title={t('tasks.title')} subtitle={t('tasks.subtitle')}
        actions={<>
          {can('automation.rule.manage') && <Button variant="ghost" onClick={() => void navigate({ to: '/tasks/automation' })}><Zap className="h-4 w-4" />{t('automation.title')}</Button>}
          {can('task.task.create') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" />{t('tasks.add')}</Button>}
        </>} />
      <Tabs<View> value={view} onChange={(v) => go({ view: v })} tabs={[
        { id: 'mine', label: t('tasks.mine') }, { id: 'delegated', label: t('tasks.delegated') }, { id: 'all', label: t('tasks.all') },
      ]} />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('common.search')} aria-label={t('common.search')} />
        </div>
        <Select className="w-auto" value={s.status ?? 'active'} onChange={(e) => go({ status: e.target.value === 'active' ? undefined : e.target.value })} aria-label={t('deals.status')}>
          <option value="active">{t('tasks.active')}</option><option value="done">{t('tasks.done')}</option><option value="canceled">{t('tasks.status_canceled')}</option>
        </Select>
        <Select className="w-auto" value={s.due ?? ''} onChange={(e) => go({ due: e.target.value || undefined })} aria-label={t('tasks.due')}>
          <option value="">{t('tasks.anyDue')}</option><option value="overdue">{t('tasks.overdue')}</option><option value="today">{t('tasks.today')}</option>
          <option value="week">{t('tasks.week')}</option><option value="none">{t('tasks.noDue')}</option>
        </Select>
      </div>
      <Card>{body}</Card>
      {creating && <TaskDialog item={null} onClose={() => setCreating(false)} />}
    </>
  );
}
