import { SecretBox } from './crypto';

describe('SecretBox', () => {
  const env = { JWT_SECRET: 'x'.repeat(40), DATA_ENCRYPTION_KEY: undefined };
  it('round-trips and never stores the plain text', () => {
    const box = new SecretBox(env);
    const sealed = box.seal('whsec_secret');
    expect(sealed.toString('utf8')).not.toContain('whsec_secret');
    expect(box.open(sealed)).toBe('whsec_secret');
    expect(box.seal('a').equals(box.seal('a'))).toBe(false);
  });
  it('refuses tampered data and a different key', () => {
    const sealed = new SecretBox(env).seal('secret');
    const bad = Buffer.from(sealed); bad[bad.length - 1]! ^= 1;
    expect(() => new SecretBox(env).open(bad)).toThrow();
    expect(() => new SecretBox({ ...env, DATA_ENCRYPTION_KEY: 'y'.repeat(32) }).open(sealed)).toThrow();
  });
});
