import { slugify } from './slug';

describe('slugify', () => {
  it('transliterates Ukrainian names', () => {
    expect(slugify('Моя Компанія')).toBe('moia-kompaniia');
    expect(slugify('Щастя і Ґанок')).toBe('shchastia-i-ganok');
  });
  it('keeps latin, strips symbols and diacritics', () => {
    expect(slugify('  Acme, Inc. — Kraków  ')).toBe('acme-inc-krakow');
  });
  it('always returns a valid slug', () => {
    expect(slugify('!!')).toBe('org-new');
    expect(slugify('ab')).toBe('org-ab');
    expect(slugify('a'.repeat(100))).toHaveLength(32);
  });
});
