import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react';
import { createCategorySchema, createUnitSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import type { Category, Unit } from '@/lib/types';
import { useForm } from '@/lib/use-form';
import { categoryTree, useCategories, useUnits } from './common';

type Del = { kind: 'category' | 'unit'; id: string; name: string };

/** Product categories (a tree) and units of measure. */
export function CatalogSettingsPage() {
  const { t } = useTranslation();
  const categories = useCategories();
  const units = useUnits();
  const qc = useQueryClient();
  const [catEdit, setCatEdit] = useState<Category | 'new' | null>(null);
  const [unitEdit, setUnitEdit] = useState<Unit | 'new' | null>(null);
  const [del, setDel] = useState<Del | null>(null);
  const remove = useMutation({
    mutationFn: (d: Del) => api.delete(`/${d.kind === 'unit' ? 'units' : 'product-categories'}/${d.id}`),
    onSuccess: async () => { setDel(null); await Promise.all(['units', 'product-categories', 'products'].map((k) => qc.invalidateQueries({ queryKey: [k] }))); },
  });

  return (
    <>
      <Link to="/products" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />{t('catalog.back')}</Link>
      <PageHeader title={t('catalog.settings')} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">{t('catalog.categories')}</h2>
            <Button size="sm" onClick={() => setCatEdit('new')}><Plus className="h-4 w-4" />{t('catalog.addCategory')}</Button>
          </div>
          {categories.isPending ? <Spinner /> : categories.isError ? <Alert tone="error">{errorMessage(t, categories.error)}</Alert> : !categories.data.length ? <p className="text-sm text-slate-400">{t('common.none')}</p> : (
            <ul className="divide-y divide-slate-100">
              {categoryTree(categories.data).map(({ c, depth }) => (
                <li key={c.id} className="flex items-center gap-3 py-2" style={{ paddingLeft: depth * 20 }}>
                  <span className="flex-1 text-sm text-slate-900">{c.name}</span>
                  <span className="text-xs text-slate-500">{t('catalog.productCount', { n: c.productCount })}</span>
                  <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setCatEdit(c)}><Pencil className="h-4 w-4" /></Button>
                  <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDel({ kind: 'category', id: c.id, name: c.name })}><Trash2 className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">{t('catalog.units')}</h2>
            <Button size="sm" onClick={() => setUnitEdit('new')}><Plus className="h-4 w-4" />{t('catalog.addUnit')}</Button>
          </div>
          {units.isPending ? <Spinner /> : units.isError ? <Alert tone="error">{errorMessage(t, units.error)}</Alert> : (
            <ul className="divide-y divide-slate-100">
              {units.data.map((u) => (
                <li key={u.id} className="flex items-center gap-3 py-2">
                  <span className="w-14 font-medium text-slate-900">{u.code}</span>
                  <span className="flex-1 text-sm text-slate-700">{u.name}{u.isFractional && <span className="ml-2 text-xs text-slate-400">{t('catalog.fractional')}</span>}</span>
                  <span className="text-xs text-slate-500">{t('catalog.usage', { n: u.usage })}</span>
                  <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setUnitEdit(u)}><Pencil className="h-4 w-4" /></Button>
                  <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDel({ kind: 'unit', id: u.id, name: u.code })}><Trash2 className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {catEdit && <CategoryDialog item={catEdit === 'new' ? null : catEdit} all={categories.data ?? []} onClose={() => setCatEdit(null)} />}
      {unitEdit && <UnitDialog item={unitEdit === 'new' ? null : unitEdit} onClose={() => setUnitEdit(null)} />}
      <ConfirmDialog open={!!del} onOpenChange={(o) => { if (!o) { setDel(null); remove.reset(); } }}
        title={del ? t(del.kind === 'unit' ? 'catalog.deleteUnit' : 'catalog.deleteCategory', { name: del.name }) : ''} confirmLabel={t('common.delete')}
        loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined} onConfirm={() => del && remove.mutate(del)} />
    </>
  );
}

function CategoryDialog({ item, all, onClose }: { item: Category | null; all: Category[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(item?.name ?? '');
  const [parentId, setParentId] = useState(item?.parentId ?? '');
  const form = useForm(createCategorySchema, async (d) => {
    if (item) await api.patch(`/product-categories/${item.id}`, { name: d.name, parentId: d.parentId ?? null });
    else await api.post('/product-categories', d);
    await qc.invalidateQueries({ queryKey: ['product-categories'] });
    toast(t('common.saved'));
    onClose();
  });
  // a category can't be moved under itself or its descendants
  const banned = new Set<string>();
  if (item) { banned.add(item.id); let grew = true; while (grew) { grew = false; for (const c of all) if (c.parentId && banned.has(c.parentId) && !banned.has(c.id)) { banned.add(c.id); grew = true; } } }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('common.edit') : t('catalog.addCategory')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="category-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="category-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle({ name, parentId: parentId || null }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('catalog.categoryName')} error={form.fields.name}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus />}</Field>
        <Field label={t('catalog.parent')} error={form.fields.parentId}>{(p) => <Select {...p} value={parentId} onChange={(e) => setParentId(e.target.value)}>
          <option value="">{t('catalog.topLevel')}</option>
          {categoryTree(all).filter(({ c }) => !banned.has(c.id)).map(({ c, depth }) => <option key={c.id} value={c.id}>{'  '.repeat(depth)}{c.name}</option>)}
        </Select>}</Field>
      </form>
    </Dialog>
  );
}

function UnitDialog({ item, onClose }: { item: Unit | null; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState({ code: item?.code ?? '', name: item?.name ?? '', isFractional: item?.isFractional ?? false });
  const form = useForm(createUnitSchema, async (d) => {
    if (item) await api.patch(`/units/${item.id}`, d); else await api.post('/units', d);
    await qc.invalidateQueries({ queryKey: ['units'] });
    toast(t('common.saved'));
    onClose();
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={item ? t('common.edit') : t('catalog.addUnit')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="unit-form" loading={form.pending}>{t('common.save')}</Button></>}>
      <form id="unit-form" noValidate className="space-y-4" onSubmit={(e) => void form.handle(v, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('catalog.unitCode')} error={form.fields.code}>{(p) => <Input {...p} value={v.code} maxLength={12} onChange={(e) => setV({ ...v, code: e.target.value })} autoFocus />}</Field>
        <Field label={t('catalog.unitName')} error={form.fields.name}>{(p) => <Input {...p} value={v.name} maxLength={40} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
        <Checkbox label={t('catalog.fractional')} description={t('catalog.fractionalHint')} checked={v.isFractional} onChange={(e) => setV({ ...v, isFractional: e.target.checked })} />
      </form>
    </Dialog>
  );
}
