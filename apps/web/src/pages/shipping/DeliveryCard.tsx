import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Ban, ExternalLink, Package, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/misc';
import { RecordPicker, type PickerItem } from '@/components/ui/picker';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { useSession } from '@/lib/session';
import type { CarrierAvailable, Contact, Order, Shipment, ShipmentStatus } from '@/lib/types';
import { useMoney } from '../deals/common';

export const shipmentTone: Record<ShipmentStatus, 'gray' | 'amber' | 'green' | 'red' | 'brand'> = {
  created: 'gray', in_transit: 'brand', arrived: 'amber', delivered: 'green', returning: 'red', returned: 'red', canceled: 'gray',
};

/** The carrier's own words are often the most useful part of its refusal. */
export function carrierError(t: TFunction, err: unknown) {
  const msg = errorMessage(t, err);
  const detail = err instanceof ApiError && err.details && typeof err.details === 'object' ? (err.details as { detail?: string }).detail : undefined;
  return detail && err instanceof ApiError && err.code === 'carrier_rejected' ? `${msg} ${detail}` : msg;
}

export const searchCities = (q: string) =>
  api.get<{ ref: string; name: string; hint: string }[]>(`/shipping/novaposhta/cities?q=${encodeURIComponent(q)}`).then((r) => r.map((c) => ({ id: c.ref, label: c.name, hint: c.hint })));
export const searchWarehouses = (cityRef: string, postomat: string) => (q: string) =>
  api.get<{ ref: string; name: string; postomat: boolean }[]>(`/shipping/novaposhta/warehouses?cityRef=${encodeURIComponent(cityRef)}&q=${encodeURIComponent(q)}`)
    .then((r) => r.map((w) => ({ id: w.ref, label: w.name, hint: w.postomat ? postomat : undefined })));

/** Delivery notes (ТТН) of an order and their tracking. */
export function DeliveryCard({ order: o }: { order: Order }) {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const qc = useQueryClient();
  const money = useMoney();
  const carriers = useQuery({ queryKey: ['shipping-carriers', 'available'], queryFn: () => api.get<CarrierAvailable[]>('/shipping-carriers/available') });
  const list = useQuery({ queryKey: ['orders', o.id, 'shipments'], queryFn: () => api.get<Shipment[]>(`/orders/${o.id}/shipments`) });
  const [creating, setCreating] = useState<CarrierAvailable | null>(null);
  const [canceling, setCanceling] = useState<Shipment | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: ['orders', o.id, 'shipments'] });
  const refresh = useMutation({ mutationFn: (id: string) => api.post<Shipment>(`/shipments/${id}/refresh`, {}), onSuccess: reload });
  const cancel = useMutation({ mutationFn: (id: string) => api.post<Shipment>(`/shipments/${id}/cancel`, {}), onSuccess: async () => { setCanceling(null); await reload(); } });
  const available = carriers.data ?? [];
  if (!available.length && !list.data?.length) return null;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });
  const canCreate = o.status !== 'canceled' && can('sales.order.ship');
  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t('shipping.title')}</h2>
        {canCreate && (
          <div className="flex flex-wrap gap-2">
            {available.map((c) => (
              <Button key={c.kind} variant="secondary" size="sm" onClick={() => setCreating(c)}>
                <Plus className="h-4 w-4" />{available.length > 1 ? t('shipping.createVia', { carrier: t(`shipping.kind_${c.kind}`) }) : t('shipping.create')}
              </Button>
            ))}
          </div>
        )}
      </div>
      {refresh.isError && <Alert tone="error" className="mb-3">{carrierError(t, refresh.error)}</Alert>}
      {!list.data?.length ? <p className="text-sm text-slate-400">{t('shipping.none')}</p> : (
        <ul className="divide-y divide-slate-100 text-sm">
          {list.data.map((s) => (
            <li key={s.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Package className="h-4 w-4 text-slate-400" />
                <a href={s.trackingUrl} target="_blank" rel="noreferrer" className="font-mono font-medium text-brand-600 hover:underline">{s.number}</a>
                <Badge tone={shipmentTone[s.status]}>{t(`shipping.status_${s.status}`)}</Badge>
                <span className="text-xs text-slate-500">{t(`shipping.kind_${s.carrier}`)}</span>
                <span className="ml-auto flex gap-1">
                  {s.status !== 'canceled' && s.status !== 'delivered' && s.status !== 'returned' && (
                    <Button variant="ghost" size="sm" loading={refresh.isPending && refresh.variables === s.id} onClick={() => refresh.mutate(s.id)}><RefreshCw className="h-4 w-4" />{t('shipping.refresh')}</Button>
                  )}
                  {s.status === 'created' && can('sales.order.ship') && <Button variant="ghost" size="sm" onClick={() => setCanceling(s)}><Ban className="h-4 w-4" />{t('shipping.cancel')}</Button>}
                  <a href={s.trackingUrl} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm text-brand-600 hover:bg-brand-50"><ExternalLink className="h-4 w-4" />{t('shipping.track')}</a>
                </span>
              </div>
              {s.statusText && <p className="mt-1 text-xs text-slate-600">{s.statusText}</p>}
              <p className="mt-1 text-xs text-slate-500">
                {[s.recipient.lastName, s.recipient.firstName].join(' ')} · +{s.recipient.phone} · {s.carrier === 'ukrposhta' ? t('shipping.postOffice', { postcode: s.recipient.warehouse.ref, city: s.recipient.city.name }) : `${s.recipient.city.name}, ${s.recipient.warehouse.name}`}
              </p>
              <p className="text-xs text-slate-500">
                {t(`shipping.payer_${s.payer}`)} · {s.weight} {t('shipping.kg')}
                {s.codAmount != null && ` · ${t('shipping.cod')}: ${money(s.codAmount, 'UAH')}`}
                {s.deliveryCost != null && ` · ${t('shipping.cost')}: ${money(s.deliveryCost, 'UAH')}`}
                {s.deliveredAt ? ` · ${t('shipping.deliveredAt', { d: date.format(new Date(s.deliveredAt)) })}` : s.estimatedDelivery && s.status !== 'canceled' ? ` · ${t('shipping.eta', { d: date.format(new Date(s.estimatedDelivery)) })}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-slate-500">{t('shipping.hint')}</p>
      {creating && <CreateShipmentDialog order={o} carrier={creating} onClose={() => setCreating(null)} onDone={reload} />}
      <ConfirmDialog open={!!canceling} onOpenChange={(x) => !x && setCanceling(null)} title={t('shipping.cancelConfirm', { n: canceling?.number ?? '' })} confirmLabel={t('shipping.cancel')}
        onConfirm={() => canceling && cancel.mutate(canceling.id)} loading={cancel.isPending} error={cancel.error ? carrierError(t, cancel.error) : undefined} />
    </Card>
  );
}

function CreateShipmentDialog({ order: o, carrier, onClose, onDone }: { order: Order; carrier: CarrierAvailable; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const toast = useToast();
  const due = Math.max(0, Math.round((o.total - o.returnedTotal - o.paid) * 100) / 100);
  const [v, setV] = useState({
    lastName: '', firstName: '', middleName: '', phone: '', payer: carrier.defaultPayer, weight: String(carrier.defaultWeight ?? 1), seats: '1',
    declaredValue: String(Math.round(o.total - o.returnedTotal)), description: carrier.defaultDescription ?? t('shipping.defaultDescription'),
    cod: due > 0, codAmount: String(due), length: '', width: '', height: '', postcode: '', cityName: '',
  });
  const [city, setCity] = useState<PickerItem | null>(null);
  const [wh, setWh] = useState<PickerItem | null>(null);
  // the order's contact person is the usual recipient
  useQuery({
    queryKey: ['contacts', o.contact?.id, 'for-shipment'], enabled: !!o.contact,
    queryFn: async () => {
      const c = await api.get<Contact>(`/contacts/${o.contact!.id}`);
      setV((x) => ({ ...x, lastName: x.lastName || (c.lastName ?? ''), firstName: x.firstName || (c.firstName ?? ''), middleName: x.middleName || (c.middleName ?? ''), phone: x.phone || (c.phone ?? '') }));
      return c;
    },
  });
  const up = carrier.kind === 'ukrposhta';
  const postomat = !up && !!wh && wh.hint === t('shipping.postomat');
  const create = useMutation({
    mutationFn: () => api.post<Shipment>(`/orders/${o.id}/shipments`, {
      carrier: carrier.kind, lastName: v.lastName, firstName: v.firstName, middleName: v.middleName || undefined, phone: v.phone,
      ...(up ? { postcode: v.postcode, cityName: v.cityName || undefined, length: v.length || undefined }
        : { city: city ? { ref: city.id, name: city.label } : undefined, warehouse: wh ? { ref: wh.id, name: wh.label, postomat } : undefined }),
      payer: v.payer, weight: v.weight, seats: v.seats, declaredValue: v.declaredValue || undefined, description: v.description,
      codAmount: v.cod ? v.codAmount : undefined,
      ...(postomat && { length: v.length, width: v.width, height: v.height }),
    }),
    onSuccess: async (s) => { toast(t('shipping.created', { n: s.number })); onClose(); await onDone(); },
  });
  const fe = fieldErrors(t, create.error);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <Dialog open wide onOpenChange={(x) => !x && onClose()} title={t(`shipping.createTitle_${carrier.kind}`)}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button loading={create.isPending} onClick={() => create.mutate()}>{t('shipping.create')}</Button></>}>
      <div className="space-y-4">
        {create.isError && !Object.keys(fe).length && <Alert tone="error">{carrierError(t, create.error)}</Alert>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('shipping.lastName')} error={fe.lastName}>{(p) => <Input {...p} value={v.lastName} onChange={set('lastName')} />}</Field>
          <Field label={t('shipping.firstName')} error={fe.firstName}>{(p) => <Input {...p} value={v.firstName} onChange={set('firstName')} />}</Field>
          <Field label={t('shipping.middleName')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.middleName} onChange={set('middleName')} />}</Field>
        </div>
        <Field label={t('shipping.phone')} error={fe.phone} hint={t('shipping.phoneHint')}>{(p) => <Input {...p} type="tel" value={v.phone} onChange={set('phone')} placeholder="+380 50 123 45 67" />}</Field>
        {up ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('shipping.postcode')} error={fe.postcode} hint={t('shipping.postcodeHint')}>{(p) => <Input {...p} inputMode="numeric" maxLength={5} value={v.postcode} onChange={set('postcode')} />}</Field>
            <Field label={t('shipping.city')} optional={t('common.optional')}>{(p) => <Input {...p} value={v.cityName} onChange={set('cityName')} />}</Field>
            <Field label={t('shipping.longestSide')} error={fe.length}>{(p) => <Input {...p} inputMode="decimal" value={v.length} onChange={set('length')} />}</Field>
          </div>
        ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('shipping.city')} error={fe['city'] ?? fe['city.ref']}>{(p) => (
            <RecordPicker id={p.id} value={city} onChange={(c) => { setCity(c); setWh(null); }} search={searchCities} queryKey="np-cities" placeholder={t('shipping.cityPlaceholder')} />
          )}</Field>
          <Field label={t('shipping.warehouse')} error={fe['warehouse'] ?? fe['warehouse.ref']}>{(p) => (
            <RecordPicker id={p.id} value={wh ? { ...wh, label: wh.label } : null} onChange={setWh} search={searchWarehouses(city?.id ?? '', t('shipping.postomat'))} queryKey={`np-wh-${city?.id ?? ''}`}
              placeholder={city ? t('shipping.warehousePlaceholder') : t('shipping.cityFirst')} disabled={!city} />
          )}</Field>
        </div>
        )}
        {postomat && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('shipping.length')} error={fe.length}>{(p) => <Input {...p} inputMode="decimal" value={v.length} onChange={set('length')} />}</Field>
            <Field label={t('shipping.width')} error={fe.width}>{(p) => <Input {...p} inputMode="decimal" value={v.width} onChange={set('width')} />}</Field>
            <Field label={t('shipping.height')} error={fe.height}>{(p) => <Input {...p} inputMode="decimal" value={v.height} onChange={set('height')} />}</Field>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('shipping.payer')}>{(p) => (
            <Select {...p} value={v.payer} onChange={set('payer')}>
              <option value="recipient">{t('shipping.payer_recipient')}</option>
              <option value="sender">{t('shipping.payer_sender')}</option>
            </Select>
          )}</Field>
          <Field label={t('shipping.weight')} error={fe.weight}>{(p) => <Input {...p} inputMode="decimal" value={v.weight} onChange={set('weight')} />}</Field>
          {!up && <Field label={t('shipping.seats')} error={fe.seats}>{(p) => <Input {...p} inputMode="numeric" value={v.seats} onChange={set('seats')} />}</Field>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('shipping.description')} error={fe.description}>{(p) => <Input {...p} value={v.description} onChange={set('description')} />}</Field>
          <Field label={t('shipping.declaredValue')} error={fe.declaredValue}>{(p) => <Input {...p} inputMode="decimal" value={v.declaredValue} onChange={set('declaredValue')} />}</Field>
        </div>
        <Checkbox label={t('shipping.codLabel')} description={t('shipping.codHint')} checked={v.cod} onChange={(e) => setV({ ...v, cod: e.target.checked })} />
        {v.cod && <Field label={t('shipping.cod')} error={fe.codAmount}>{(p) => <Input {...p} inputMode="decimal" value={v.codAmount} onChange={set('codAmount')} />}</Field>}
      </div>
    </Dialog>
  );
}
