import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { createRoleSchema, isScoped, PERMISSION_CODES, PERMISSIONS, SCOPES, scopeRank, type PermissionCode, type Scope } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Card, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { roleName } from '@/lib/roles';
import { useSession } from '@/lib/session';
import type { Role } from '@/lib/types';
import { useForm } from '@/lib/use-form';

/** Permissions grouped by module for display. */
function useGroups() {
  return useMemo(() => {
    const groups = new Map<string, PermissionCode[]>();
    for (const code of PERMISSION_CODES) {
      const m = PERMISSIONS[code].module;
      groups.set(m, [...(groups.get(m) ?? []), code]);
    }
    return [...groups.entries()];
  }, []);
}

export function RolesPage() {
  const { t } = useTranslation();
  const { can } = useSession();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<Role[]>('/roles') });
  const [editing, setEditing] = useState<Role | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/roles/${id}`),
    onSuccess: () => { setDeleting(null); void qc.invalidateQueries({ queryKey: ['roles'] }); },
  });
  const manage = can('team.role.manage');

  return (
    <>
      <PageHeader title={t('roles.title')} subtitle={t('roles.subtitle')}
        actions={manage && <Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />{t('roles.create')}</Button>} />
      {roles.isPending ? <Spinner /> : roles.isError ? <Alert tone="error">{errorMessage(t, roles.error)}</Alert> : (
        <div className="grid gap-4 md:grid-cols-2">
          {roles.data.map((r) => (
            <Card key={r.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 font-semibold text-slate-900">
                    {roleName(t, r)} {r.systemKey && <Badge tone="brand">{t('roles.system')}</Badge>}
                  </h2>
                  {r.description && <p className="mt-1 text-sm text-slate-500">{r.description}</p>}
                </div>
                {manage && (
                  <div className="flex shrink-0 gap-1">
                    {r.systemKey === 'admin' ? <Lock className="m-2 h-4 w-4 text-slate-300" aria-label={t('roles.systemAdminHint')} /> : (
                      <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setEditing(r)}><Pencil className="h-4 w-4" /></Button>
                    )}
                    {!r.systemKey && <Button variant="danger-ghost" size="icon" aria-label={t('common.delete')} onClick={() => setDeleting(r)}><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                )}
              </div>
              <div className="mt-4 flex-1 text-sm text-slate-600">
                {r.systemKey === 'admin' ? <p>{t('roles.systemAdminHint')}</p> : r.permissions.length === 0 ? <p className="text-slate-400">{t('common.none')}</p> : (
                  <ul className="list-inside list-disc space-y-0.5">{r.permissions.map((p) => (
                    <li key={p}>{t(`permissions.${p}`)}{r.scopes[p] && r.scopes[p] !== 'all' && <span className="text-slate-400"> · {t(`roles.scope_${r.scopes[p]}`)}</span>}</li>
                  ))}</ul>
                )}
              </div>
              <div className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">{t('roles.members')}: {r.memberCount}</div>
            </Card>
          ))}
        </div>
      )}
      {editing && <RoleDialog role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}
        title={deleting?.memberCount ? t('roles.inUse') : t('roles.deleteConfirm', { name: deleting?.name })}
        confirmLabel={t('common.delete')} loading={remove.isPending} error={remove.error ? errorMessage(t, remove.error) : undefined}
        onConfirm={() => deleting && remove.mutate(deleting.id)} />
    </>
  );
}

function RoleDialog({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const { me, refreshMe } = useSession();
  const groups = useGroups();
  const own = new Set(me?.current?.permissions ?? []);
  const [v, setV] = useState({ name: role?.name ?? '', description: role?.description ?? '', permissions: role?.permissions ?? [] as PermissionCode[] });
  const [scopes, setScopes] = useState<Partial<Record<PermissionCode, Scope>>>(role?.scopes ?? {});
  const ownScope = (c: PermissionCode): Scope => (me?.current?.isOwner ? 'all' : me?.current?.scopes[c] ?? 'all');
  const system = !!role?.systemKey;
  const form = useForm(createRoleSchema, async (d) => {
    const body = system ? { description: d.description, permissions: d.permissions, scopes: d.scopes } : d;
    if (role) await api.patch(`/roles/${role.id}`, body); else await api.post('/roles', body);
    await qc.invalidateQueries({ queryKey: ['roles'] });
    await refreshMe();
    toast(t('common.saved'));
    onClose();
  });
  const toggle = (code: PermissionCode, on: boolean) => setV((x) => ({ ...x, permissions: on ? [...x.permissions, code] : x.permissions.filter((p) => p !== code) }));

  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={role ? t('roles.editRole') : t('roles.create')}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" form="role-form" loading={form.pending}>{t('common.save')}</Button>
      </>}>
      <form id="role-form" className="space-y-4" noValidate
        onSubmit={(e) => void form.handle({
          name: system ? role!.name : v.name, description: v.description.trim() || null, permissions: v.permissions,
          scopes: Object.fromEntries(v.permissions.filter(isScoped).map((c) => [c, scopes[c] ?? ownScope(c)])),
        }, e)}>
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('roles.name')} error={form.fields.name}>
          {(p) => <Input {...p} value={system ? roleName(t, role!) : v.name} disabled={system} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <Field label={t('roles.description')} optional={t('common.optional')}>
          {(p) => <Textarea {...p} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">{t('roles.permissions')}</legend>
          <div className="space-y-3">
            {groups.map(([module, codes]) => (
              <div key={module} className="rounded-lg border border-slate-200">
                <div className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t(`permissions.module_${module}`)}</div>
                <div className="grid p-1 sm:grid-cols-2">
                  {codes.map((c) => (
                    <div key={c} className="flex flex-col">
                      <Checkbox label={t(`permissions.${c}`)} checked={v.permissions.includes(c)} disabled={!own.has(c)}
                        onChange={(e) => toggle(c, e.target.checked)} />
                      {isScoped(c) && v.permissions.includes(c) && (
                        <label className="mb-1 ml-9 flex items-center gap-2 text-xs text-slate-500">
                          {t('roles.scope')}
                          <Select className="h-8 w-auto text-xs" value={scopes[c] ?? ownScope(c)} onChange={(e) => setScopes({ ...scopes, [c]: e.target.value as Scope })}>
                            {SCOPES.map((s) => <option key={s} value={s} disabled={scopeRank(s) > scopeRank(ownScope(c))}>{t(`roles.scope_${s}`)}</option>)}
                          </Select>
                        </label>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}
