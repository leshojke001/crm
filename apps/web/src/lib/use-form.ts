import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ZodType } from 'zod';
import { errorMessage, fieldErrors } from './errors';

const ZOD_CODE_KEYS: Record<string, string> = { too_small: 'too_short', invalid_format: 'email_invalid' };

/**
 * Small form helper: validates with the same zod schema as the API, submits,
 * and maps both client and server validation errors to fields.
 */
export function useForm<T, R = void>(schema: ZodType<T> | null, submit: (data: T) => Promise<R>) {
  const { t } = useTranslation();
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  async function handle(raw: unknown, e?: FormEvent): Promise<R | undefined> {
    e?.preventDefault();
    setError(undefined);
    setFields({});
    let data = raw as T;
    if (schema) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        const f: Record<string, string> = {};
        for (const i of parsed.error.issues) {
          const key = i.message && t(`errors.${i.message}`) !== `errors.${i.message}` ? i.message : (ZOD_CODE_KEYS[i.code] ?? 'required');
          f[i.path.join('.')] ??= t(`errors.${key}`);
        }
        setFields(f);
        return undefined;
      }
      data = parsed.data;
    }
    setPending(true);
    try {
      return await submit(data);
    } catch (err) {
      const fe = fieldErrors(t, err);
      setFields(fe);
      setError(errorMessage(t, err));
      return undefined;
    } finally {
      setPending(false);
    }
  }

  return { handle, error, fields, pending, setError };
}
