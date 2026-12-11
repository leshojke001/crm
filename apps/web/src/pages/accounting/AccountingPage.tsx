import { useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { BookOpen, Lock, LockOpen, Play, Plus, Trash2, Undo2 } from 'lucide-react';
import { POSTING_ACCOUNT_KEYS, createJournalEntrySchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { AccountCard, AccountingEntity, FiscalPeriod, JournalEntry, LedgerAccount, Page, PostingSettings, TaxInvoice, TaxRegister, TrialBalance, VatSettings } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { Pager } from '../catalog/common';
import { searchCompanies } from '../deals/common';

type Tab = 'journal' | 'balance' | 'chart' | 'periods' | 'postings' | 'vat';
const kyivToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
const monthStart = () => `${kyivToday().slice(0, 7)}-01`;

function useAmount() {
  const { i18n } = useTranslation();
  const f = new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v: number) => (v ? f.format(v) : '');
}

/** Double-entry accounting of the organization's legal entities. */
export function AccountingPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const entities = useQuery({ queryKey: ['accounting-entities'], queryFn: () => api.get<AccountingEntity[]>('/accounting/entities') });
  const [picked, setPicked] = useState<string>('');
  const [tab, setTab] = useState<Tab>('journal');
  const enable = useMutation({
    mutationFn: (id: string) => api.post(`/accounting/entities/${id}/enable`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['accounting-entities'] }),
  });
  if (entities.isPending) return <Spinner />;
  if (entities.isError) return <Alert tone="error">{errorMessage(t, entities.error)}</Alert>;
  const le = entities.data.find((e) => e.id === picked) ?? entities.data[0];
  return (
    <>
      <PageHeader title={t('accounting.title')} subtitle={t('accounting.subtitle')} actions={entities.data.length > 1 && (
        <Select className="w-auto" value={le?.id ?? ''} onChange={(e) => setPicked(e.target.value)} aria-label={t('accounting.legalEntity')}>
          {entities.data.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </Select>
      )} />
      {!le ? <EmptyState>{t('accounting.noEntities')}</EmptyState> : !le.enabled ? (
        <Card className="max-w-2xl p-6">
          <div className="flex items-start gap-3">
            <BookOpen className="mt-0.5 h-6 w-6 shrink-0 text-brand-600" />
            <div>
              <h2 className="font-semibold text-slate-900">{t('accounting.enableTitle', { name: le.name })}</h2>
              <p className="mt-1 text-sm text-slate-600">{t('accounting.enableText')}</p>
              {enable.isError && <Alert tone="error" className="mt-3">{errorMessage(t, enable.error)}</Alert>}
              {can('accounting.journal.manage') ? <Button className="mt-4" loading={enable.isPending} onClick={() => enable.mutate(le.id)}>{t('accounting.enable')}</Button>
                : <p className="mt-3 text-sm text-slate-500">{t('accounting.enableAsk')}</p>}
            </div>
          </div>
        </Card>
      ) : (
        <>
          <Tabs<Tab> value={tab} onChange={setTab} tabs={[
            { id: 'journal', label: t('accounting.journal') }, { id: 'balance', label: t('accounting.trialBalance') },
            { id: 'chart', label: t('accounting.chart') }, { id: 'periods', label: t('accounting.periods') }, { id: 'postings', label: t('accounting.postings') }, { id: 'vat', label: t('accounting.vat') },
          ]} />
          {tab === 'journal' ? <Journal le={le} /> : tab === 'balance' ? <BalanceTab le={le} /> : tab === 'chart' ? <Chart le={le} /> : tab === 'periods' ? <Periods le={le} /> : tab === 'postings' ? <Postings le={le} /> : <Vat le={le} />}
        </>
      )}
    </>
  );
}

const useChart = (le: string) => useQuery({ queryKey: ['accounts', le], queryFn: () => api.get<LedgerAccount[]>(`/accounting/entities/${le}/accounts`) });

function PeriodPicker({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm text-slate-600">{t('accounting.from')} <Input type="date" className="w-auto" value={from} onChange={(e) => onChange(e.target.value, to)} /></label>
      <label className="text-sm text-slate-600">{t('accounting.to')} <Input type="date" className="w-auto" value={to} onChange={(e) => onChange(from, e.target.value)} /></label>
    </div>
  );
}

// ---------------------------------------------------------------- journal
function Journal({ le }: { le: AccountingEntity }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const amount = useAmount();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [reversing, setReversing] = useState<JournalEntry | null>(null);
  const q = useQuery({
    queryKey: ['journal', le.id, page], placeholderData: keepPreviousData,
    queryFn: () => api.get<Page<JournalEntry>>(`/accounting/journal?legalEntityId=${le.id}&page=${page}&limit=25`),
  });
  const reverse = useMutation({
    mutationFn: (e: JournalEntry) => api.post<JournalEntry>(`/accounting/journal/${e.id}/reverse`, {}),
    onSuccess: async (r) => { setReversing(null); toast(t('accounting.reversed', { number: r.number })); await qc.invalidateQueries({ queryKey: ['journal', le.id] }); },
  });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  return (
    <>
      {can('accounting.journal.manage') && <div className="mb-4 flex justify-end"><Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" />{t('accounting.newEntry')}</Button></div>}
      <Card>
        {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error" className="m-4">{errorMessage(t, q.error)}</Alert> : !q.data.items.length ? <EmptyState>{t('accounting.emptyJournal')}</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">№</th><th className="px-4 py-2.5 font-medium">{t('accounting.date')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('accounting.description')}</th><th className="px-4 py-2.5 font-medium">{t('accounting.dt')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('accounting.ct')}</th><th className="px-4 py-2.5 text-right font-medium">{t('accounting.amount')}</th><th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {q.data.items.map((e) => (
                  <tr key={e.id} className={`align-top ${e.status === 'reversed' ? 'text-slate-400' : ''}`}>
                    <td className="px-4 py-3 tabular-nums">{e.number}</td>
                    <td className="whitespace-nowrap px-4 py-3">{date.format(new Date(e.date))}</td>
                    <td className="px-4 py-3">
                      <div className={e.status === 'reversed' ? 'line-through' : 'text-slate-900'}>{e.description}</div>
                      <div className="text-xs text-slate-500">{e.sourceType !== 'manual' && `${t(`accounting.source_${e.sourceType}`)} · `}{e.createdBy}
                        {e.reversedBy && ` · ${t('accounting.reversedBy', { number: e.reversedBy.number })}`}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{e.lines.filter((l) => l.debit).map((l) => <div key={l.id} title={l.account.name}>{l.account.code}{l.company && <span className="font-sans text-slate-500"> · {l.company.name}</span>}</div>)}</td>
                    <td className="px-4 py-3 font-mono text-xs">{e.lines.filter((l) => l.credit).map((l) => <div key={l.id} title={l.account.name}>{l.account.code}{l.company && <span className="font-sans text-slate-500"> · {l.company.name}</span>}</div>)}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">
                      {e.lines.length === 2 ? amount(e.total) : e.lines.filter((l) => l.debit).map((l) => <div key={l.id}>{amount(l.debit)}</div>)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {can('accounting.journal.manage') && e.status === 'posted' && !e.reversalOfId && (
                        <Button variant="ghost" size="sm" onClick={() => setReversing(e)}><Undo2 className="h-4 w-4" />{t('accounting.reverse')}</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={page} total={q.data.total} limit={25} onPage={setPage} />
          </div>
        )}
      </Card>
      {creating && <EntryDialog le={le} onClose={() => setCreating(false)} />}
      <ConfirmDialog open={!!reversing} onOpenChange={(o) => !o && setReversing(null)} title={t('accounting.reverseConfirm', { number: reversing?.number })} confirmLabel={t('accounting.reverse')}
        onConfirm={() => reversing && reverse.mutate(reversing)} loading={reverse.isPending} error={reverse.error ? errorMessage(t, reverse.error) : undefined} />
    </>
  );
}

interface LineDraft { key: number; accountId: string; debit: string; credit: string; company: PickerItem | null }
let lineKey = 0;
const emptyLine = (): LineDraft => ({ key: ++lineKey, accountId: '', debit: '', credit: '', company: null });
const num = (s: string) => Number(s.replace(',', '.').replace(/\s/g, '')) || 0;

function EntryDialog({ le, onClose }: { le: AccountingEntity; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const amount = useAmount();
  const chart = useChart(le.id);
  const postable = (chart.data ?? []).filter((a) => a.isPostable && a.isActive);
  const [v, setV] = useState({ date: kyivToday(), description: '' });
  const [lines, setLines] = useState<LineDraft[]>([emptyLine(), emptyLine()]);
  const dt = lines.reduce((s, l) => s + num(l.debit), 0);
  const ct = lines.reduce((s, l) => s + num(l.credit), 0);
  const form = useForm(createJournalEntrySchema, async (d) => {
    const r = await api.post<JournalEntry>('/accounting/journal', d);
    toast(t('accounting.posted', { number: r.number }));
    await qc.invalidateQueries({ queryKey: ['journal', le.id] });
    onClose();
  });
  const setLine = (key: number, patch: Partial<LineDraft>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={t('accounting.newEntry')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="entry-form" loading={form.pending}>{t('accounting.post')}</Button></>}>
      <form id="entry-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({
        legalEntityId: le.id, date: v.date, description: v.description,
        lines: lines.filter((l) => l.accountId || num(l.debit) || num(l.credit)).map((l) => ({ accountId: l.accountId, debit: num(l.debit), credit: num(l.credit), companyId: l.company?.id ?? null })),
      }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
          <Field label={t('accounting.date')} error={form.fields.date}>{(p) => <Input {...p} type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />}</Field>
          <Field label={t('accounting.description')} error={form.fields.description}>{(p) => <Input {...p} value={v.description} maxLength={500} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
        </div>
        <div className="space-y-2">
          <div className="hidden grid-cols-[1fr_7rem_7rem_12rem_2.25rem] gap-2 text-xs font-medium text-slate-500 sm:grid">
            <span>{t('accounting.account')}</span><span>{t('accounting.dt')}</span><span>{t('accounting.ct')}</span><span>{t('accounting.counterparty')}</span><span />
          </div>
          {lines.map((l, i) => (
            <div key={l.key} className="grid gap-2 sm:grid-cols-[1fr_7rem_7rem_12rem_2.25rem]">
              <Select aria-label={`${t('accounting.account')} ${i + 1}`} value={l.accountId} onChange={(e) => setLine(l.key, { accountId: e.target.value })}>
                <option value="">—</option>
                {postable.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
              </Select>
              <Input aria-label={`${t('accounting.dt')} ${i + 1}`} inputMode="decimal" value={l.debit} onChange={(e) => setLine(l.key, { debit: e.target.value, ...(e.target.value && { credit: '' }) })} />
              <Input aria-label={`${t('accounting.ct')} ${i + 1}`} inputMode="decimal" value={l.credit} onChange={(e) => setLine(l.key, { credit: e.target.value, ...(e.target.value && { debit: '' }) })} />
              <RecordPicker value={l.company} onChange={(c) => setLine(l.key, { company: c })} search={searchCompanies} queryKey="companies-pick" placeholder={t('accounting.counterparty')} />
              <Button variant="ghost" size="icon" aria-label={t('common.delete')} disabled={lines.length <= 2} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={() => setLines([...lines, emptyLine()])}><Plus className="h-4 w-4" />{t('accounting.addLine')}</Button>
            <span className={`text-sm tabular-nums ${Math.round(dt * 100) === Math.round(ct * 100) ? 'text-slate-600' : 'font-medium text-red-600'}`}>
              {t('accounting.dt')} {amount(dt) || '0'} · {t('accounting.ct')} {amount(ct) || '0'}
            </span>
          </div>
          {form.fields.lines && <p className="text-sm text-red-600">{form.fields.lines}</p>}
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- trial balance and account card
function BalanceTab({ le }: { le: AccountingEntity }) {
  const { t } = useTranslation();
  const amount = useAmount();
  const [range, setRange] = useState({ from: monthStart(), to: kyivToday() });
  const [card, setCard] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['trial-balance', le.id, range], placeholderData: keepPreviousData, enabled: range.from <= range.to,
    queryFn: () => api.get<TrialBalance>(`/accounting/trial-balance?legalEntityId=${le.id}&from=${range.from}&to=${range.to}`),
  });
  const cell = 'whitespace-nowrap px-3 py-2 text-right tabular-nums';
  return (
    <>
      <div className="mb-4"><PeriodPicker from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} /></div>
      <Card>
        {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error" className="m-4">{errorMessage(t, q.error)}</Alert> : !q.data.rows.length ? <EmptyState>{t('accounting.emptyBalance')}</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="px-3 py-2 font-medium" rowSpan={2}>{t('accounting.account')}</th>
                  <th className="px-3 py-2 text-center font-medium" colSpan={2}>{t('accounting.opening')}</th>
                  <th className="px-3 py-2 text-center font-medium" colSpan={2}>{t('accounting.turnover')}</th>
                  <th className="px-3 py-2 text-center font-medium" colSpan={2}>{t('accounting.closing')}</th></tr>
                <tr>{[0, 1, 2].map((i) => <th key={i} colSpan={2} className="p-0"><div className="grid grid-cols-2"><span className="px-3 py-1 text-right">{t('accounting.dt')}</span><span className="px-3 py-1 text-right">{t('accounting.ct')}</span></div></th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {q.data.rows.map((r) => (
                  <tr key={r.accountId} className={r.isGroup ? 'bg-slate-50/60 font-medium' : 'hover:bg-slate-50'}>
                    <td className="px-3 py-2" style={{ paddingLeft: `${0.75 + r.level * 1}rem` }}>
                      <button type="button" className="text-left hover:text-brand-700 hover:underline" onClick={() => setCard(r.accountId)}>
                        <span className="font-mono">{r.code}</span> <span className="text-slate-600">{r.name}</span>
                      </button>
                    </td>
                    <td className={cell}>{amount(r.opening.debit)}</td><td className={cell}>{amount(r.opening.credit)}</td>
                    <td className={cell}>{amount(r.turnover.debit)}</td><td className={cell}>{amount(r.turnover.credit)}</td>
                    <td className={cell}>{amount(r.closing.debit)}</td><td className={cell}>{amount(r.closing.credit)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 font-semibold">
                <tr>
                  <td className="px-3 py-2">{t('accounting.total')}</td>
                  <td className={cell}>{amount(q.data.totals.opening.debit)}</td><td className={cell}>{amount(q.data.totals.opening.credit)}</td>
                  <td className={cell}>{amount(q.data.totals.turnover.debit)}</td><td className={cell}>{amount(q.data.totals.turnover.credit)}</td>
                  <td className={cell}>{amount(q.data.totals.closing.debit)}</td><td className={cell}>{amount(q.data.totals.closing.credit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
      {card && <CardDialog le={le} accountId={card} from={range.from} to={range.to} onClose={() => setCard(null)} />}
    </>
  );
}

function CardDialog({ le, accountId, from, to, onClose }: { le: AccountingEntity; accountId: string; from: string; to: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const amount = useAmount();
  const q = useQuery({ queryKey: ['account-card', le.id, accountId, from, to], queryFn: () => api.get<AccountCard>(`/accounting/account-card?legalEntityId=${le.id}&accountId=${accountId}&from=${from}&to=${to}`) });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  const bal = (v: number) => (v === 0 ? '0' : `${amount(Math.abs(v))} ${v > 0 ? t('accounting.dt') : t('accounting.ct')}`);
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={q.data ? t('accounting.cardTitle', { code: q.data.account.code, name: q.data.account.name }) : t('accounting.card')}
      footer={<Button onClick={onClose}>{t('common.close')}</Button>}>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="py-2 pr-3">{t('accounting.date')}</th><th className="py-2 pr-3">№</th><th className="py-2 pr-3">{t('accounting.description')}</th><th className="py-2 pr-3">{t('accounting.contra')}</th>
                <th className="py-2 pr-3 text-right">{t('accounting.dt')}</th><th className="py-2 pr-3 text-right">{t('accounting.ct')}</th><th className="py-2 text-right">{t('accounting.balance')}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr className="text-slate-500"><td className="py-2" colSpan={6}>{t('accounting.opening')}</td><td className="py-2 text-right tabular-nums">{bal(q.data.opening)}</td></tr>
              {q.data.items.map((i, n) => (
                <tr key={`${i.entryId}-${n}`}>
                  <td className="whitespace-nowrap py-2 pr-3">{date.format(new Date(i.date))}</td><td className="py-2 pr-3 tabular-nums">{i.number}</td>
                  <td className="py-2 pr-3">{i.description}{i.company && <div className="text-xs text-slate-500">{i.company.name}</div>}</td>
                  <td className="py-2 pr-3 font-mono text-xs">{i.contra.join(', ')}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{amount(i.debit)}</td><td className="py-2 pr-3 text-right tabular-nums">{amount(i.credit)}</td>
                  <td className="whitespace-nowrap py-2 text-right tabular-nums">{bal(i.balance)}</td>
                </tr>
              ))}
              <tr className="font-medium"><td className="py-2" colSpan={4}>{t('accounting.turnover')} / {t('accounting.closing')}</td>
                <td className="py-2 pr-3 text-right tabular-nums">{amount(q.data.turnover.debit)}</td><td className="py-2 pr-3 text-right tabular-nums">{amount(q.data.turnover.credit)}</td>
                <td className="whitespace-nowrap py-2 text-right tabular-nums">{bal(q.data.closing)}</td></tr>
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- chart of accounts
function Chart({ le }: { le: AccountingEntity }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const q = useChart(le.id);
  const [adding, setAdding] = useState<LedgerAccount | null>(null);
  const level = (a: LedgerAccount) => (a.code.includes('.') ? 2 : a.code.length === 3 ? 1 : 0);
  return (
    <Card>
      <p className="border-b border-slate-100 px-4 py-3 text-sm text-slate-600">{t('accounting.chartHint')}</p>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error" className="m-4">{errorMessage(t, q.error)}</Alert> : (
        <ul className="divide-y divide-slate-100 text-sm">
          {q.data.map((a) => (
            <li key={a.id} className={`flex items-center justify-between gap-3 px-4 py-2 ${level(a) === 0 ? 'bg-slate-50/60 font-medium' : ''}`} style={{ paddingLeft: `${1 + level(a) * 1.25}rem` }}>
              <span><span className="font-mono">{a.code}</span> {a.name} {!a.isActive && <Badge tone="amber">{t('accounting.inactive')}</Badge>}</span>
              <span className="flex items-center gap-2">
                <span className="hidden text-xs text-slate-500 sm:inline">{t(`accounting.kind_${a.kind}`)}</span>
                {can('accounting.journal.manage') && !a.code.includes('.') && level(a) > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setAdding(a)}><Plus className="h-4 w-4" />{t('accounting.subAccount')}</Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {adding && q.data && <SubAccountDialog le={le} parent={adding} chart={q.data} onClose={() => setAdding(null)} />}
    </Card>
  );
}

function SubAccountDialog({ le, parent, chart, onClose }: { le: AccountingEntity; parent: LedgerAccount; chart: LedgerAccount[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const next = useMemo(() => {
    const used = chart.filter((a) => a.code.startsWith(`${parent.code}.`)).map((a) => Number(a.code.split('.')[1]));
    return `${parent.code}.${(used.length ? Math.max(...used) : 0) + 1}`;
  }, [chart, parent]);
  const [v, setV] = useState({ code: next, name: '' });
  const save = useMutation({
    mutationFn: () => api.post(`/accounting/entities/${le.id}/accounts`, { parentId: parent.id, code: v.code, name: v.name }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['accounts', le.id] }); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('accounting.subAccountOf', { code: parent.code, name: parent.name })}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="sub-form" loading={save.isPending}>{t('common.save')}</Button></>}>
      <form id="sub-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isError && <Alert tone="error">{errorMessage(t, save.error)}</Alert>}
        {parent.hasEntries && <Alert tone="info">{t('accounting.parentHasEntries')}</Alert>}
        <Field label={t('accounting.code')}>{(p) => <Input {...p} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} className="font-mono" />}</Field>
        <Field label={t('accounting.accountName')}>{(p) => <Input {...p} value={v.name} maxLength={200} onChange={(e) => setV({ ...v, name: e.target.value })} autoFocus placeholder={t('accounting.accountNamePlaceholder')} />}</Field>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- periods
function Periods({ le }: { le: AccountingEntity }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['periods', le.id], queryFn: () => api.get<FiscalPeriod[]>(`/accounting/entities/${le.id}/periods`) });
  const set = useMutation({
    mutationFn: (p: { month: string; status: 'open' | 'closed' }) => api.put<FiscalPeriod[]>('/accounting/periods', { legalEntityId: le.id, ...p }),
    onSuccess: (data) => qc.setQueryData(['periods', le.id], data),
    onError: (e) => toast(errorMessage(t, e)),
  });
  const monthName = (m: string) => new Intl.DateTimeFormat(i18n.language, { month: 'long', year: 'numeric' }).format(new Date(`${m}-15`));
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Card>
      <p className="border-b border-slate-100 px-4 py-3 text-sm text-slate-600">{t('accounting.periodsHint')}</p>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error" className="m-4">{errorMessage(t, q.error)}</Alert> : (
        <ul className="divide-y divide-slate-100">
          {q.data.map((p) => (
            <li key={p.month} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div>
                <span className="font-medium capitalize text-slate-900">{monthName(p.month)}</span>{' '}
                {p.status === 'closed' ? <Badge tone="amber">{t('accounting.closed')}</Badge> : <Badge tone="green">{t('accounting.open')}</Badge>}
                {p.closedAt && <div className="text-xs text-slate-500">{t('accounting.closedBy', { name: p.closedBy ?? '—', date: when.format(new Date(p.closedAt)) })}</div>}
              </div>
              {can('accounting.period.manage') && (
                <Button variant="ghost" size="sm" loading={set.isPending && set.variables?.month === p.month}
                  onClick={() => set.mutate({ month: p.month, status: p.status === 'closed' ? 'open' : 'closed' })}>
                  {p.status === 'closed' ? <><LockOpen className="h-4 w-4" />{t('accounting.reopen')}</> : <><Lock className="h-4 w-4" />{t('accounting.close')}</>}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- automatic postings
function Postings({ le }: { le: AccountingEntity }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['postings', le.id], queryFn: () => api.get<PostingSettings>(`/accounting/entities/${le.id}/postings`) });
  const chart = useChart(le.id);
  const [draft, setDraft] = useState<Pick<PostingSettings, 'isEnabled' | 'startDate' | 'accounts'> | null>(null);
  const v = draft ?? q.data;
  const editable = can('accounting.journal.manage');
  const save = useMutation({
    mutationFn: () => api.put<PostingSettings>(`/accounting/entities/${le.id}/postings`, { isEnabled: v!.isEnabled, startDate: v!.startDate, accounts: v!.accounts }),
    onSuccess: (data) => { qc.setQueryData(['postings', le.id], data); setDraft(null); toast(t('accounting.postingsSaved')); },
  });
  const sync = useMutation({
    mutationFn: () => api.post<{ posted: number; failed: { label: string; error: string }[] }>(`/accounting/entities/${le.id}/postings/sync`, {}),
    onSuccess: async (r) => {
      toast(r.failed.length ? `${t('accounting.synced', { count: r.posted })}. ${t('accounting.syncFailed', { list: r.failed.map((f) => f.label).join(', ') })}` : t('accounting.synced', { count: r.posted }));
      await Promise.all([qc.invalidateQueries({ queryKey: ['postings', le.id] }), qc.invalidateQueries({ queryKey: ['journal', le.id] })]);
    },
    onError: (e) => toast(errorMessage(t, e)),
  });
  if (q.isPending || chart.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  if (chart.isError) return <Alert tone="error">{errorMessage(t, chart.error)}</Alert>;
  const postable = chart.data.filter((a) => a.isPostable && a.isActive);
  const set = (patch: Partial<NonNullable<typeof draft>>) => setDraft({ isEnabled: v!.isEnabled, startDate: v!.startDate, accounts: v!.accounts, ...patch });
  const errorText = (e: string) => { const [label, code] = e.split(': '); return code ? `${label}: ${t(`errors.${code}`, { defaultValue: code })}` : e; };
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Card className="max-w-3xl p-4 sm:p-6">
      <p className="text-sm text-slate-600">{t('accounting.postingsHint')}</p>
      {q.data.lastError && q.data.lastErrorAt && (
        <Alert tone="error" className="mt-4">{t('accounting.lastError', { date: when.format(new Date(q.data.lastErrorAt)), error: errorText(q.data.lastError) })}</Alert>
      )}
      {q.data.isEnabled && q.data.pending > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>{t('accounting.pending', { count: q.data.pending })}</span>
          {editable && <Button size="sm" loading={sync.isPending} onClick={() => sync.mutate()}><Play className="h-4 w-4" />{t('accounting.sync')}</Button>}
        </div>
      )}
      <form noValidate className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isError && <Alert tone="error">{errorMessage(t, save.error)}</Alert>}
        <Checkbox label={t('accounting.postingsOn')} checked={v!.isEnabled} disabled={!editable} onChange={(e) => set({ isEnabled: e.target.checked })} />
        <Field label={t('accounting.startDate')}>{(p) => <Input {...p} type="date" className="w-auto" value={v!.startDate} disabled={!editable} onChange={(e) => set({ startDate: e.target.value })} />}</Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-900">{t('accounting.postingAccounts')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {POSTING_ACCOUNT_KEYS.map((k) => (
              <Field key={k} label={t(`accounting.acc_${k}`)}>{(p) => (
                <Select {...p} value={v!.accounts[k]} disabled={!editable} onChange={(e) => set({ accounts: { ...v!.accounts, [k]: e.target.value } })}>
                  {!postable.some((a) => a.code === v!.accounts[k]) && <option value={v!.accounts[k]}>{v!.accounts[k]} —</option>}
                  {postable.map((a) => <option key={a.id} value={a.code}>{a.code} {a.name}</option>)}
                </Select>
              )}</Field>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-500">{t('accounting.postingsSchema', v!.accounts)}</p>
        </fieldset>
        {editable && <Button type="submit" loading={save.isPending} disabled={!draft}>{t('common.save')}</Button>}
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- ПДВ
function Vat({ le }: { le: AccountingEntity }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const amount = useAmount();
  const [month, setMonth] = useState(kyivToday().slice(0, 7));
  const [open, setOpen] = useState<string | null>(null);
  const settings = useQuery({ queryKey: ['vat-settings', le.id], queryFn: () => api.get<VatSettings>(`/accounting/entities/${le.id}/vat`) });
  const reg = useQuery({
    queryKey: ['tax-invoices', le.id, month], placeholderData: keepPreviousData, enabled: /^\d{4}-\d{2}$/.test(month),
    queryFn: () => api.get<TaxRegister>(`/accounting/tax-invoices?legalEntityId=${le.id}&month=${month}`),
  });
  const [pending, setPending] = useState<{ isEnabled: boolean; startDate: string } | null>(null); // shown while saving
  const due = useQuery({ queryKey: ['tax-invoices-due'], queryFn: () => api.get<TaxInvoice[]>('/accounting/tax-invoices/due') });
  const manage = can('accounting.vat.manage');
  const save = useMutation({
    mutationFn: (v: { isEnabled: boolean; startDate: string }) => api.put<VatSettings>(`/accounting/entities/${le.id}/vat`, v),
    onSuccess: (data) => { qc.setQueryData(['vat-settings', le.id], data); toast(t('accounting.vatSaved')); },
    onError: (e) => toast(errorMessage(t, e)),
    onSettled: () => setPending(null),
  });
  const sync = useMutation({
    mutationFn: () => api.post<{ created: number }>(`/accounting/entities/${le.id}/vat/sync`, {}),
    onSuccess: async (r) => { toast(t('accounting.vatSynced', { count: r.created })); await qc.invalidateQueries({ queryKey: ['tax-invoices', le.id] }); await qc.invalidateQueries({ queryKey: ['vat-settings', le.id] }); },
    onError: (e) => toast(errorMessage(t, e)),
  });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  const d = (v: string) => date.format(new Date(`${v}T12:00:00`));
  if (settings.isPending) return <Spinner />;
  if (settings.isError) return <Alert tone="error">{errorMessage(t, settings.error)}</Alert>;
  const s = { ...settings.data, ...pending };
  const change = (v: { isEnabled: boolean; startDate: string }) => { setPending(v); save.mutate(v); };
  if (!s.vatPayer) return <Card className="max-w-2xl p-6 text-sm text-slate-600">{t('accounting.vatNotPayer')}</Card>;
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const errorText = (e: string) => { const [label, code] = e.split(': '); return code ? `${label}: ${t(`errors.${code}`, { defaultValue: code })}` : e; };
  const tone = (x: TaxInvoice) => (x.status === 'registered' ? 'green' : x.status === 'canceled' ? 'gray' : x.overdue ? 'red' : 'amber') as 'green' | 'gray' | 'red' | 'amber';
  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-6">
        <p className="text-sm text-slate-600">{t('accounting.vatHint')}</p>
        {s.lastError && s.lastErrorAt && <Alert tone="error" className="mt-3">{t('accounting.lastError', { date: when.format(new Date(s.lastErrorAt)), error: errorText(s.lastError) })}</Alert>}
        <div className="mt-4 flex flex-wrap items-end gap-4">
          <Checkbox label={t('accounting.vatOn')} checked={s.isEnabled} disabled={!manage || save.isPending} onChange={(e) => change({ isEnabled: e.target.checked, startDate: s.startDate })} />
          <label className="text-sm text-slate-600">{t('accounting.vatFrom')}{' '}
            <Input type="date" className="w-auto" value={s.startDate} disabled={!manage || save.isPending} onChange={(e) => e.target.value && change({ isEnabled: s.isEnabled, startDate: e.target.value })} />
          </label>
          {manage && s.isEnabled && <Button variant="secondary" size="sm" loading={sync.isPending} onClick={() => sync.mutate()}><Play className="h-4 w-4" />{t('accounting.vatSync')}</Button>}
        </div>
      </Card>
      {!!due.data?.length && (
        <Alert tone="error"><span className="font-medium">{t('accounting.dueTitle')}</span>{' '}{t('accounting.dueText', { count: due.data.length, date: d(due.data[0]!.deadline) })}</Alert>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="text-sm text-slate-600">{t('accounting.month')} <Input type="month" className="w-auto" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        {reg.data && (
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-600">
            <span>{t('accounting.sumInvoices', { count: reg.data.summary.invoices.count })} · {t('accounting.vatAmount')} {amount(reg.data.summary.invoices.vat) || '0'}</span>
            <span>{t('accounting.sumAdjustments', { count: reg.data.summary.adjustments.count })} · {amount(reg.data.summary.adjustments.vat) || '0'}</span>
            <span className="font-medium text-slate-900">{t('accounting.liabilities')}: {amount(reg.data.summary.liabilities) || '0'}</span>
            {reg.data.summary.unregistered > 0 && <span className="text-amber-700">{t('accounting.unregistered', { count: reg.data.summary.unregistered })}</span>}
          </div>
        )}
      </div>
      <Card className="overflow-x-auto">
        {reg.isPending ? <Spinner /> : reg.isError ? <Alert tone="error" className="m-4">{errorMessage(t, reg.error)}</Alert> : !reg.data.items.length ? <EmptyState>{t('accounting.emptyVat')}</EmptyState> : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-100 text-xs uppercase text-slate-500">
              <tr><th className="px-4 py-3">№</th><th className="px-4 py-3">{t('accounting.date')}</th><th className="px-4 py-3">{t('accounting.buyer')}</th>
                <th className="px-4 py-3 text-right">{t('accounting.base')}</th><th className="px-4 py-3 text-right">{t('accounting.vatAmount')}</th><th className="px-4 py-3">{t('accounting.deadline')}</th><th className="px-4 py-3" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {reg.data.items.map((x) => (
                <tr key={x.id} className={`cursor-pointer hover:bg-slate-50 ${x.status === 'canceled' ? 'text-slate-400 line-through' : ''}`} onClick={() => setOpen(x.id)}>
                  <td className="whitespace-nowrap px-4 py-3"><span className="text-xs text-slate-500">{t(`accounting.ti_${x.kind}`)}</span> <span className="tabular-nums">{x.number}</span></td>
                  <td className="whitespace-nowrap px-4 py-3">{d(x.issueDate)} <span className="text-xs text-slate-500">{t(`accounting.event_${x.firstEvent}`)}</span></td>
                  <td className="px-4 py-3">{x.buyer.name}{x.order && <span className="text-xs text-slate-500"> · {t('orders.orderTitle', { n: x.order.number })}</span>}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{amount(x.baseAmount)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{amount(x.vatAmount)}</td>
                  <td className="whitespace-nowrap px-4 py-3">{x.status === 'draft' ? d(x.deadline) : x.registeredOn ? d(x.registeredOn) : ''}</td>
                  <td className="whitespace-nowrap px-4 py-3"><Badge tone={tone(x)}>{x.overdue ? t('accounting.overdue') : t(`accounting.ti_${x.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {open && <TaxInvoiceDialog id={open} onClose={() => setOpen(null)} onChange={() => qc.invalidateQueries({ queryKey: ['tax-invoices', le.id] })} />}
    </div>
  );
}

function TaxInvoiceDialog({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const amount = useAmount();
  const q = useQuery({ queryKey: ['tax-invoice', id], queryFn: () => api.get<TaxInvoice>(`/accounting/tax-invoices/${id}`) });
  const [mode, setMode] = useState<'view' | 'register' | 'cancel'>('view');
  const [v, setV] = useState({ registrationNo: '', registeredOn: kyivToday(), reason: '' });
  const act = useMutation({
    mutationFn: () => (mode === 'register'
      ? api.post<TaxInvoice>(`/accounting/tax-invoices/${id}/register`, { registrationNo: v.registrationNo, registeredOn: v.registeredOn })
      : api.post<TaxInvoice>(`/accounting/tax-invoices/${id}/cancel`, { reason: v.reason })),
    onSuccess: (data) => { qc.setQueryData(['tax-invoice', id], data); toast(t(mode === 'register' ? 'accounting.tiRegistered' : 'accounting.tiCanceled')); setMode('view'); onChange(); void qc.invalidateQueries({ queryKey: ['tax-invoices-due'] }); },
  });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' });
  const d = (x: string) => date.format(new Date(`${x}T12:00:00`));
  const x = q.data;
  const title = x ? t(`accounting.tiTitle_${x.kind}`, { number: x.number, date: d(x.issueDate) }) : t('app.loading');
  const footer = !x ? undefined : mode !== 'view' ? (
    <><Button variant="ghost" onClick={() => setMode('view')}>{t('common.cancel')}</Button>
      <Button type="submit" form="ti-form" variant={mode === 'cancel' ? 'danger' : 'primary'} loading={act.isPending}>{mode === 'register' ? t('accounting.registerTi') : t('accounting.cancelTi')}</Button></>
  ) : (
    <><Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>
      {x.status === 'draft' && can('accounting.vat.manage') && <>
        <Button variant="ghost" onClick={() => setMode('cancel')}>{t('accounting.cancelTi')}</Button>
        <Button onClick={() => setMode('register')}>{t('accounting.registerTi')}</Button></>}</>
  );
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={title} footer={footer}>
      {q.isPending ? <Spinner /> : q.isError ? <Alert tone="error">{errorMessage(t, q.error)}</Alert> : mode !== 'view' ? (
        <form id="ti-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); act.mutate(); }}>
          {act.isError && <Alert tone="error">{errorMessage(t, act.error)}</Alert>}
          {mode === 'register' ? <>
            <Field label={t('accounting.registrationNo')}>{(p) => <Input {...p} value={v.registrationNo} maxLength={40} onChange={(e) => setV({ ...v, registrationNo: e.target.value })} autoFocus className="font-mono" />}</Field>
            <Field label={t('accounting.registeredOn')}>{(p) => <Input {...p} type="date" className="w-auto" value={v.registeredOn} onChange={(e) => setV({ ...v, registeredOn: e.target.value })} />}</Field>
          </> : <Field label={t('accounting.cancelReason')}>{(p) => <Input {...p} value={v.reason} maxLength={300} onChange={(e) => setV({ ...v, reason: e.target.value })} autoFocus />}</Field>}
        </form>
      ) : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={x!.status === 'registered' ? 'green' : x!.status === 'canceled' ? 'gray' : x!.overdue ? 'red' : 'amber'}>{t(`accounting.ti_${x!.status}`)}</Badge>
            {x!.status === 'registered' && <span className="text-slate-600">{t('accounting.registeredAs', { number: x!.registrationNo, date: d(x!.registeredOn!) })}</span>}
            {x!.status === 'draft' && <span className={x!.overdue ? 'text-red-600' : 'text-slate-600'}>{t('accounting.deadline')} {d(x!.deadline)}</span>}
            {x!.status === 'canceled' && x!.cancelReason && <span className="text-slate-600">{x!.cancelReason}</span>}
          </div>
          {x!.corrects && <p className="text-slate-600">{t('accounting.corrects', { number: x!.corrects.number, date: d(x!.corrects.issueDate) })}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <div><div className="text-xs text-slate-500">{t('accounting.seller')}</div>{x!.seller?.name}<div className="font-mono text-xs text-slate-500">{t('accounting.vatNo')} {x!.seller?.vatNumber}</div></div>
            <div><div className="text-xs text-slate-500">{t('accounting.buyer')}</div>{x!.buyer.nonPayer ? t('accounting.nonPayer') : x!.buyer.name}<div className="font-mono text-xs text-slate-500">{t('accounting.vatNo')} {x!.buyer.vatNumber}</div></div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="text-xs text-slate-500"><tr><th className="py-2 pr-3">{t('accounting.lineName')}</th><th className="py-2 pr-3">{t('catalog.uktzed')}</th>
                <th className="py-2 pr-3 text-right">{t('accounting.qty')}</th><th className="py-2 pr-3 text-right">{t('accounting.price')}</th><th className="py-2 pr-3 text-right">{t('accounting.base')}</th>
                <th className="py-2 pr-3 text-right">{t('accounting.rate')}</th><th className="py-2 text-right">{t('accounting.vatAmount')}</th></tr></thead>
              <tbody className="divide-y divide-slate-50">
                {x!.lines.map((l, i) => (
                  <tr key={i}><td className="py-2 pr-3">{l.name}</td><td className="py-2 pr-3 font-mono text-xs">{l.uktzed ?? ''}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{l.qty} {l.unit}</td><td className="py-2 pr-3 text-right tabular-nums">{amount(l.price)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{amount(l.base)}</td><td className="py-2 pr-3 text-right">{l.vatRate === null ? t('catalog.noVat') : `${l.vatRate}%`}</td>
                    <td className="py-2 text-right tabular-nums">{amount(l.vat)}</td></tr>
                ))}
              </tbody>
              <tfoot className="font-medium"><tr><td className="py-2" colSpan={4}>{t('accounting.total')}</td><td className="py-2 pr-3 text-right tabular-nums">{amount(x!.baseAmount)}</td><td />
                <td className="py-2 text-right tabular-nums">{amount(x!.vatAmount)}</td></tr></tfoot>
            </table>
          </div>
        </div>
      )}
    </Dialog>
  );
}
