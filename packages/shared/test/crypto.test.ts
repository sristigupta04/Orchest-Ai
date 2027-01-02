import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, parseEncryptionKey, secretLast4 } from '../src/node.js';

describe('secret encryption (AES-256-GCM)', () => {
  const key = randomBytes(32);
  const otherKey = randomBytes(32);

  it('round-trips a secret and does not store the plaintext', () => {
    const plaintext = 'sk-ant-api03-super-secret-value';
    const sealed = encryptSecret(plaintext, key);
    expect(sealed).not.toContain(plaintext);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(decryptSecret(sealed, key)).toBe(plaintext);
    // Random IV: the same plaintext encrypts differently every time.
    expect(encryptSecret(plaintext, key)).not.toBe(sealed);
  });

  it('rejects tampered ciphertext and the wrong key', () => {
    const sealed = encryptSecret('secret-value-123', key);
    const parts = sealed.split('.');
    const tampered = [parts[0], parts[1], parts[2], `${parts[3][0] === 'A' ? 'B' : 'A'}${parts[3].slice(1)}`].join('.');
    expect(() => decryptSecret(tampered, key)).toThrow();
    expect(() => decryptSecret(sealed, otherKey)).toThrow();
  });

  it('validates the key format and handles empty secrets', () => {
    expect(() => parseEncryptionKey('')).toThrow(/not set/);
    expect(() => parseEncryptionKey(Buffer.from('short').toString('base64'))).toThrow(/32 random bytes/);
    expect(parseEncryptionKey(key.toString('base64')).length).toBe(32);
    expect(() => encryptSecret('', key)).toThrow();
  });

  it('returns a masked last-4 hint only', () => {
    expect(secretLast4('sk-ant-api03-abcd')).toBe('abcd');
    expect(secretLast4('abc')).toBe('****');
  });
});
