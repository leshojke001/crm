import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface PickerItem { id: string; label: string; hint?: string }

/**
 * Search-as-you-type picker for a related record (company, contact, deal).
 * `search` loads up to ~10 matches for the typed text; the chosen item is shown as a chip.
 */
export function RecordPicker({ value, onChange, search, queryKey, placeholder, id, disabled }: {
  value: PickerItem | null; onChange: (v: PickerItem | null) => void; search: (q: string) => Promise<PickerItem[]>;
  queryKey: string; placeholder?: string; id?: string; disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const h = setTimeout(() => setDebounced(q), 200); return () => clearTimeout(h); }, [q]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const found = useQuery({ queryKey: ['picker', queryKey, debounced], queryFn: () => search(debounced), enabled: open });
  const items = found.data ?? [];
  const pick = (it: PickerItem) => { onChange(it); setQ(''); setOpen(false); };

  if (value) {
    return (
      <div className="flex h-10 items-center justify-between gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm">
        <span className="truncate text-slate-900">{value.label}</span>
        {!disabled && <button type="button" onClick={() => onChange(null)} className="rounded p-0.5 text-slate-400 hover:text-slate-700" aria-label={t('common.clear')}><X className="h-4 w-4" /></button>}
      </div>
    );
  }
  return (
    <div className="relative" ref={box}>
      <input id={id} type="search" role="combobox" aria-expanded={open} aria-controls={listId} autoComplete="off" disabled={disabled}
        className="block h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm shadow-sm placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
        value={q} placeholder={placeholder ?? t('common.search')}
        onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter' && open && items[active]) { e.preventDefault(); pick(items[active]!); }
          if (e.key === 'Escape') setOpen(false);
        }} />
      {open && (
        <ul id={listId} role="listbox" className="absolute z-50 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          {items.map((it, i) => (
            <li key={it.id} role="option" aria-selected={i === active}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(it)}
                className={cn('w-full px-3 py-2 text-left text-sm hover:bg-slate-50', i === active && 'bg-slate-50')}>
                <div className="text-slate-900">{it.label}</div>{it.hint && <div className="text-xs text-slate-500">{it.hint}</div>}
              </button>
            </li>
          ))}
          {found.data && !items.length && <li className="px-3 py-2 text-sm text-slate-400">{t('clients.nothingFound')}</li>}
        </ul>
      )}
    </div>
  );
}
