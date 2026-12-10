import { useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, CheckCircle2, Download, FileSpreadsheet, Undo2, Upload } from 'lucide-react';
import { CUSTOM_FIELD_PREFIX, IMPORT_FIELDS, type ImportEntity } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Checkbox, Field, Select } from '@/components/ui/form';
import { Alert, Badge, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { download, MAX_IMPORT_ROWS, readTable, toCsv, guessMapping, type Table } from '@/lib/spreadsheet';
import { cn } from '@/lib/utils';
import { useActiveMembers, useFields, useTags } from './common';

type Dup = 'skip' | 'update' | 'create';
interface RowResult { n: number; status: 'created' | 'updated' | 'skipped' | 'failed'; errors?: Record<string, string> }
interface Job {
  id: string; entity: ImportEntity; fileName: string; status: 'running' | 'completed' | 'undone'; totalRows: number;
  created: number; updated: number; skipped: number; failed: number; createdAt: string; createdByName: string | null;
}
const BATCH = 200;

export function ImportPage() {
  const { t } = useTranslation();
  const [entity, setEntity] = useState<ImportEntity>('company');
  const [file, setFile] = useState<{ name: string; table: Table } | null>(null);
  const [mapping, setMapping] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [reading, setReading] = useState(false);
  const fields = useFields(entity);
  const input = useRef<HTMLInputElement>(null);

  const open = async (f: File | undefined) => {
    if (!f) return;
    setError(undefined); setReading(true);
    try {
      const table = await readTable(f, (n) => t('import.unnamedColumn', { n }));
      if (!table.rows.length) setError(t('import.empty'));
      else if (table.rows.length > MAX_IMPORT_ROWS) setError(t('import.tooMany', { n: table.rows.length }));
      else {
        setFile({ name: f.name, table });
        setMapping(guessMapping(entity, table.headers, fields.data ?? []));
      }
    } catch (e) {
      setError(e instanceof Error && e.message === 'unsupported_file' ? t('import.unsupported') : t('import.unreadable'));
    } finally {
      setReading(false);
      if (input.current) input.current.value = '';
    }
  };
  const template = () => {
    const cols = [...IMPORT_FIELDS[entity].filter((f) => f !== 'fullName'), ...(fields.data ?? []).map((c) => `${CUSTOM_FIELD_PREFIX}${c.key}`)];
    download(`andq-${entity === 'company' ? 'companies' : 'contacts'}.csv`, toCsv([cols.map((c) => fieldLabel(t, c, fields.data ?? []))]));
  };

  return (
    <>
      <Link to="/clients" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('import.back')}</Link>
      <PageHeader title={t('import.title')} subtitle={t('import.subtitle')} />
      {!file ? (
        <>
          <Card className="p-5">
            <Tabs<ImportEntity> value={entity} onChange={setEntity} tabs={[{ id: 'company', label: t('import.companies') }, { id: 'contact', label: t('import.contacts') }]} />
            <label
              onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void open(e.dataTransfer.files[0]); }}
              className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 px-6 py-10 text-center hover:border-brand-400 hover:bg-brand-50/30">
              {reading ? <Spinner /> : <Upload className="h-8 w-8 text-slate-400" />}
              <span className="font-medium text-brand-700">{t('import.chooseFile')}</span>
              <span className="text-sm text-slate-500">{t('import.dropHint')}</span>
              <input ref={input} type="file" accept=".csv,.xlsx,.txt" className="sr-only" aria-label={t('import.file')} onChange={(e) => void open(e.target.files?.[0])} />
            </label>
            {error && <Alert tone="error" className="mt-3">{error}</Alert>}
            <Button variant="ghost" size="sm" className="mt-3" onClick={template}><Download className="h-4 w-4" />{t('import.template')}</Button>
          </Card>
          <History />
        </>
      ) : (
        <Wizard entity={entity} file={file} mapping={mapping} setMapping={setMapping} onReset={() => { setFile(null); setMapping([]); }} />
      )}
    </>
  );
}

function fieldLabel(t: (k: string) => string, f: string, custom: { key: string; label: string }[]) {
  if (f.startsWith(CUSTOM_FIELD_PREFIX)) return custom.find((c) => `${CUSTOM_FIELD_PREFIX}${c.key}` === f)?.label ?? f;
  return t(`import.f_${f}`);
}

function Wizard({ entity, file, mapping, setMapping, onReset }: {
  entity: ImportEntity; file: { name: string; table: Table }; mapping: string[]; setMapping: (m: string[]) => void; onReset: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const custom = useFields(entity).data ?? [];
  const tags = useTags();
  const members = useActiveMembers();
  const [dup, setDup] = useState<Dup>('skip');
  const [tagId, setTagId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [createCompanies, setCreateCompanies] = useState(true);
  const [preview, setPreview] = useState<RowResult[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; results: RowResult[]; job?: Job; error?: string } | null>(null);
  const { headers, rows } = file.table;

  const mapped = mapping.filter(Boolean);
  const problem = new Set(mapped).size !== mapped.length ? t('import.fieldTwice')
    : entity === 'company' ? (!mapped.includes('name') ? t('import.needName') : null)
      : (!['fullName', 'lastName', 'firstName', 'email', 'phone'].some((f) => mapped.includes(f)) ? t('import.needContact') : null);
  const toRows = (from: number, to: number) => rows.slice(from, to).map((r, i) => ({
    n: from + i + 2, // +1 for the header, +1 because spreadsheets count from 1
    values: Object.fromEntries(mapping.flatMap((f, c) => (f ? [[f, r[c]?.slice(0, 5000) || null]] : []))),
  }));
  const options = { entity, duplicates: dup, tagIds: tagId ? [tagId] : [], ownerId: ownerId || undefined, createCompanies };

  const check = useMutation({
    mutationFn: () => api.post<{ results: RowResult[] }>('/imports/preview', { ...options, rows: toRows(0, 500) }),
    onSuccess: (r) => setPreview(r.results),
  });
  const run = async () => {
    const headerMap = Object.fromEntries(headers.flatMap((h, i) => (mapping[i] ? [[h.slice(0, 200), mapping[i]!]] : [])));
    let state: { done: number; results: RowResult[]; job?: Job; error?: string } = { done: 0, results: [] };
    setProgress(state);
    try {
      const job = await api.post<Job>('/imports', { ...options, fileName: file.name.slice(0, 255), totalRows: rows.length, mapping: headerMap });
      state = { ...state, job };
      for (let i = 0; i < rows.length; i += BATCH) {
        const r = await api.post<{ results: RowResult[] }>(`/imports/${job.id}/rows`, { rows: toRows(i, i + BATCH) });
        state = { ...state, done: Math.min(i + BATCH, rows.length), results: [...state.results, ...r.results] };
        setProgress(state);
      }
      state = { ...state, job: await api.post<Job>(`/imports/${job.id}/finish`) };
    } catch (e) {
      state = { ...state, error: errorMessage(t, e) };
    }
    setProgress(state);
    await Promise.all([qc.invalidateQueries({ queryKey: ['companies'] }), qc.invalidateQueries({ queryKey: ['contacts'] }), qc.invalidateQueries({ queryKey: ['imports'] }), qc.invalidateQueries({ queryKey: ['tags'] })]);
  };

  if (progress) return <Progress entity={entity} file={file} progress={progress} onReset={onReset} />;

  const sample = (c: number) => rows.slice(0, 50).map((r) => r[c]).filter(Boolean).slice(0, 2).join(' · ');
  const counts = (s: RowResult['status']) => preview?.filter((r) => r.status === s).length ?? 0;
  return (
    <div className="space-y-6">
      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2"><FileSpreadsheet className="h-5 w-5 text-emerald-600" /><span className="font-medium text-slate-900">{file.name}</span>
            <span className="text-sm text-slate-500">· {t(`import.entity_${entity}`)} · {t('import.rows', { n: rows.length })}</span></div>
          <Button variant="ghost" size="sm" onClick={onReset}>{t('import.again')}</Button>
        </div>
        <h2 className="mb-2 font-semibold text-slate-900">{t('import.columns')}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="py-2 pr-4 font-medium">{t('import.column')}</th><th className="py-2 pr-4 font-medium">{t('import.example')}</th><th className="py-2 font-medium">{t('import.field')}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {headers.map((h, i) => (
                <tr key={i}>
                  <td className="py-2 pr-4 font-medium text-slate-800">{h}</td>
                  <td className="max-w-64 truncate py-2 pr-4 text-slate-500">{sample(i)}</td>
                  <td className="py-2">
                    <Select className={cn('h-9 min-w-56', !mapping[i] && 'text-slate-400')} value={mapping[i] ?? ''} aria-label={h}
                      onChange={(e) => { const m = [...mapping]; m[i] = e.target.value; setMapping(m); setPreview(null); }}>
                      <option value="">{t('import.skip')}</option>
                      {IMPORT_FIELDS[entity].map((f) => <option key={f} value={f}>{t(`import.f_${f}`)}</option>)}
                      {custom.length > 0 && <optgroup label={t('import.customFields')}>{custom.map((c) => <option key={c.key} value={`${CUSTOM_FIELD_PREFIX}${c.key}`}>{c.label}</option>)}</optgroup>}
                    </Select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {problem && <Alert tone="warning" className="mt-3">{problem}</Alert>}
      </Card>

      <Card className="p-5">
        <h2 className="mb-3 font-semibold text-slate-900">{t('import.options')}</h2>
        <fieldset className="mb-4">
          <legend className="mb-2 text-sm font-medium text-slate-700">{t('import.duplicates')}</legend>
          <div className="flex flex-wrap gap-4">
            {(['skip', 'update', 'create'] as const).map((d) => (
              <label key={d} className="flex items-center gap-2 text-sm text-slate-700">
                <input type="radio" name="dup" value={d} checked={dup === d} onChange={() => { setDup(d); setPreview(null); }} className="h-4 w-4 text-brand-600" />{t(`import.dup_${d}`)}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">{t(`import.dupHint_${entity}`)}</p>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          {!!tags.data?.length && (
            <Field label={t('import.addTag')}>{(p) => <Select {...p} value={tagId} onChange={(e) => setTagId(e.target.value)}>
              <option value="">{t('import.noTag')}</option>{tags.data!.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>
          )}
          {members.length > 0 && (
            <Field label={t('import.defaultOwner')}>{(p) => <Select {...p} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              <option value="">{t('import.creator')}</option>{members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}</Select>}</Field>
          )}
        </div>
        {entity === 'contact' && <Checkbox className="mt-3" label={t('import.createCompanies')} checked={createCompanies} onChange={(e) => { setCreateCompanies(e.target.checked); setPreview(null); }} />}
      </Card>

      <Card className="p-5">
        {check.error && <Alert tone="error" className="mb-3">{errorMessage(t, check.error)}</Alert>}
        {preview && (
          <div className="mb-4">
            <h2 className="mb-2 font-semibold text-slate-900">{t('import.checked', { n: preview.length })}</h2>
            <div className="mb-3 flex flex-wrap gap-2">
              <Badge tone="green">{t('import.willCreate', { n: counts('created') })}</Badge>
              <Badge tone="brand">{t('import.willUpdate', { n: counts('updated') })}</Badge>
              <Badge>{t('import.willSkip', { n: counts('skipped') })}</Badge>
              <Badge tone={counts('failed') ? 'red' : 'gray'}>{t('import.withErrors', { n: counts('failed') })}</Badge>
            </div>
            <ErrorList results={preview} rows={rows} custom={custom} />
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={!!problem} loading={check.isPending} onClick={() => check.mutate()}>{t('import.check')}</Button>
          <Button disabled={!!problem || !preview} onClick={() => void run()}>{t('import.start', { n: rows.length })}</Button>
        </div>
      </Card>
    </div>
  );
}

function ErrorList({ results, rows, custom, limit = 20 }: { results: RowResult[]; rows: string[][]; custom: { key: string; label: string }[]; limit?: number }) {
  const { t } = useTranslation();
  const failed = results.filter((r) => r.status === 'failed' || r.errors);
  if (!failed.length) return null;
  return (
    <ul className="space-y-1 rounded-lg border border-red-100 bg-red-50/50 p-3 text-sm">
      {failed.slice(0, limit).map((r) => (
        <li key={r.n}>
          <span className="font-medium text-slate-800">{t('import.row', { n: r.n })}</span>
          <span className="text-slate-500"> ({rows[r.n - 2]?.filter(Boolean).slice(0, 2).join(', ')})</span>:{' '}
          <span className="text-red-700">{Object.entries(r.errors ?? {}).map(([f, code]) => `${f === '_' ? '' : `${fieldLabel(t, f, custom)} — `}${t(`errors.${code}`, { defaultValue: t('errors.validation_failed') })}`).join('; ')}</span>
        </li>
      ))}
      {failed.length > limit && <li className="text-slate-500">{t('import.more', { n: failed.length - limit })}</li>}
    </ul>
  );
}

function Progress({ entity, file, progress, onReset }: {
  entity: ImportEntity; file: { name: string; table: Table }; progress: { done: number; results: RowResult[]; job?: Job; error?: string }; onReset: () => void;
}) {
  const { t } = useTranslation();
  const custom = useFields(entity).data ?? [];
  const total = file.table.rows.length;
  const finished = progress.job?.status === 'completed' || !!progress.error;
  const n = (s: RowResult['status']) => progress.results.filter((r) => r.status === s).length;
  const failedRows = progress.results.filter((r) => r.status === 'failed');
  const report = () => download(`errors-${file.name.replace(/\.[^.]+$/, '')}.csv`, toCsv([
    [t('import.f__'), ...file.table.headers, 'Error'],
    ...failedRows.map((r) => [String(r.n), ...(file.table.rows[r.n - 2] ?? []),
      Object.entries(r.errors ?? {}).map(([f, c]) => `${f === '_' ? '' : `${fieldLabel(t, f, custom)}: `}${t(`errors.${c}`, { defaultValue: c })}`).join('; ')]),
  ]));
  return (
    <Card className="p-5">
      {!finished ? (
        <>
          <p className="mb-2 text-sm text-slate-700" role="status">{t('import.running', { done: progress.done, total })}</p>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-brand-600 transition-all" style={{ width: `${(progress.done / total) * 100}%` }} /></div>
        </>
      ) : (
        <>
          {progress.error ? <Alert tone="error" className="mb-3">{t('import.interrupted', { error: progress.error })}</Alert>
            : <h2 className="mb-3 flex items-center gap-2 font-semibold text-slate-900"><CheckCircle2 className="h-5 w-5 text-emerald-600" />{t('import.done')}</h2>}
          <div className="mb-4 flex flex-wrap gap-2">
            <Badge tone="green">{t('import.created', { n: n('created') })}</Badge>
            <Badge tone="brand">{t('import.updated', { n: n('updated') })}</Badge>
            <Badge>{t('import.skipped', { n: n('skipped') })}</Badge>
            <Badge tone={failedRows.length ? 'red' : 'gray'}>{t('import.failed', { n: failedRows.length })}</Badge>
          </div>
          <ErrorList results={progress.results} rows={file.table.rows} custom={custom} />
          <div className="mt-4 flex flex-wrap gap-2">
            <Link to="/clients" search={{ tab: entity === 'company' ? 'companies' : 'contacts' }} className="inline-flex h-10 items-center rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">{t('import.toClients')}</Link>
            {failedRows.length > 0 && <Button variant="secondary" onClick={report}><Download className="h-4 w-4" />{t('import.errorsReport')}</Button>}
            <Button variant="ghost" onClick={onReset}>{t('import.again')}</Button>
          </div>
        </>
      )}
    </Card>
  );
}

function History() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: ['imports'], queryFn: () => api.get<Job[]>('/imports') });
  const [undoing, setUndoing] = useState<Job | null>(null);
  const undo = useMutation({
    mutationFn: (j: Job) => api.post(`/imports/${j.id}/undo`),
    onSuccess: async () => {
      setUndoing(null);
      toast(t('import.undone'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['imports'] }), qc.invalidateQueries({ queryKey: ['companies'] }), qc.invalidateQueries({ queryKey: ['contacts'] })]);
    },
  });
  const fmt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Card className="mt-6 p-5">
      <h2 className="mb-3 font-semibold text-slate-900">{t('import.history')}</h2>
      {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error">{errorMessage(t, list.error)}</Alert> : !list.data.length ? <p className="text-sm text-slate-400">{t('import.noHistory')}</p> : (
        <ul className="divide-y divide-slate-100">
          {list.data.map((j) => (
            <li key={j.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-slate-900">{j.fileName} <span className="font-normal text-slate-500">· {t(`import.entity_${j.entity}`)}</span></div>
                <div className="text-xs text-slate-500">{fmt.format(new Date(j.createdAt))}{j.createdByName && ` · ${j.createdByName}`} · {t('import.created', { n: j.created })} · {t('import.updated', { n: j.updated })} · {t('import.failed', { n: j.failed })}</div>
              </div>
              <Badge tone={j.status === 'completed' ? 'green' : j.status === 'undone' ? 'gray' : 'amber'}>{t(`import.status_${j.status}`)}</Badge>
              {j.status !== 'undone' && j.created > 0 && <Button variant="ghost" size="sm" onClick={() => setUndoing(j)}><Undo2 className="h-4 w-4" />{t('import.undo')}</Button>}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={!!undoing} onOpenChange={(o) => !o && setUndoing(null)} title={t('import.undoConfirm', { n: undoing?.created ?? 0 })} confirmLabel={t('import.undo')}
        loading={undo.isPending} error={undo.error ? errorMessage(t, undo.error) : undefined} onConfirm={() => undoing && undo.mutate(undoing)} />
    </Card>
  );
}
