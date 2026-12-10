import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Copy, MailPlus, Pencil, RotateCw, Search, X } from 'lucide-react';
import { createInvitationSchema } from '@crm/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { Alert, Avatar, Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { roleName } from '@/lib/roles';
import { useSession } from '@/lib/session';
import type { Branch, Department, Invitation, Member, Role } from '@/lib/types';
import { departmentTree } from '@/pages/StructurePage';
import { useForm } from '@/lib/use-form';

export function TeamPage() {
  const { t } = useTranslation();
  const { can, me } = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { invite?: boolean };
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [editing, setEditing] = useState<Member | null>(null);
  useEffect(() => { const id = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(id); }, [q]);

  const members = useQuery({ queryKey: ['members', debounced], queryFn: () => api.get<Member[]>(`/members${debounced ? `?q=${encodeURIComponent(debounced)}` : ''}`) });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<Role[]>('/roles'), enabled: can('team.role.read') });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<Branch[]>('/branches'), enabled: can('org.settings.read') });
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api.get<Department[]>('/departments'), enabled: can('org.settings.read') });
  const placement = (m: Member) => [branches.data?.find((b) => b.id === m.branchId)?.name, departments.data?.find((d) => d.id === m.departmentId)?.name].filter(Boolean).join(' / ');
  const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  const inviteOpen = !!search.invite;
  const setInviteOpen = (open: boolean) => void navigate({ to: '/team', search: open ? { invite: true } : {}, replace: true });

  return (
    <>
      <PageHeader title={t('team.title')} subtitle={t('team.subtitle')}
        actions={can('team.member.invite') && <Button onClick={() => setInviteOpen(true)}><MailPlus className="h-4 w-4" />{t('team.invite')}</Button>} />

      <Card>
        <div className="border-b border-slate-100 p-4">
          <div className="relative max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input className="pl-9" placeholder={t('common.search')} aria-label={t('common.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {members.isPending ? <Spinner /> : members.isError ? <Alert tone="error" className="m-4">{errorMessage(t, members.error)}</Alert> : members.data.length === 0 ? <EmptyState>{t('team.empty')}</EmptyState> : (
          <ul className="divide-y divide-slate-100">
            {members.data.map((m) => (
              <li key={m.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar name={m.fullName} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-slate-900">{m.fullName}</span>
                      {m.id === me?.current?.memberId && <span className="text-xs text-slate-400">({t('team.you')})</span>}
                      {m.isOwner && <Badge tone="brand">{t('team.owner')}</Badge>}
                      {m.status !== 'active' && <Badge tone="red">{t(`team.status_${m.status}`)}</Badge>}
                    </div>
                    <div className="truncate text-sm text-slate-500">{m.email}{m.position ? ` · ${m.position}` : ''}</div>
                    {placement(m) && <div className="truncate text-xs text-slate-400">{placement(m)}</div>}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 sm:w-64 sm:justify-end">
                  {m.roles.map((r) => <Badge key={r.id}>{roleName(t, r)}</Badge>)}
                </div>
                <div className="hidden w-32 text-right text-sm text-slate-500 md:block">{m.joinedAt ? fmt.format(new Date(m.joinedAt)) : t('common.none')}</div>
                <div className="sm:w-10">
                  {can('team.member.update') && (
                    <Button variant="ghost" size="icon" aria-label={t('common.edit')} onClick={() => setEditing(m)}><Pencil className="h-4 w-4" /></Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {can('team.member.invite') && <InvitationsCard roles={roles.data ?? []} />}
      {can('team.member.invite') && <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} roles={roles.data ?? []} />}
      {editing && <EditMemberDialog member={editing} roles={roles.data ?? []} branches={branches.data} departments={departments.data} onClose={() => setEditing(null)} />}
    </>
  );
}

function RolePicker({ roles, value, onChange, error }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void; error?: string }) {
  const { t } = useTranslation();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-slate-700">{t('team.roles')}</legend>
      <div className="grid gap-1 rounded-lg border border-slate-200 p-1 sm:grid-cols-2">
        {roles.map((r) => (
          <Checkbox key={r.id} label={roleName(t, r)} description={r.description ?? undefined} checked={value.includes(r.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))} />
        ))}
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </fieldset>
  );
}

function InviteDialog({ open, onOpenChange, roles }: { open: boolean; onOpenChange: (o: boolean) => void; roles: Role[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const employeeRole = useMemo(() => roles.find((r) => r.systemKey === 'employee')?.id, [roles]);
  const [v, setV] = useState({ email: '', position: '', roleIds: [] as string[] });
  const [result, setResult] = useState<{ url: string; emailSent: boolean } | null>(null);
  useEffect(() => {
    if (open) { setV({ email: '', position: '', roleIds: employeeRole ? [employeeRole] : [] }); setResult(null); }
  }, [open, employeeRole]);

  const form = useForm(createInvitationSchema, async (d) => {
    const res = await api.post<{ inviteUrl: string; emailSent: boolean }>('/invitations', d);
    setResult({ url: res.inviteUrl, emailSent: res.emailSent });
    if (res.emailSent) toast(t('team.inviteSent', { email: d.email }));
    void qc.invalidateQueries({ queryKey: ['invitations'] });
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('team.inviteTitle')} description={t('team.inviteHint')}
      footer={result ? <Button onClick={() => onOpenChange(false)}>{t('common.close')}</Button> : <>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
        <Button type="submit" form="invite-form" loading={form.pending}>{t('team.invite')}</Button>
      </>}>
      {result ? (
        <div className="space-y-3">
          <Alert tone={result.emailSent ? 'success' : 'warning'}>{result.emailSent ? t('team.inviteSent', { email: v.email }) : t('team.inviteNotSent')}</Alert>
          <CopyField label={t('team.inviteLink')} value={result.url} />
        </div>
      ) : (
        <form id="invite-form" className="space-y-4" noValidate
          onSubmit={(e) => void form.handle({ email: v.email, roleIds: v.roleIds, ...(v.position.trim() && { position: v.position }) }, e)}>
          {form.error && <Alert tone="error">{form.error}</Alert>}
          <Field label={t('auth.email')} error={form.fields.email}>
            {(p) => <Input {...p} type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} autoFocus />}
          </Field>
          <Field label={t('team.position')} optional={t('common.optional')} error={form.fields.position}>
            {(p) => <Input {...p} value={v.position} onChange={(e) => setV({ ...v, position: e.target.value })} />}
          </Field>
          <RolePicker roles={roles} value={v.roleIds} onChange={(roleIds) => setV({ ...v, roleIds })} error={form.fields.roleIds ? t('team.chooseRoles') : undefined} />
        </form>
      )}
    </Dialog>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Field label={label}>
      {(p) => (
        <div className="flex gap-2">
          <Input {...p} readOnly value={value} onFocus={(e) => e.target.select()} className="font-mono text-xs" />
          <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}>
            <Copy className="h-4 w-4" />{copied ? t('common.copied') : t('common.copy')}
          </Button>
        </div>
      )}
    </Field>
  );
}

function InvitationsCard({ roles }: { roles: Role[] }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const invites = useQuery({ queryKey: ['invitations'], queryFn: () => api.get<Invitation[]>('/invitations') });
  const [revoking, setRevoking] = useState<Invitation | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const fmt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });

  const resend = useMutation({
    mutationFn: (id: string) => api.post<{ inviteUrl: string; emailSent: boolean }>(`/invitations/${id}/resend`),
    onSuccess: (r, id) => {
      const email = invites.data?.find((i) => i.id === id)?.email ?? '';
      if (r.emailSent) toast(t('team.inviteSent', { email })); else toast(t('team.inviteNotSent'), 'error');
      setLink(r.inviteUrl);
      void qc.invalidateQueries({ queryKey: ['invitations'] });
    },
    onError: (e) => toast(errorMessage(t, e), 'error'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/invitations/${id}`),
    onSuccess: () => { setRevoking(null); void qc.invalidateQueries({ queryKey: ['invitations'] }); },
  });

  return (
    <Card className="mt-6">
      <h2 className="border-b border-slate-100 px-4 py-3 font-semibold text-slate-900">{t('team.invitations')}</h2>
      {invites.isPending ? <Spinner /> : !invites.data?.length ? <EmptyState>{t('team.noInvitations')}</EmptyState> : (
        <ul className="divide-y divide-slate-100">
          {invites.data.map((i) => {
            const expired = new Date(i.expiresAt) <= new Date();
            return (
              <li key={i.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-slate-900">{i.email}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {i.roleIds.map((id) => { const r = roles.find((x) => x.id === id); return r ? <Badge key={id}>{roleName(t, r)}</Badge> : null; })}
                  </div>
                </div>
                <div className="text-sm text-slate-500">
                  {expired ? <Badge tone="amber">{t('team.expired')}</Badge> : `${t('team.expires')}: ${fmt.format(new Date(i.expiresAt))}`}
                </div>
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" loading={resend.isPending && resend.variables === i.id} onClick={() => resend.mutate(i.id)}><RotateCw className="h-4 w-4" />{t('team.resend')}</Button>
                  <Button variant="danger-ghost" size="sm" onClick={() => setRevoking(i)}><X className="h-4 w-4" />{t('team.revoke')}</Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {link && <div className="border-t border-slate-100 p-4"><CopyField label={t('team.inviteLink')} value={link} /></div>}
      <ConfirmDialog open={!!revoking} onOpenChange={(o) => !o && setRevoking(null)} title={t('team.revokeConfirm', { email: revoking?.email })}
        confirmLabel={t('team.revoke')} loading={revoke.isPending} error={revoke.error ? errorMessage(t, revoke.error) : undefined}
        onConfirm={() => revoking && revoke.mutate(revoking.id)} />
    </Card>
  );
}

function EditMemberDialog({ member, roles, branches, departments, onClose }: { member: Member; roles: Role[]; branches?: Branch[]; departments?: Department[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const { me } = useSession();
  const self = member.id === me?.current?.memberId;
  const locked = member.isOwner || self;
  const [v, setV] = useState({ position: member.position ?? '', roleIds: member.roles.map((r) => r.id), branchId: member.branchId ?? '', departmentId: member.departmentId ?? '' });
  const showPlacement = !!branches && !!departments;
  const form = useForm(null, async (patch: Record<string, unknown>) => {
    await api.patch(`/members/${member.id}`, patch);
    await qc.invalidateQueries({ queryKey: ['members'] });
    toast(t('common.saved'));
    onClose();
  });
  const save = () => void form.handle({
    position: v.position.trim() || null, ...(!locked && { roleIds: v.roleIds }),
    ...(showPlacement && { branchId: v.branchId || null, departmentId: v.departmentId || null }),
  });
  const toggleStatus = () => void form.handle({ status: member.status === 'active' ? 'disabled' : 'active' });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('team.editMember')} description={`${member.fullName} · ${member.email}`}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button loading={form.pending} onClick={save}>{t('common.save')}</Button>
      </>}>
      <div className="space-y-4">
        {form.error && <Alert tone="error">{form.error}</Alert>}
        <Field label={t('team.position')} optional={t('common.optional')}>
          {(p) => <Input {...p} value={v.position} onChange={(e) => setV({ ...v, position: e.target.value })} />}
        </Field>
        {showPlacement && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('team.branch')}>{(p) => <Select {...p} value={v.branchId} onChange={(e) => setV({ ...v, branchId: e.target.value })}>
              <option value="">{t('structure.none')}</option>{branches!.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
            <Field label={t('team.department')}>{(p) => <Select {...p} value={v.departmentId} onChange={(e) => {
              const dep = departments!.find((d) => d.id === e.target.value);
              setV({ ...v, departmentId: e.target.value, branchId: dep?.branchId ?? v.branchId });
            }}>
              <option value="">{t('structure.none')}</option>
              {departmentTree(departments!).filter(({ dep }) => !v.branchId || !dep.branchId || dep.branchId === v.branchId)
                .map(({ dep, depth }) => <option key={dep.id} value={dep.id}>{'— '.repeat(depth)}{dep.name}</option>)}
            </Select>}</Field>
          </div>
        )}
        {!locked && <RolePicker roles={roles} value={v.roleIds} onChange={(roleIds) => setV({ ...v, roleIds })} />}
        {!locked && (
          <div className="rounded-lg border border-slate-200 p-4">
            <p className="mb-3 text-sm text-slate-600">{t('team.disableHint')}</p>
            <Button variant={member.status === 'active' ? 'danger' : 'secondary'} size="sm" loading={form.pending} onClick={toggleStatus}>
              {member.status === 'active' ? t('team.disable') : t('team.enable')}
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
