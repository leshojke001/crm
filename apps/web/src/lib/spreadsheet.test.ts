import { cellText, decodeText, guessMapping, parseCsv, toTable } from './spreadsheet';

describe('spreadsheet import helpers', () => {
  it('decodes UTF-8 and falls back to Windows-1251', () => {
    expect(decodeText(new TextEncoder().encode('﻿Назва;Телефон').buffer as ArrayBuffer)).toBe('Назва;Телефон');
    const cp1251 = new Uint8Array([0xcd, 0xe0, 0xe7, 0xe2, 0xe0]); // "Назва"
    expect(decodeText(cp1251.buffer)).toBe('Назва');
  });

  it('parses CSV with ; or , and builds a table from the first non-empty row', () => {
    const t = toTable(parseCsv('\nНазва;Телефон;\nТОВ Альфа;"044 222, 33";x\n;;\n'), (i) => `Колонка ${i}`);
    expect(t.headers).toEqual(['Назва', 'Телефон', 'Колонка 3']);
    expect(t.rows).toEqual([['ТОВ Альфа', '044 222, 33', 'x']]);
    expect(parseCsv('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('turns cells into text, dates into ISO days', () => {
    expect(cellText(new Date(Date.UTC(1990, 2, 5)))).toBe('1990-03-05');
    expect(cellText(380671234567)).toBe('380671234567');
    expect(cellText(null)).toBe('');
  });

  it('suggests the mapping from headers in Ukrainian, Russian and English', () => {
    expect(guessMapping('company', ['Назва компанії', 'ЄДРПОУ', 'Телефон', 'E-mail', 'Сегмент', 'Щось'], [{ key: 'segment', label: 'Сегмент' }]))
      .toEqual(['name', 'taxId', 'phone', 'email', 'cf.segment', '']);
    expect(guessMapping('contact', ['ПІБ', 'Должность', 'Компания', 'Mobile phone', 'Email'], []))
      .toEqual(['fullName', 'position', 'company', 'phone', 'email']);
  });
});
