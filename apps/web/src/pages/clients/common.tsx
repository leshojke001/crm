import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import type { TAG_COLORS } from '@crm/shared';
import { Checkbox, Field, Input, Select } from '@/components/ui/form';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { CustomField, Member, Tag, TagRef } from '@/lib/types';
import { cn } from '@/lib/utils';

type TagColor = (typeof TAG_COLORS)[number];
/** Static class names so that Tailwind keeps them in the build. */
export const TAG_CLASSES: Record<TagColor, string> = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-200', red: 'bg-red-50 text-red-700 ring-red-200',
  orange: 'bg-orange-50 text-orange-700 ring-orange-200', amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  green: 'bg-green-50 text-green-700 ring-green-200', teal: 'bg-teal-50 text-teal-700 ring-teal-200',
  blue: 'bg-blue-50 text-blue-700 ring-blue-200', indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  purple: 'bg-purple-50 text-purple-700 ring-purple-200', pink: 'bg-pink-50 text-pink-700 ring-pink-200',
};

export function TagBadge({ tag, className }: { tag: TagRef; className?: string }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', TAG_CLASSES[tag.color as TagColor] ?? TAG_CLASSES.slate, className)}>
      {tag.name}
    </span>
  );
}

export const useTags = () => useQuery({ queryKey: ['tags'], queryFn: () => api.get<Tag[]>('/tags') });
export const useFields = (entityType: 'company' | 'contact') =>
  useQuery({ queryKey: ['custom-fields', entityType], queryFn: () => api.get<CustomField[]>(`/custom-fields?entityType=${entityType}`) });

/** Active employees for "responsible" selects; empty when the member may not list employees. */
export function useActiveMembers() {
  const { can } = useSession();
  const q = useQuery({ queryKey: ['members', ''], queryFn: () => api.get<Member[]>('/members'), enabled: can('team.member.read') });
  return (q.data ?? []).filter((m) => m.status === 'active');
}

export function contactName(c: { firstName?: string | null; lastName?: string | null; middleName?: string | null; email?: string | null; phone?: string | null }, unnamed = '—') {
  return [c.lastName, c.firstName, c.middleName].filter(Boolean).join(' ') || c.email || c.phone || unnamed;
}

/** Toggle list of the organization's tags. */
export function TagPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const tags = useTags();
  if (!tags.data?.length) return <p className="text-sm text-slate-400">{t('clients.noTags')}</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {tags.data.map((tag) => {
        const on = value.includes(tag.id);
        return (
          <button key={tag.id} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== tag.id) : [...value, tag.id])}
            className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition',
              on ? TAG_CLASSES[tag.color as TagColor] : 'bg-white text-slate-500 ring-slate-200 hover:bg-slate-50')}>
            {on && <Check className="h-3 w-3" />}{tag.name}
          </button>
        );
      })}
    </div>
  );
}

/** Inputs for custom fields; values are kept as strings/booleans and converted by the API. */
export function CustomFieldInputs({ fields, values, onChange, errors }: {
  fields: CustomField[]; values: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; errors: Record<string, string>;
}) {
  const { t } = useTranslation();
  const set = (key: string, v: unknown) => onChange({ ...values, [key]: v });
  return (
    <>
      {fields.map((f) => {
        const v = values[f.key];
        const str = v === undefined || v === null ? '' : String(v);
        if (f.dataType === 'bool') return <Checkbox key={f.id} label={f.label} checked={v === true} onChange={(e) => set(f.key, e.target.checked)} className="self-end" />;
        return (
          <Field key={f.id} label={f.label} error={errors[`customFields.${f.key}`]} optional={f.isRequired ? undefined : t('common.optional')}>
            {(p) => f.dataType === 'select' ? (
              <Select {...p} value={str} onChange={(e) => set(f.key, e.target.value || null)}>
                <option value="">{t('common.none')}</option>
                {(f.options ?? []).map((o) => <option key={o}>{o}</option>)}
              </Select>
            ) : (
              <Input {...p} value={str} onChange={(e) => set(f.key, e.target.value)}
                type={f.dataType === 'date' ? 'date' : f.dataType === 'url' ? 'url' : 'text'} inputMode={f.dataType === 'number' ? 'decimal' : undefined} />
            )}
          </Field>
        );
      })}
    </>
  );
}

/** Custom field values for read-only display. */
export function CustomFieldList({ fields, values }: { fields: CustomField[]; values: Record<string, unknown> }) {
  const { t, i18n } = useTranslation();
  const shown = fields.filter((f) => values[f.key] !== undefined && values[f.key] !== null);
  if (!shown.length) return null;
  const fmt = (f: CustomField, v: unknown) => {
    if (f.dataType === 'bool') return v ? t('common.yes') : t('common.no');
    if (f.dataType === 'date' && typeof v === 'string') return new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(`${v}T00:00`));
    if (f.dataType === 'number' && typeof v === 'number') return new Intl.NumberFormat(i18n.language).format(v);
    if (f.dataType === 'url' && typeof v === 'string') return <a href={v} target="_blank" rel="noopener noreferrer" className="text-brand-600 hover:underline">{v}</a>;
    return String(v);
  };
  return (
    <>
      {shown.map((f) => <InfoRow key={f.id} label={f.label}>{fmt(f, values[f.key])}</InfoRow>)}
    </>
  );
}

export function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-3 gap-3 py-1.5 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="col-span-2 min-w-0 break-words text-slate-900">{children}</dd>
    </div>
  );
}

/** Values to send for custom fields: empty strings become null (the API removes them). */
export function cleanFields(v: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' && x.trim() === '' ? null : x]));
}
