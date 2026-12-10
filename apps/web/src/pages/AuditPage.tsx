import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { AuditItem } from '@/lib/types';

const show = (v: unknown): string => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? v.map(show).join(', ') || '—' : String(v));

/** Audit changes are either plain values or { from, to } pairs for updates. */
function describe(changes: Record<string, unknown> | null): string {
  if (!changes) return '';
  return Object.entries(changes)
    .map(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) && 'from' in v && 'to' in v
      ? `${k}: ${show((v as { from: unknown }).from)} → ${show((v as { to: unknown }).to)}`
      : `${k}: ${show(v)}`))
    .join('; ');
}

export function AuditPage() {
  const { t, i18n } = useTranslation();
  const q = useInfiniteQuery({
    queryKey: ['audit'],
    queryFn: ({ pageParam }) => api.get<{ items: AuditItem[]; nextCursor: string | null }>(`/audit-log?limit=50${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const fmt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium' });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const label = (a: string) => { const k = `audit.action.${a}`; const s = t(k); return s === k ? a : s; };

  return (
    <>
      <PageHeader title={t('audit.title')} subtitle={t('audit.subtitle')} />
      <Card className="overflow-hidden">
        {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error" className="m-4">{errorMessage(t, q.error)}</Alert> : items.length === 0 ? <EmptyState>{t('audit.empty')}</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-medium">{t('audit.when')}</th>
                  <th className="px-4 py-3 font-medium">{t('audit.who')}</th>
                  <th className="px-4 py-3 font-medium">{t('audit.what')}</th>
                  <th className="hidden px-4 py-3 font-medium md:table-cell">{t('audit.details')}</th>
                  <th className="hidden px-4 py-3 font-medium lg:table-cell">{t('audit.ip')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((i) => (
                  <tr key={i.id} className="align-top">
                    <td className="whitespace-nowrap px-4 py-3 text-slate-500">{fmt.format(new Date(i.occurredAt))}</td>
                    <td className="px-4 py-3"><div className="font-medium text-slate-800">{i.actorName ?? t('audit.system')}</div><div className="text-xs text-slate-500">{i.actorEmail}</div></td>
                    <td className="px-4 py-3 text-slate-800">{label(i.action)}</td>
                    <td className="hidden max-w-md break-words px-4 py-3 text-xs text-slate-500 md:table-cell">{describe(i.changes)}</td>
                    <td className="hidden px-4 py-3 font-mono text-xs text-slate-500 lg:table-cell">{i.ip}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.hasNextPage && <div className="border-t border-slate-100 p-3 text-center"><Button variant="secondary" size="sm" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('common.loadMore')}</Button></div>}
      </Card>
    </>
  );
}
