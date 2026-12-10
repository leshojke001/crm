import { useTranslation } from 'react-i18next';
import { SUPPORTED_CURRENCIES, SUPPORTED_LOCALES } from '@crm/shared';
import { Field, Input, Select } from '@/components/ui/form';
import { LOCALE_NAMES } from '@/i18n';

export interface OrgValues { name: string; baseCurrency: string; defaultLocale: string; timezone: string }

const TIMEZONES = ['Europe/Kyiv', 'Europe/Warsaw', 'Europe/Berlin', 'Europe/London', 'Europe/Vilnius', 'Europe/Chisinau', 'UTC', 'America/New_York'];

/** Shared fields of "create organization" and "organization settings". */
export function OrgFields({ v, set, errors, disabled }: {
  v: OrgValues; set: (k: keyof OrgValues, value: string) => void; errors: Record<string, string>; disabled?: boolean;
}) {
  const { t } = useTranslation();
  const zones = TIMEZONES.includes(v.timezone) ? TIMEZONES : [v.timezone, ...TIMEZONES];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field label={t('org.name')} error={errors.name}>
          {(p) => <Input {...p} value={v.name} onChange={(e) => set('name', e.target.value)} disabled={disabled} />}
        </Field>
      </div>
      <Field label={t('org.baseCurrency')} error={errors.baseCurrency}>
        {(p) => <Select {...p} value={v.baseCurrency} onChange={(e) => set('baseCurrency', e.target.value)} disabled={disabled}>
          {SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>}
      </Field>
      <Field label={t('org.defaultLocale')} error={errors.defaultLocale}>
        {(p) => <Select {...p} value={v.defaultLocale} onChange={(e) => set('defaultLocale', e.target.value)} disabled={disabled}>
          {SUPPORTED_LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
        </Select>}
      </Field>
      <div className="sm:col-span-2">
        <Field label={t('org.timezone')} error={errors.timezone}>
          {(p) => <Select {...p} value={v.timezone} onChange={(e) => set('timezone', e.target.value)} disabled={disabled}>
            {zones.map((z) => <option key={z} value={z}>{z}</option>)}
          </Select>}
        </Field>
      </div>
    </div>
  );
}
