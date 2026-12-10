import { createOrganizationSchema, passwordSchema, registerSchema } from '@crm/shared';

describe('shared validation', () => {
  it('password policy', () => {
    expect(passwordSchema.safeParse('Short1').success).toBe(false);
    expect(passwordSchema.safeParse('onlyletterslong').success).toBe(false);
    expect(passwordSchema.safeParse('1234567890').success).toBe(false);
    expect(passwordSchema.safeParse('Пароль123456').success).toBe(true);
  });
  it('normalizes e-mail and applies Ukrainian defaults', () => {
    const r = registerSchema.parse({ email: '  Ann@Example.COM ', password: 'Passw0rd123', fullName: 'Ann', organization: { name: 'Acme' } });
    expect(r.email).toBe('ann@example.com');
    expect(r.locale).toBe('uk');
    expect(r.organization).toMatchObject({ baseCurrency: 'UAH', defaultLocale: 'uk', timezone: 'Europe/Kyiv' });
  });
  it('rejects unsupported currencies and invalid slugs', () => {
    expect(createOrganizationSchema.safeParse({ name: 'Acme', baseCurrency: 'RUB' }).success).toBe(false);
    expect(createOrganizationSchema.safeParse({ name: 'Acme', slug: '-bad-' }).success).toBe(false);
  });
});
