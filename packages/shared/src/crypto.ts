import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** AES-256-GCM helpers for encrypting provider API keys and GitHub tokens at rest. */

const VERSION = 'v1';
const AAD = Buffer.from('orchestai:secret:v1');

export function parseEncryptionKey(raw: string | undefined): Buffer {
  if (!raw || raw.trim() === '') {
    throw new Error('CONNECTION_ENCRYPTION_KEY is not set');
  }
  const key = Buffer.from(raw.trim(), 'base64');
  if (key.length !== 32) {
    throw new Error('CONNECTION_ENCRYPTION_KEY must be 32 random bytes encoded as base64');
  }
  return key;
}

export function encryptSecret(plaintext: string, key: Buffer): string {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Cannot encrypt an empty secret');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptSecret(payload: string, key: Buffer): string {
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('Unsupported encrypted secret format');
  }
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ciphertext = Buffer.from(parts[3], 'base64url');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Corrupt encrypted secret');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Last four characters of a secret, used only to help the user identify a key. */
export function secretLast4(secret: string): string {
  const trimmed = secret.trim();
  return trimmed.length <= 4 ? '****' : trimmed.slice(-4);
}
