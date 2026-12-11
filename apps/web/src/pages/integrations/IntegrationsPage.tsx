import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { AlertTriangle, Copy, Download, KeyRound, Pencil, Plus, Store, Trash2 } from 'lucide-react';
import { createIntegrationSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Integration } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { useWarehouses } from '../catalog/common';
import { useActiveMembers } from '../clients/common';
import { usePriceLists } from '../pricing/common';
import { downloadOpenCartModule } from './module';
import { WebhooksPanel } from './WebhooksPanel';
import { ProvidersPanel } from '../payments/ProvidersPanel';
import { CarrierPanel } from '../shipping/CarrierPanel';
import { TelephonyPanel } from '../telephony/TelephonyPanel';
import { Tabs } from '@/components/ui/tabs';
import { useSession } from '@/lib/session';

const useIntegrations = () => useQuery({ queryKey: ['integrations'], queryFn: () => api.get<Integration[]>('/integrations') });

/** Online shops connected to andQ: the shop takes prices and stock from andQ and sends its orders here. */
export function IntegrationsPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const tabs = [
    ...(can('integration.shop.manage') ? [{ id: 'shops' as const, label: t('integrations.shops') }] : []),
    ...(can('finance.provider.manage') ? [{ id: 'payments' as const, label: t('payments.providersTab') }] : []),
    ...(can('integration.carrier.manage') ? [{ id: 'delivery' as const, label: t('shipping.tab') }] : []),
    ...(can('integration.telephony.manage') ? [{ id: 'telephony' as const, label: t('telephony.tab') }] : []),
    ...(can('integration.webhook.manage') ? [{ id: 'webhooks' as const, label: t('webhooks.title') }] : []),
  ];
  const [tab, setTab] = useState(tabs[0]?.id ?? 'shops');
  return (
    <>
      <PageHeader title={t('integrations.title')} subtitle={t('integrations.subtitle')} />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'shops' ? <ShopsPanel /> : tab === 'payments' ? <ProvidersPanel /> : tab === 'delivery' ? <CarrierPanel /> : tab === 'telephony' ? <TelephonyPanel /> : <WebhooksPanel />}
    </>
  );
}

function ShopsPanel() {
  const { t } = useTranslation();
  const list = useIntegrations();
  const [editing, setEditing] = useState<Integration | 'new' | null>(null);
  const [shownKey, setShownKey] = useState<Integration | null>(null);

  return (
    <>
      <div className="mb-4 flex justify-end"><Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />{t('integrations.add')}</Button></div>
      <HowTo />
      {list.isPending ? <Spinner /> : list.isError ? <Alert tone="error">{errorMessage(t, list.error)}</Alert> : !list.data.length ? <EmptyState>{t('integrations.empty')}</EmptyState> : (
        <div className="space-y-4">
          {list.data.map((i) => <IntegrationCard key={i.id} item={i} onEdit={() => setEditing(i)} onKey={setShownKey} />)}
        </div>
      )}
      {editing && <IntegrationDialog item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onCreated={setShownKey} />}
      {shownKey && <KeyDialog item={shownKey} onClose={() => setShownKey(null)} />}
    </>
  );
}

function HowTo() {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try { await downloadOpenCartModule(); } catch { toast(t('errors.generic')); } finally { setBusy(false); }
  };
  return (
    <Card className="mb-6 p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="font-semibold text-slate-900">{t('integrations.howTitle')}</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-slate-600">
            <li>{t('integrations.step1')}</li>
            <li>{t('integrations.step2')}</li>
            <li>{t('integrations.step3')}</li>
            <li>{t('integrations.step4')}</li>
          </ol>
          <p className="mt-2 text-xs text-slate-500">{t('integrations.howNote')}</p>
        </div>
        <Button variant="secondary" onClick={() => void download()} loading={busy}><Download className="h-4 w-4" />{t('integrations.download')}</Button>
      </div>
    </Card>
  );
}

function IntegrationCard({ item: i, onEdit, onKey }: { item: Integration; onEdit: () => void; onKey: (i: Integration) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState<'key' | 'delete' | null>(null);
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const at = (v: string | null) => (v ? when.format(new Date(v)) : t('integrations.never'));
  const rotate = useMutation({
    mutationFn: () => api.post<Integration>(`/integrations/${i.id}/key`, {}),
    onSuccess: async (res) => { setConfirm(null); await qc.invalidateQueries({ queryKey: ['integrations'] }); onKey(res); },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/integrations/${i.id}`),
    onSuccess: async () => { setConfirm(null); toast(t('integrations.deleted')); await qc.invalidateQueries({ queryKey: ['integrations'] }); },
  });
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid h-9 w-9 place-items-center rounded-lg bg-brand-50 text-brand-700"><Store className="h-5 w-5" /></span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">{i.name}</span>
              <Badge>{t(`integrations.kind_${i.kind}`)}</Badge>
              {i.isActive ? <Badge tone="green">{t('integrations.active')}</Badge> : <Badge tone="amber">{t('integrations.disabled')}</Badge>}
            </div>
            {i.shopUrl && <a href={i.shopUrl} target="_blank" rel="noreferrer" className="text-sm text-brand-600 hover:underline">{i.shopUrl}</a>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={onEdit}><Pencil className="h-4 w-4" />{t('common.edit')}</Button>
          <Button variant="ghost" onClick={() => setConfirm('key')}><KeyRound className="h-4 w-4" />{t('integrations.newKey')}</Button>
          <Button variant="ghost" onClick={() => setConfirm('delete')}><Trash2 className="h-4 w-4" />{t('common.delete')}</Button>
        </div>
      </div>
      <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="text-xs text-slate-500">{t('integrations.warehouse')}</dt><dd className="text-slate-800">{i.warehouse.name}</dd></div>
        <div><dt className="text-xs text-slate-500">{t('integrations.priceList')}</dt><dd className="text-slate-800">{i.priceList?.name ?? t('integrations.basePrices')}</dd></div>
        <div><dt className="text-xs text-slate-500">{t('integrations.member')}</dt><dd className="text-slate-800">{i.member.name}</dd></div>
        <div><dt className="text-xs text-slate-500">{t('integrations.key')}</dt><dd className="font-mono text-slate-800">{i.keyPrefix}…</dd></div>
        <div><dt className="text-xs text-slate-500">{t('integrations.lastFeed')}</dt><dd className="text-slate-800">{at(i.lastFeedAt)}</dd></div>
        <div><dt className="text-xs text-slate-500">{t('integrations.lastOrder')}</dt><dd className="text-slate-800">{at(i.lastOrderAt)}</dd></div>
        <div><dt className="text-xs text-slate-500">{t('integrations.orders')}</dt><dd className="tabular-nums text-slate-800">{i.ordersCount}</dd></div>
      </dl>
      {i.lastError && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t('integrations.lastError', { date: at(i.lastErrorAt) })} {shopError(t, i.lastError)}</span>
        </div>
      )}
      <ConfirmDialog open={confirm === 'key'} onOpenChange={(o) => !o && setConfirm(null)} title={t('integrations.newKeyConfirm')} confirmLabel={t('integrations.newKey')}
        onConfirm={() => rotate.mutate()} loading={rotate.isPending} error={rotate.error ? errorMessage(t, rotate.error) : undefined} />
      <ConfirmDialog open={confirm === 'delete'} onOpenChange={(o) => !o && setConfirm(null)} title={t('integrations.deleteConfirm', { name: i.name })} confirmLabel={t('common.delete')}
        onConfirm={() => remove.mutate()} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} />
    </Card>
  );
}

/** "shop_sku_unknown {"skus":["A"]}" → a readable sentence. */
function shopError(t: TFunction, raw: string) {
  const [code, ...rest] = raw.split(' ');
  if (code === 'shop_sku_unknown') {
    try { return t('errors.shop_sku_unknown_list', { skus: (JSON.parse(rest.join(' ')) as { skus: string[] }).skus.join(', ') }); } catch { /* fall through */ }
  }
  const key = `errors.${code}`;
  const msg = t(key);
  return msg === key ? raw : msg;
}

function IntegrationDialog({ item, onClose, onCreated }: { item: Integration | null; onClose: () => void; onCreated: (i: Integration) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const warehouses = useWarehouses();
  const lists = usePriceLists();
  const members = useActiveMembers();
  const [v, setV] = useState({
    name: item?.name ?? '', shopUrl: item?.shopUrl ?? '', warehouseId: item?.warehouse.id ?? '', priceListId: item?.priceList?.id ?? '',
    memberId: item?.member.id ?? '', isActive: item?.isActive ?? true,
  });
  const whs = (warehouses.data ?? []).filter((w) => w.isActive || w.id === v.warehouseId);
  const warehouseId = v.warehouseId || whs.find((w) => w.isDefault)?.id || whs[0]?.id || '';
  const form = useForm(createIntegrationSchema, async (d) => {
    const body = { name: d.name, shopUrl: d.shopUrl, warehouseId: d.warehouseId, priceListId: d.priceListId ?? null, ...(d.memberId && { memberId: d.memberId }) };
    if (item) {
      await api.patch<Integration>(`/integrations/${item.id}`, { ...body, isActive: v.isActive });
      toast(t('common.saved'));
    } else {
      onCreated(await api.post<Integration>('/integrations', body));
    }
    await qc.invalidateQueries({ queryKey: ['integrations'] });
    onClose();
  });
  const f = form.fields;
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('integrations.edit') : t('integrations.add')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="integration-form" loading={form.pending}>{item ? t('common.save') : t('integrations.connect')}</Button></>}>
      <form id="integration-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({
        kind: 'opencart', name: v.name, shopUrl: v.shopUrl, warehouseId, priceListId: v.priceListId || null, memberId: v.memberId || undefined,
      }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('integrations.name')} hint={t('integrations.nameHint')} error={f.name}>{(p) => <Input {...p} value={v.name} maxLength={100} onChange={set('name')} autoFocus />}</Field>
        <Field label={t('integrations.shopUrl')} optional={t('common.optional')} error={f.shopUrl}>{(p) => <Input {...p} type="url" placeholder="https://" value={v.shopUrl} onChange={set('shopUrl')} />}</Field>
        <Field label={t('integrations.warehouse')} hint={t('integrations.warehouseHint')} error={f.warehouseId}>{(p) => (
          <Select {...p} value={warehouseId} onChange={set('warehouseId')}>
            {whs.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        )}</Field>
        <Field label={t('integrations.priceList')} hint={t('integrations.priceListHint')} error={f.priceListId}>{(p) => (
          <Select {...p} value={v.priceListId} onChange={set('priceListId')}>
            <option value="">{t('integrations.basePrices')}</option>
            {(lists.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name} ({l.currency})</option>)}
          </Select>
        )}</Field>
        {members.length > 0 && (
          <Field label={t('integrations.member')} hint={t('integrations.memberHint')} error={f.memberId}>{(p) => (
            <Select {...p} value={v.memberId} onChange={set('memberId')}>
              {!item && <option value="">{t('integrations.memberMe')}</option>}
              {members.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
            </Select>
          )}</Field>
        )}
        {item && <Checkbox label={t('integrations.active')} description={t('integrations.activeHint')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />}
      </form>
    </Dialog>
  );
}

function KeyDialog({ item, onClose }: { item: Integration; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<string | null>(null);
  const origin = window.location.origin;
  const copy = (what: string, value: string) => void navigator.clipboard.writeText(value).then(() => setCopied(what));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('integrations.keyTitle', { name: item.name })}
      footer={<Button onClick={onClose}>{t('integrations.keySaved')}</Button>}>
      <div className="space-y-4">
        <Alert tone="info">{t('integrations.keyOnce')}</Alert>
        <Field label={t('integrations.andqUrl')}>{(p) => (
          <div className="flex gap-2"><Input {...p} readOnly value={origin} className="font-mono" /><Button variant="secondary" onClick={() => copy('url', origin)}><Copy className="h-4 w-4" />{copied === 'url' ? t('integrations.copied') : t('integrations.copy')}</Button></div>
        )}</Field>
        <Field label={t('integrations.key')}>{(p) => (
          <div className="flex gap-2"><Input {...p} readOnly value={item.apiKey ?? ''} className="font-mono" onFocus={(e) => e.target.select()} /><Button variant="secondary" onClick={() => copy('key', item.apiKey ?? '')}><Copy className="h-4 w-4" />{copied === 'key' ? t('integrations.copied') : t('integrations.copy')}</Button></div>
        )}</Field>
      </div>
    </Dialog>
  );
}
