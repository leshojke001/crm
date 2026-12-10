import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react';
import { createCustomFieldSchema, createTagSchema, CUSTOM_FIELD_ENTITIES, CUSTOM_FIELD_TYPES, TAG_COLORS, updateCustomFieldSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { CustomField, Tag } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { cn } from '@/lib/utils';
import { TAG_CLASSES, TagBadge, useTags } from './common';

/** Tags and custom fields of the organization's CRM. */
export function CrmSettingsPage() {
  const { t } = useTranslation();
  const tags = useTags();
  const fields = useQuery({ queryKey: ['custom-fields', 'all'], queryFn: () => api.get<CustomField[]>('/custom-fields') });
  const [tagEdit, setTagEdit] = useState<Tag | 'new' | null>(null);
  const [fieldEdit, setFieldEdit] = useState<CustomField | 'new' | null>(null);
  const [del, setDel] = useState<{ kind: 'tag' | 'field'; id: string; name: string } | null>(null);
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: (d: { kind: 'tag' | 'field'; id: string }) => api.delete(`/${d.kind === 'tag' ? 'tags' : 'custom-fields'}/${d.id}`),
    onSuccess: async () => { setDel(null); await qc.invalidateQueries(); },
  });

  return (
    <>
      <Link to="/clients" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('clients.backToList')}</Link>
      <PageHeader title={t('clients.settings')} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-1 flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">{t('clients.tagsTitle')}</h2>
            <Button size="sm" onClick={() => setTagEdit('new')}><Plus className="h-4 w-4" />{t('clients.addTag')}</Button>
          </div>
          <p className="mb-4 text-sm text-slate-500">{t('clients.tagsHint')}</p>
          {tags.isPending ? <Spinner /> : tags.isError ? <Alert tone="error">{errorMessage(t, tags.error)}</Alert> : !tags.data.length ? <p className="text-sm text-slate-400">{t('clients.noTags')}</p> : (
            <ul className="divide-y divide-slate-100">
              {tags.data.map((tag) => (
                <li key={tag.id} className="flex items-center gap-3 py-2">
                  <TagBadge tag={tag} />
                  <span className="flex-1 text-xs text-slate-500">{t('clients.usage', { n: tag.usage })}</span>
                  <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setTagEdit(tag)}><Pencil className="h-4 w-4" /></Button>
                  <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDel({ kind: 'tag', id: tag.id, name: tag.name })}><Trash2 className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <div className="mb-1 flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">{t('clients.fieldsTitle')}</h2>
            <Button size="sm" onClick={() => setFieldEdit('new')}><Plus className="h-4 w-4" />{t('clients.addField')}</Button>
          </div>
          <p className="mb-4 text-sm text-slate-500">{t('clients.fieldsHint')}</p>
          {fields.isPending ? <Spinner /> : fields.isError ? <Alert tone="error">{errorMessage(t, fields.error)}</Alert> : !fields.data.length ? <p className="text-sm text-slate-400">{t('clients.noFields')}</p> : (
            <ul className="divide-y divide-slate-100">
              {fields.data.map((f) => (
                <li key={f.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                      {f.label} {f.isRequired && <Badge tone="amber">{t('clients.fieldRequired')}</Badge>}
                    </div>
                    <div className="text-xs text-slate-500">{t(`clients.entity_${f.entityType}`)} · {t(`clients.type_${f.dataType}`)} · <span className="font-mono">{f.key}</span></div>
                  </div>
                  <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setFieldEdit(f)}><Pencil className="h-4 w-4" /></Button>
                  <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDel({ kind: 'field', id: f.id, name: f.label })}><Trash2 className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {tagEdit && <TagDialog item={tagEdit === 'new' ? null : tagEdit} onClose={() => setTagEdit(null)} />}
      {fieldEdit && <FieldDialog item={fieldEdit === 'new' ? null : fieldEdit} onClose={() => setFieldEdit(null)} />}
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)}
        title={del?.kind === 'tag' ? t('clients.deleteTag', { name: del?.name }) : t('clients.deleteField', { name: del?.name })}
        confirmLabel={t('common.delete')} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined}
        onConfirm={() => del && remove.mutate(del)} />
    </>
  );
}

function useSaved(onClose: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  return async () => { await qc.invalidateQueries(); toast(t('common.saved')); onClose(); };
}

function TagDialog({ item, onClose }: { item: Tag | null; onClose: () => void }) {
  const { t } = useTranslation();
  const done = useSaved(onClose);
  const [v, setV] = useState({ name: item?.name ?? '', color: item?.color ?? 'slate' });
  const form = useForm(createTagSchema, async (d) => { if (item) await api.patch(`/tags/${item.id}`, d); else await api.post('/tags', d); await done(); });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('common.edit') : t('clients.addTag')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="tag-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="tag-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle(v, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('clients.tagName')} error={form.fields.name}>{(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} autoFocus />}</Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">{t('clients.color')}</legend>
          <div className="flex flex-wrap gap-2">
            {TAG_COLORS.map((c) => (
              <button key={c} type="button" aria-pressed={v.color === c} aria-label={c} onClick={() => setV({ ...v, color: c })}
                className={cn('h-8 rounded-full px-3 text-xs font-medium ring-1 ring-inset', TAG_CLASSES[c], v.color === c && 'outline-2 outline-offset-2 outline-brand-500')}>
                {v.name || c}
              </button>
            ))}
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}

function FieldDialog({ item, onClose }: { item: CustomField | null; onClose: () => void }) {
  const { t } = useTranslation();
  const done = useSaved(onClose);
  const [v, setV] = useState({
    entityType: item?.entityType ?? 'company', key: item?.key ?? '', label: item?.label ?? '', dataType: item?.dataType ?? 'text',
    options: (item?.options ?? []).join('\n'), isRequired: item?.isRequired ?? false, sortOrder: String(item?.sortOrder ?? 0),
  });
  const options = v.options.split('\n').map((x) => x.trim()).filter(Boolean);
  const form = useForm(item ? updateCustomFieldSchema : createCustomFieldSchema, async (d) => {
    if (item) await api.patch(`/custom-fields/${item.id}`, d); else await api.post('/custom-fields', d);
    await done();
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  // a key is suggested from the label for Latin labels; otherwise the user types it
  const suggestKey = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40);
  const submit = (e: React.FormEvent) => {
    const common = { label: v.label, isRequired: v.isRequired, sortOrder: Number(v.sortOrder) || 0 };
    const opts = v.dataType === 'select' ? options : null;
    void form.handle(item ? { ...common, ...(item.dataType === 'select' && { options: opts }) } : { ...common, entityType: v.entityType, key: v.key, dataType: v.dataType, options: opts }, e);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('common.edit') : t('clients.addField')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="field-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="field-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={submit}>
        {form.error && <Alert tone="error" className="sm:col-span-2">{form.error}</Alert>}
        <div className="sm:col-span-2"><Field label={t('clients.fieldLabel')} error={form.fields.label}>{(p) => <Input {...p} value={v.label} autoFocus
          onChange={(e) => setV({ ...v, label: e.target.value, key: item || (v.key && v.key !== suggestKey(v.label)) ? v.key : suggestKey(e.target.value) })} />}</Field></div>
        <Field label={t('clients.fieldFor')}>{(p) => <Select {...p} value={v.entityType} disabled={!!item} onChange={set('entityType')}>
          {CUSTOM_FIELD_ENTITIES.map((x) => <option key={x} value={x}>{t(`clients.entity_${x}`)}</option>)}</Select>}</Field>
        <Field label={t('clients.fieldType')}>{(p) => <Select {...p} value={v.dataType} disabled={!!item} onChange={set('dataType')}>
          {CUSTOM_FIELD_TYPES.map((x) => <option key={x} value={x}>{t(`clients.type_${x}`)}</option>)}</Select>}</Field>
        <div className="sm:col-span-2"><Field label={t('clients.fieldKey')} hint={t('clients.fieldKeyHint')} error={form.fields.key}>{(p) => <Input {...p} className="font-mono" value={v.key} disabled={!!item} onChange={set('key')} />}</Field></div>
        {v.dataType === 'select' && (
          <div className="sm:col-span-2"><Field label={t('clients.fieldOptions')} hint={t('clients.fieldOptionsHint')} error={form.fields.options}>{(p) => <Textarea {...p} value={v.options} onChange={set('options')} />}</Field></div>
        )}
        <Field label={t('clients.sortOrder')}>{(p) => <Input {...p} type="number" min={0} value={v.sortOrder} onChange={set('sortOrder')} />}</Field>
        <Checkbox label={t('clients.fieldRequired')} checked={v.isRequired} onChange={(e) => setV({ ...v, isRequired: e.target.checked })} className="self-end" />
      </form>
    </Dialog>
  );
}
