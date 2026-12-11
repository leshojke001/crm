import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input, Select } from '@/components/ui/form';

export const kyivToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
const shift = (d: string, days: number) => new Date(Date.parse(`${d}T12:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

export const PRESETS = ['month', 'prevMonth', '30d', 'quarter', 'year', 'custom'] as const;
export type Preset = (typeof PRESETS)[number];

/** [from, to] of a preset in Kyiv time. */
export function presetRange(p: Exclude<Preset, 'custom'>): { from: string; to: string } {
  const t = kyivToday();
  const [y, m] = t.split('-').map(Number) as [number, number];
  const pad = (n: number) => String(n).padStart(2, '0');
  switch (p) {
    case 'month': return { from: `${y}-${pad(m)}-01`, to: t };
    case 'prevMonth': {
      const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
      return { from: `${py}-${pad(pm)}-01`, to: new Date(Date.UTC(py, pm, 0)).toISOString().slice(0, 10) };
    }
    case '30d': return { from: shift(t, -29), to: t };
    case 'quarter': return { from: `${y}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}-01`, to: t };
    case 'year': return { from: `${y}-01-01`, to: t };
  }
}

export function useRange(initial: Exclude<Preset, 'custom'> = 'month') {
  const [preset, setPreset] = useState<Preset>(initial);
  const [custom, setCustom] = useState(presetRange(initial));
  const range = preset === 'custom' ? custom : presetRange(preset);
  return { preset, setPreset: (p: Preset) => { if (p === 'custom') setCustom(range); setPreset(p); }, range, setCustom };
}

export function RangePicker({ r }: { r: ReturnType<typeof useRange> }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Select className="w-auto" aria-label={t('analytics.period')} value={r.preset} onChange={(e) => r.setPreset(e.target.value as Preset)}>
        {PRESETS.map((p) => <option key={p} value={p}>{t(`analytics.preset_${p}`)}</option>)}
      </Select>
      {r.preset === 'custom' && <>
        <Input type="date" className="w-auto" aria-label={t('accounting.from')} value={r.range.from} onChange={(e) => e.target.value && r.setCustom({ ...r.range, from: e.target.value })} />
        <Input type="date" className="w-auto" aria-label={t('accounting.to')} value={r.range.to} onChange={(e) => e.target.value && r.setCustom({ ...r.range, to: e.target.value })} />
      </>}
    </div>
  );
}

/** Saves rows as a CSV file (UTF-8 with BOM so Excel opens Cyrillic correctly; «;» separator for Ukrainian Excel). */
export function downloadCsv(name: string, header: string[], rows: (string | number | null)[][]) {
  const cell = (v: string | number | null) => {
    const s = v === null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : v;
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = '﻿' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
