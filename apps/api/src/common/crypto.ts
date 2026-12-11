import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import type { Env } from '../config/env';

/**
 * Encryption of secrets that must be readable again (webhook signing secrets): AES-256-GCM.
 * Stored as iv (12 bytes) + auth tag (16 bytes) + ciphertext. The key is DATA_ENCRYPTION_KEY, or derived from
 * JWT_SECRET when it is not set (changing that secret then makes stored secrets unreadable — rotate them after).
 */
export class SecretBox {
  private readonly key: Buffer;

  constructor(env: Pick<Env, 'DATA_ENCRYPTION_KEY' | 'JWT_SECRET'>) {
    this.key = env.DATA_ENCRYPTION_KEY
      ? createHash('sha256').update(env.DATA_ENCRYPTION_KEY, 'utf8').digest()
      : Buffer.from(hkdfSync('sha256', env.JWT_SECRET, 'andq', 'data-encryption', 32));
  }

  seal(plain: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  open(sealed: Buffer): string {
    const decipher = createDecipheriv('aes-256-gcm', this.key, sealed.subarray(0, 12));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8');
  }
}
