import { describe, expect, it } from 'vitest';
import { createTokenService } from '../../src/auth/token.js';
import { hashPassword, verifyPassword } from '../../src/auth/password.js';
import { parseInput } from '../../src/lib/parse.js';
import { AppError } from '../../src/errors.js';
import { loginSchema } from '@orchestai/shared';

const SECRET = 'unit-test-secret-0123456789abcdef0123456789abcdef';
const OTHER_SECRET = 'other-secret-0123456789abcdef0123456789abcdef';

describe('token service', () => {
  it('signs and verifies a session token', async () => {
    const tokens = createTokenService(SECRET, 3600);
    const token = await tokens.sign({ id: 'user-1', email: 'a@example.com', name: 'Ada', role: 'admin', sessionVersion: 3 });
    const user = await tokens.verify(token);
    expect(user).toEqual({ id: 'user-1', email: 'a@example.com', name: 'Ada', role: 'admin', sessionVersion: 3 });
  });

  it('rejects tokens signed with another secret and malformed tokens', async () => {
    const signer = createTokenService(OTHER_SECRET, 3600);
    const verifier = createTokenService(SECRET, 3600);
    const foreign = await signer.sign({ id: 'user-1', email: 'a@example.com', name: 'Ada', role: 'admin', sessionVersion: 3 });
    await expect(verifier.verify(foreign)).rejects.toMatchObject({ statusCode: 401, code: 'UNAUTHORIZED' });
    await expect(verifier.verify('not-a-jwt')).rejects.toMatchObject({ statusCode: 401 });
  });

  it('rejects expired tokens', async () => {
    const tokens = createTokenService(SECRET, -10);
    const token = await tokens.sign({ id: 'user-1', email: 'a@example.com', name: 'Ada', role: 'admin', sessionVersion: 3 });
    await expect(tokens.verify(token)).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe('password hashing', () => {
  it('hashes passwords with a salt and verifies them', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).not.toContain('correct horse battery staple');
    expect(hash.startsWith('$2')).toBe(true);
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
    expect(await verifyPassword('wrong password', hash)).toBe(false);
  });

  it('produces different hashes for the same password', async () => {
    const first = await hashPassword('same-password');
    const second = await hashPassword('same-password');
    expect(first).not.toBe(second);
  });
});

describe('input parsing', () => {
  it('throws a 400 validation error with issue details', () => {
    let caught: unknown;
    try {
      parseInput(loginSchema, { email: 'not-an-email', password: '' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect(caught).toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
  });
});
