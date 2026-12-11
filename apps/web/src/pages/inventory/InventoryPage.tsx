import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Pencil, Plus } from 'lucide-react';
import { createWarehouseSchema, STOCK_DOCUMENT_ALL_KINDS, STOCK_DOCUMENT_KINDS } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { Branch, Page, StockDocRow, Warehouse } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { Pager, useQty, useWarehouses } from '../catalog/common';
import { useMoney } from '../deals/common';

type Tab = 'documents' | 'warehouses';
interface Search { tab?: Tab; kind?: string; warehouseId?: string; page?: number }
const LIMIT = 25;

export function InventoryPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const navigate = useNavigate();
  const s = useSearch({ strict: false }) as Search;
  const tab: Tab = s.tab ?? 'documents';
  const warehouses = useWarehouses();
  const [whEdit, setWhEdit] = useState<Warehouse | 'new' | null>(null);
  return (
    <>
      <PageHeader title={t('inventory.title')} subtitle={t('inventory.subtitle')} actions={<>
        {tab === 'warehouses' && can('inventory.warehouse.manage') && <Button onClick={() => setWhEdit('new')}><Plus className="h-4 w-4" />{t('inventory.addWarehouse')}</Button>}
        {tab === 'documents' && can('inventory.document.post') && (
          <Select className="w-auto" value="" aria-label={t('inventory.newDocument')} onChange={(e) => e.target.value && void navigate({ to: '/inventory/new', search: { kind: e.target.value } })}>
            <option value="">+ {t('inventory.newDocument')}</option>
            {STOCK_DOCUMENT_KINDS.map((k) => <option key={k} value={k}>{t(`inventory.kind_${k}`)}</option>)}
          </Select>
        )}
      </>} />
      <Tabs<Tab> value={tab} onChange={(v) => void navigate({ to: '/inventory', search: { tab: v }, replace: true })} tabs={[
        { id: 'documents', label: t('inventory.documents') },
        { id: 'warehouses', label: t('inventory.warehouses'), count: warehouses.data?.length },
      ]} />
      {tab === 'documents' ? <Documents s={s} warehouses={warehouses.data ?? []} /> : (
        <Card>
          {warehouses.isPending ? <Spinner /> : warehouses.isError ? <Alert tone="error" className="m-4">{errorMessage(t, warehouses.error)}</Alert> : (
            <ul className="divide-y divide-slate-100">
              {warehouses.data.map((w) => (
                <li key={w.id} className="flex items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                      {w.name}{w.code && <span className="font-mono text-xs text-slate-400">{w.code}</span>}
                      {w.isDefault && <Badge tone="brand">{t('inventory.default')}</Badge>}
                      {!w.isActive && <Badge tone="amber">{t('inventory.closed')}</Badge>}
                    </div>
                    <div className="text-xs text-slate-500">
                      {[w.branchName, w.address, t('inventory.positions', { n: w.positions }), w.allowNegativeStock && t('inventory.allowNegative')].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  {can('inventory.warehouse.manage') && <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setWhEdit(w)}><Pencil className="h-4 w-4" /></Button>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {whEdit && <WarehouseDialog item={whEdit === 'new' ? null : whEdit} onClose={() => setWhEdit(null)} />}
    </>
  );
}

function Documents({ s, warehouses }: { s: Search; warehouses: Warehouse[] }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const money = useMoney();
  const qty = useQty();
  const page = Math.max(1, Number(s.page) || 1);
  const go = (patch: Partial<Search>) => void navigate({ to: '/inventory', search: { ...s, page: undefined, ...patch }, replace: true });
  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
  if (s.kind) params.set('kind', s.kind);
  if (s.warehouseId) params.set('warehouseId', s.warehouseId);
  const list = useQuery({ queryKey: ['stock-documents', params.toString()], queryFn: () => api.get<Page<StockDocRow>>(`/stock-documents?${params}`), placeholderData: keepPreviousData });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <Select className="w-auto" value={s.kind ?? ''} onChange={(e) => go({ kind: e.target.value || undefined })} aria-label={t('inventory.allKinds')}>
          <option value="">{t('inventory.allKinds')}</option>{STOCK_DOCUMENT_ALL_KINDS.map((k) => <option key={k} value={k}>{t(`inventory.kind_${k}`)}</option>)}
        </Select>
        {warehouses.length > 1 && (
          <Select className="w-auto" value={s.warehouseId ?? ''} onChange={(e) => go({ warehouseId: e.target.value || undefined })} aria-label={t('inventory.warehouse')}>
            <option value="">{t('inventory.allWarehouses')}</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        )}
      </div>
      <Card>
        {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error" className="m-4">{errorMessage(t, list.error)}</Alert> : !list.data.items.length ? <EmptyState>{t('inventory.emptyDocs')}</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t('inventory.document')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('inventory.date')}</th>
                  <th className="hidden px-4 py-2.5 font-medium md:table-cell">{t('inventory.warehouse')}</th>
                  <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">{t('inventory.lines')}</th>
                  <th className="hidden px-4 py-2.5 text-right font-medium lg:table-cell">{t('inventory.sum')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.data.items.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link to="/inventory/documents/$id" params={{ id: d.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">
                        {t('inventory.docTitle', { kind: t(`inventory.kind_${d.kind}`), n: d.number })}
                      </Link>
                      {d.status === 'canceled' && <Badge tone="red" className="ml-2">{t('inventory.status_canceled')}</Badge>}
                      {(d.order || d.supplier?.name || d.comment) && <div className="mt-0.5 truncate text-xs text-slate-500">{d.order ? t('inventory.orderRef', { n: d.order.number }) : d.supplier?.name ?? d.comment}</div>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{date.format(new Date(`${d.docDate}T00:00`))}</td>
                    <td className="hidden px-4 py-3 text-slate-600 md:table-cell">{d.warehouse.name}{d.toWarehouse && ` → ${d.toWarehouse.name}`}</td>
                    <td className="hidden px-4 py-3 text-right text-slate-600 sm:table-cell">{d.lineCount} · {qty(d.totalQty)}</td>
                    <td className="hidden px-4 py-3 text-right text-slate-900 lg:table-cell">{d.totalCost != null && d.currency ? money(d.totalCost, d.currency) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={page} total={list.data.total} limit={LIMIT} onPage={(n) => void navigate({ to: '/inventory', search: { ...s, page: n }, replace: true })} />
          </div>
        )}
      </Card>
    </>
  );
}

function WarehouseDialog({ item, onClose }: { item: Warehouse | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<Branch[]>('/branches'), enabled: can('org.settings.read') });
  const [v, setV] = useState({
    name: item?.name ?? '', code: item?.code ?? '', branchId: item?.branchId ?? '', address: item?.address ?? '',
    isDefault: item?.isDefault ?? false, isActive: item?.isActive ?? true, allowNegativeStock: item?.allowNegativeStock ?? false,
  });
  const form = useForm(createWarehouseSchema, async (d) => {
    if (item) await api.patch(`/warehouses/${item.id}`, d); else await api.post('/warehouses', d);
    await qc.invalidateQueries({ queryKey: ['warehouses'] });
    toast(t('common.saved'));
    onClose();
  });
  const f = form.fields;
  const str = (k: 'name' | 'code' | 'address' | 'branchId') => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('inventory.editWarehouse') : t('inventory.addWarehouse')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="wh-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="wh-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({
        ...v, code: v.code.trim() || null, address: v.address.trim() || null, branchId: v.branchId || null,
      }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('inventory.whName')} error={f.name}>{(p) => <Input {...p} value={v.name} onChange={str('name')} autoFocus />}</Field>
        <Field label={t('inventory.whCode')} error={f.code} optional={t('common.optional')}>{(p) => <Input {...p} value={v.code} onChange={str('code')} />}</Field>
        {!!branches.data?.length && (
          <Field label={t('inventory.branch')} optional={t('common.optional')}>{(p) => <Select {...p} value={v.branchId} onChange={str('branchId')}>
            <option value="">{t('common.none')}</option>{branches.data!.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
        )}
        <Field label={t('inventory.address')} error={f.address} optional={t('common.optional')}>{(p) => <Input {...p} value={v.address} onChange={str('address')} />}</Field>
        <Checkbox label={t('inventory.makeDefault')} checked={v.isDefault} disabled={item?.isDefault} onChange={(e) => setV({ ...v, isDefault: e.target.checked })} />
        <Checkbox label={t('inventory.isActive')} checked={v.isActive} disabled={v.isDefault} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
        <Checkbox label={t('inventory.allowNegative')} description={t('inventory.allowNegativeHint')} checked={v.allowNegativeStock} onChange={(e) => setV({ ...v, allowNegativeStock: e.target.checked })} />
      </form>
    </Dialog>
  );
}
