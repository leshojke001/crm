import { useTranslation } from 'react-i18next';
import { Globe } from 'lucide-react';
import { SUPPORTED_LOCALES, type Locale } from '@crm/shared';
import { LOCALE_NAMES, setLocale } from '@/i18n';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

/** Changes the interface language; for a signed-in user it is also saved to the profile. */
export function LanguageSwitcher({ dark }: { dark?: boolean }) {
  const { t, i18n } = useTranslation();
  const { me, refreshMe } = useSession();
  const change = async (locale: Locale) => {
    await setLocale(locale);
    if (me && me.user.locale !== locale) {
      await api.patch('/me', { locale }).catch(() => undefined);
      void refreshMe();
    }
  };
  return (
    <label className={`flex items-center gap-1.5 text-sm ${dark ? 'text-slate-300' : 'text-slate-600'}`}>
      <Globe className="h-4 w-4" aria-hidden />
      <span className="sr-only">{t('nav.language')}</span>
      <select
        value={i18n.language}
        onChange={(e) => void change(e.target.value as Locale)}
        className={`cursor-pointer rounded-md border-0 bg-transparent py-1 pr-1 text-sm font-medium focus:ring-2 focus:ring-brand-500 ${dark ? 'text-slate-200 [&>option]:text-slate-900' : 'text-slate-700'}`}
      >
        {SUPPORTED_LOCALES.map((l) => <option key={l} value={l} title={LOCALE_NAMES[l]}>{l.toUpperCase()}</option>)}
      </select>
    </label>
  );
}
