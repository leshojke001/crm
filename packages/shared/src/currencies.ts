/** Currencies available as an organization's base currency (ISO 4217). Seeded in platform.currencies. */
export const SUPPORTED_CURRENCIES = ['UAH', 'USD', 'EUR'] as const;
export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];
export const DEFAULT_CURRENCY: CurrencyCode = 'UAH';
