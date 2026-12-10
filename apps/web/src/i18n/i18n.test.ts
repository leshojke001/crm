import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PERMISSION_CODES } from '@crm/shared';
import { en } from './en';
import { uk } from './uk';

function keys(o: object, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
}
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('translations', () => {
  it('Ukrainian and English have exactly the same keys', () => {
    expect(keys(uk).sort()).toEqual(keys(en).sort());
  });
  it('every permission has a label', () => {
    for (const code of PERMISSION_CODES) expect(en.permissions).toHaveProperty([code]);
  });
  it('every error code the API can return has a message', () => {
    const src = files(join(__dirname, '../../../api/src')).map((f) => readFileSync(f, 'utf8')).join('\n');
    const codes = new Set([...src.matchAll(/Errors\.\w+\('([a-z_]+)'/g)].map((m) => m[1]!));
    expect(codes.size).toBeGreaterThan(10);
    const missing = [...codes].filter((c) => !(c in en.errors) && !['token_missing', 'token_invalid', 'session_missing', 'session_invalid', 'session_reused', 'session_revoked', 'session_expired', 'origin_not_allowed', 'user_not_found', 'invalid_cursor', 'member_not_found', 'invitation_not_found', 'empty_update'].includes(c));
    expect(missing).toEqual([]);
  });
});
