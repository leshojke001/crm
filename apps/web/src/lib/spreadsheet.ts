import Papa from 'papaparse';
import { CUSTOM_FIELD_PREFIX, IMPORT_FIELDS, IMPORT_HEADER_HINTS, type ImportEntity } from '@crm/shared';

export interface Table { headers: string[]; rows: string[][] }
export const MAX_IMPORT_ROWS = 50_000;

/** Text of a CSV file: UTF-8, or Windows-1251 as saved by older Excel versions in Ukraine. */
export function decodeText(buf: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1251').decode(buf);
  }
}

/** A spreadsheet cell as text; dates become YYYY-MM-DD. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${v.getUTCFullYear()}-${p(v.getUTCMonth() + 1)}-${p(v.getUTCDate())}`;
  }
  if (typeof v === 'boolean') return v ? '1' : '0';
  return String(v).trim();
}

/** First non-empty row is the header; empty rows are dropped. */
export function toTable(data: unknown[][], unnamed: (i: number) => string): Table {
  const rows = data.map((r) => r.map(cellText)).filter((r) => r.some((c) => c !== ''));
  const head = rows.shift() ?? [];
  const width = Math.max(head.length, ...rows.slice(0, 1000).map((r) => r.length));
  const headers = Array.from({ length: width }, (_, i) => head[i] || unnamed(i + 1));
  return { headers, rows: rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')) };
}

export function parseCsv(text: string): unknown[][] {
  return Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' }).data;
}

export async function readTable(file: File, unnamed: (i: number) => string): Promise<Table> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.xlsx')) {
    const { readSheet } = await import('read-excel-file/browser');
    return toTable(await readSheet(file), unnamed);
  }
  if (name.endsWith('.csv') || name.endsWith('.txt')) return toTable(parseCsv(decodeText(await file.arrayBuffer())), unnamed);
  throw new Error('unsupported_file');
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_.\-–—/\\()"«»:*№#]+/g, '').replace(/['’`]/g, 'ʼ');

/** Suggests a field for each column from its header; each field is used once. */
export function guessMapping(entity: ImportEntity, headers: string[], custom: { key: string; label: string }[]): string[] {
  const used = new Set<string>();
  const candidates: [string, string[]][] = [
    ...IMPORT_FIELDS[entity].map((f) => [f, IMPORT_HEADER_HINTS[f].map(norm)] as [string, string[]]),
    ...custom.map((c) => [`${CUSTOM_FIELD_PREFIX}${c.key}`, [norm(c.label), norm(c.key)]] as [string, string[]]),
  ];
  return headers.map((h) => {
    const n = norm(h);
    const hit = candidates.find(([f, hints]) => !used.has(f) && hints.includes(n))
      ?? candidates.find(([f, hints]) => !used.has(f) && n.length >= 3 && hints.some((x) => x.length >= 4 && n.includes(x)));
    if (!hit) return '';
    used.add(hit[0]);
    return hit[0];
  });
}

/** CSV text (with BOM so that Excel opens UTF-8 correctly). */
export function toCsv(rows: string[][]): string {
  return `﻿${Papa.unparse(rows)}`;
}

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
