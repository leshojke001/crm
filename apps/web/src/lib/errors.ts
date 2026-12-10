import type { TFunction } from 'i18next';
import { ApiError } from './api';

/** Human message for an API error code. */
export function errorMessage(t: TFunction, err: unknown): string {
  if (err instanceof ApiError) {
    const key = `errors.${err.code}`;
    const msg = t(key);
    return msg === key ? t('errors.generic') : msg;
  }
  if (err instanceof TypeError) return t('errors.network_error');
  return t('errors.generic');
}

/** Field errors from a validation_failed response: { "email": "…", "organization.name": "…" }. */
export function fieldErrors(t: TFunction, err: unknown): Record<string, string> {
  if (!(err instanceof ApiError) || err.code !== 'validation_failed' || !Array.isArray(err.details)) return {};
  const out: Record<string, string> = {};
  for (const d of err.details as { path: string; message: string; code: string }[]) {
    const key = `errors.${d.message}`;
    const msg = t(key);
    out[d.path] ??= msg === key ? t('errors.validation_failed') : msg;
  }
  return out;
}
