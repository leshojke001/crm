import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Trash2, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage, fieldErrors } from '@/lib/errors';
import type { ShippingCarrier } from '@/lib/types';
import { carrierError, searchCities, searchWarehouses } from './DeliveryCard';

/** Connection of the organization's own Nova Poshta business account. */
export function CarrierPanel() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['shipping-carriers'], queryFn: () => api.get<ShippingCarrier[]>('/shipping-carriers') });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  const np = q.data.find((c) => c.kind === 'novaposhta');
  const up = q.data.find((c) => c.kind === 'ukrposhta');
  return (
    <>
      <p className="mb-4 max-w-2xl text-sm text-slate-600">{t('shipping.intro')}</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <NovaPoshtaCard key={np?.updatedAt ?? 'new'} current={np} />
        <UkrposhtaCard key={up?.updatedAt ?? 'new-up'} current={up} />
      </div>
    </>
  );
}

function NovaPoshtaCard({ current }: { current?: ShippingCarrier }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({
    apiKey: '', isActive: current?.isActive ?? true, senderPhone: current?.sender?.phone ?? '', defaultPayer: current?.defaultPayer ?? 'recipient',
    defaultDescription: current?.defaultDescription ?? '', defaultWeight: current?.defaultWeight ? String(current.defaultWeight) : '',
  });
  const [city, setCity] = useState<PickerItem | null>(current?.city ? { id: current.city.ref, label: current.city.name } : null);
  const [wh, setWh] = useState<PickerItem | null>(current?.warehouse ? { id: current.warehouse.ref, label: current.warehouse.name } : null);
  const [confirm, setConfirm] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['shipping-carriers'] });
  const save = useMutation({
    mutationFn: () => api.put<ShippingCarrier>('/shipping-carriers', {
      kind: 'novaposhta', apiKey: v.apiKey || undefined, isActive: v.isActive, senderPhone: current ? v.senderPhone || undefined : undefined,
      ...(city && { city: { ref: city.id, name: city.label } }), ...(city && wh && { warehouse: { ref: wh.id, name: wh.label } }),
      defaultPayer: v.defaultPayer, defaultDescription: v.defaultDescription, defaultWeight: v.defaultWeight || undefined,
    }),
    onSuccess: async () => { toast(t('common.saved')); await refresh(); },
  });
  const remove = useMutation({ mutationFn: () => api.delete('/shipping-carriers/novaposhta'), onSuccess: async () => { setConfirm(false); await refresh(); } });
  const fe = fieldErrors(t, save.error);
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Truck className="h-5 w-5 text-brand-600" />
          <h2 className="font-semibold text-slate-900">{t('shipping.kind_novaposhta')}</h2>
          {current ? (!current.isActive ? <Badge tone="amber">{t('integrations.disabled')}</Badge> : current.ready ? <Badge tone="green">{t('payments.connected')}</Badge> : <Badge tone="amber">{t('shipping.notReady')}</Badge>) : <Badge>{t('payments.notConnected')}</Badge>}
        </div>
        {current && <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" />{t('payments.disconnect')}</Button>}
      </div>
      <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isError && !Object.keys(fe).length && <Alert tone="error">{carrierError(t, save.error)}</Alert>}
        <p className="text-xs text-slate-500">{t('shipping.whereKey')}</p>
        <Field label={t('shipping.apiKey')} hint={current ? t('payments.secretKept') : undefined}>{(p) => (
          <Input {...p} type="password" autoComplete="new-password" value={v.apiKey} placeholder={current ? '••••••••' : ''} onChange={(e) => setV({ ...v, apiKey: e.target.value })} />
        )}</Field>
        {current?.sender && (
          <>
            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <div className="text-xs text-slate-500">{t('shipping.sender')}</div>
              <div className="text-slate-900">{current.sender.name}{current.sender.contactName && ` · ${current.sender.contactName}`}</div>
            </div>
            <Field label={t('shipping.senderPhone')} error={fe.senderPhone}>{(p) => <Input {...p} type="tel" value={v.senderPhone} onChange={(e) => setV({ ...v, senderPhone: e.target.value })} />}</Field>
            <p className="text-sm font-medium text-slate-700">{t('shipping.senderBranch')}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('shipping.city')}>{(p) => <RecordPicker id={p.id} value={city} onChange={(c) => { setCity(c); setWh(null); }} search={searchCities} queryKey="np-cities" placeholder={t('shipping.cityPlaceholder')} />}</Field>
              <Field label={t('shipping.warehouse')}>{(p) => (
                <RecordPicker id={p.id} value={wh} onChange={setWh} search={searchWarehouses(city?.id ?? '', t('shipping.postomat'))} queryKey={`np-wh-${city?.id ?? ''}`} disabled={!city}
                  placeholder={city ? t('shipping.warehousePlaceholder') : t('shipping.cityFirst')} />
              )}</Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={t('shipping.defaultPayer')}>{(p) => (
                <Select {...p} value={v.defaultPayer} onChange={(e) => setV({ ...v, defaultPayer: e.target.value as 'sender' | 'recipient' })}>
                  <option value="recipient">{t('shipping.payer_recipient')}</option>
                  <option value="sender">{t('shipping.payer_sender')}</option>
                </Select>
              )}</Field>
              <Field label={t('shipping.defaultWeight')} optional={t('common.optional')} error={fe.defaultWeight}>{(p) => <Input {...p} inputMode="decimal" value={v.defaultWeight} onChange={(e) => setV({ ...v, defaultWeight: e.target.value })} />}</Field>
              <Field label={t('shipping.defaultDescription')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.defaultDescription} onChange={(e) => setV({ ...v, defaultDescription: e.target.value })} />}</Field>
            </div>
          </>
        )}
        <Checkbox label={t('integrations.active')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
        <div className="flex justify-end"><Button type="submit" loading={save.isPending}>{current ? t('common.save') : t('payments.connect')}</Button></div>
      </form>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={t('shipping.disconnectConfirm')} confirmLabel={t('payments.disconnect')}
        onConfirm={() => remove.mutate()} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} />
    </Card>
  );
}

function UkrposhtaCard({ current }: { current?: ShippingCarrier }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({
    bearerEcom: '', counterpartyToken: '', bearerTracking: '', senderUuid: current?.senderUuid ?? '', isActive: current?.isActive ?? true,
    defaultPayer: current?.defaultPayer ?? 'recipient', defaultDescription: current?.defaultDescription ?? '', defaultWeight: current?.defaultWeight ? String(current.defaultWeight) : '',
  });
  const [confirm, setConfirm] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['shipping-carriers'] });
  const save = useMutation({
    mutationFn: () => api.put<ShippingCarrier>('/shipping-carriers', {
      kind: 'ukrposhta', bearerEcom: v.bearerEcom || undefined, counterpartyToken: v.counterpartyToken || undefined, bearerTracking: v.bearerTracking || undefined,
      senderUuid: v.senderUuid || undefined, isActive: v.isActive, defaultPayer: v.defaultPayer, defaultDescription: v.defaultDescription, defaultWeight: v.defaultWeight || undefined,
    }),
    onSuccess: async () => { setV({ ...v, bearerEcom: '', counterpartyToken: '', bearerTracking: '' }); toast(t('common.saved')); await refresh(); },
  });
  const remove = useMutation({ mutationFn: () => api.delete('/shipping-carriers/ukrposhta'), onSuccess: async () => { setConfirm(false); await refresh(); } });
  const fe = fieldErrors(t, save.error);
  const secretField = (k: 'bearerEcom' | 'counterpartyToken' | 'bearerTracking') => (
    <Field label={t(`shipping.up_${k}`)} hint={current ? t('payments.secretKept') : undefined}>{(p) => (
      <Input {...p} type="password" autoComplete="new-password" value={v[k]} placeholder={current ? '••••••••' : ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    )}</Field>
  );
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Truck className="h-5 w-5 text-brand-600" />
          <h2 className="font-semibold text-slate-900">{t('shipping.kind_ukrposhta')}</h2>
          {current ? (current.isActive ? <Badge tone="green">{t('payments.connected')}</Badge> : <Badge tone="amber">{t('integrations.disabled')}</Badge>) : <Badge>{t('payments.notConnected')}</Badge>}
        </div>
        {current && <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" />{t('payments.disconnect')}</Button>}
      </div>
      <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isError && !Object.keys(fe).length && <Alert tone="error">{carrierError(t, save.error)}</Alert>}
        <p className="text-xs text-slate-500">{t('shipping.up_where')}</p>
        {secretField('bearerEcom')}
        {secretField('counterpartyToken')}
        {secretField('bearerTracking')}
        <Field label={t('shipping.up_senderUuid')} error={fe.senderUuid} hint={current?.sender?.name ? `${t('shipping.sender')}: ${current.sender.name}` : t('shipping.up_senderHint')}>{(p) => (
          <Input {...p} value={v.senderUuid} onChange={(e) => setV({ ...v, senderUuid: e.target.value })} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
        )}</Field>
        {current && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('shipping.defaultPayer')}>{(p) => (
              <Select {...p} value={v.defaultPayer} onChange={(e) => setV({ ...v, defaultPayer: e.target.value as 'sender' | 'recipient' })}>
                <option value="recipient">{t('shipping.payer_recipient')}</option>
                <option value="sender">{t('shipping.payer_sender')}</option>
              </Select>
            )}</Field>
            <Field label={t('shipping.defaultWeight')} optional={t('common.optional')} error={fe.defaultWeight}>{(p) => <Input {...p} inputMode="decimal" value={v.defaultWeight} onChange={(e) => setV({ ...v, defaultWeight: e.target.value })} />}</Field>
            <Field label={t('shipping.defaultDescription')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.defaultDescription} onChange={(e) => setV({ ...v, defaultDescription: e.target.value })} />}</Field>
          </div>
        )}
        <Checkbox label={t('integrations.active')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
        <div className="flex justify-end"><Button type="submit" loading={save.isPending}>{current ? t('common.save') : t('payments.connect')}</Button></div>
      </form>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={t('shipping.disconnectConfirmUp')} confirmLabel={t('payments.disconnect')}
        onConfirm={() => remove.mutate()} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} />
    </Card>
  );
}
