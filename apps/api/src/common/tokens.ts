import { createHash, randomBytes } from 'node:crypto';

/** Random opaque token for links and refresh sessions (256 bits, URL-safe). */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only hashes are stored; a database leak does not reveal usable tokens. */
export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}
