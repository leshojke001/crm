import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CreditCard, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input } from '@/components/ui/form';
import { Alert, Badge, Card, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { PaymentProvider } from '@/lib/types';

/** Connection of the organization's own LiqPay and Monobank merchant accounts. */
export function ProvidersPanel() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['payment-providers'], queryFn: () => api.get<PaymentProvider[]>('/payment-providers') });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <Alert tone="error">{errorMessage(t, q.error)}</Alert>;
  return (
    <>
      <p className="mb-4 max-w-2xl text-sm text-slate-600">{t('payments.intro')}</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <ProviderCard kind="liqpay" current={q.data.find((p) => p.kind === 'liqpay')} />
        <ProviderCard kind="monobank" current={q.data.find((p) => p.kind === 'monobank')} />
      </div>
    </>
  );
}

function ProviderCard({ kind, current }: { kind: 'liqpay' | 'monobank'; current?: PaymentProvider }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ publicKey: current?.publicKey ?? '', secret: '', isTest: current?.isTest ?? false, isActive: current?.isActive ?? true });
  const [confirm, setConfirm] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['payment-providers'] });
  const save = useMutation({
    mutationFn: () => api.put('/payment-providers', kind === 'liqpay'
      ? { kind, publicKey: v.publicKey, privateKey: v.secret || undefined, isTest: v.isTest, isActive: v.isActive }
      : { kind, token: v.secret || undefined, isActive: v.isActive }),
    onSuccess: async () => { setV({ ...v, secret: '' }); toast(t('common.saved')); await refresh(); },
  });
  const remove = useMutation({ mutationFn: () => api.delete(`/payment-providers/${kind}`), onSuccess: async () => { setConfirm(false); setV({ publicKey: '', secret: '', isTest: false, isActive: true }); await refresh(); } });
  const secretLabel = kind === 'liqpay' ? t('payments.privateKey') : t('payments.token');
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CreditCard className="h-5 w-5 text-brand-600" />
          <h2 className="font-semibold text-slate-900">{t(`payments.kind_${kind}`)}</h2>
          {current ? (current.isActive ? <Badge tone="green">{t('payments.connected')}</Badge> : <Badge tone="amber">{t('integrations.disabled')}</Badge>) : <Badge>{t('payments.notConnected')}</Badge>}
          {current?.isTest && <Badge tone="amber">{t('payments.test')}</Badge>}
        </div>
        {current && <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" />{t('payments.disconnect')}</Button>}
      </div>
      <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isError && <Alert tone="error">{errorMessage(t, save.error)}</Alert>}
        <p className="text-xs text-slate-500">{t(`payments.where_${kind}`)}</p>
        {kind === 'liqpay' && <Field label={t('payments.publicKey')}>{(p) => <Input {...p} value={v.publicKey} onChange={(e) => setV({ ...v, publicKey: e.target.value })} autoComplete="off" />}</Field>}
        <Field label={secretLabel} hint={current ? t('payments.secretKept') : undefined}>{(p) => (
          <Input {...p} type="password" autoComplete="new-password" value={v.secret} placeholder={current ? '••••••••' : ''} onChange={(e) => setV({ ...v, secret: e.target.value })} />
        )}</Field>
        {kind === 'liqpay' && <Checkbox label={t('payments.sandbox')} description={t('payments.sandboxHint')} checked={v.isTest} onChange={(e) => setV({ ...v, isTest: e.target.checked })} />}
        <Checkbox label={t('integrations.active')} checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
        <div className="flex justify-end"><Button type="submit" loading={save.isPending}>{current ? t('common.save') : t('payments.connect')}</Button></div>
      </form>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={t('payments.disconnectConfirm', { provider: t(`payments.kind_${kind}`) })} confirmLabel={t('payments.disconnect')}
        onConfirm={() => remove.mutate()} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} />
    </Card>
  );
}
