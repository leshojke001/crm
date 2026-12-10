import { safeRedirect } from '@/pages/auth/LoginPage';
import { ApiError } from './api';
import { errorMessage } from './errors';
import { initials } from './utils';

describe('safeRedirect', () => {
  it('allows only same-site paths and never loops back to auth pages', () => {
    expect(safeRedirect('/team?invite=true')).toBe('/team?invite=true');
    expect(safeRedirect('https://evil.example')).toBe('/');
    expect(safeRedirect('//evil.example')).toBe('/');
    expect(safeRedirect('/\\evil.example')).toBe('/');
    expect(safeRedirect('/login?redirect=/x')).toBe('/');
    expect(safeRedirect(undefined)).toBe('/');
  });
});

describe('errorMessage', () => {
  const t = ((k: string) => (k === 'errors.invalid_credentials' ? 'Wrong' : k === 'errors.generic' ? 'Generic' : k)) as never;
  it('maps known codes and falls back for unknown ones', () => {
    expect(errorMessage(t, new ApiError(401, 'invalid_credentials'))).toBe('Wrong');
    expect(errorMessage(t, new ApiError(500, 'something_new'))).toBe('Generic');
  });
});

describe('initials', () => {
  it('takes up to two letters', () => {
    expect(initials('Олексій Петренко Іванович')).toBe('ОП');
    expect(initials('anna')).toBe('A');
  });
});
