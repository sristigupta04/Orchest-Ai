import { SignJWT, jwtVerify } from 'jose';
import { unauthorized } from '../errors.js';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

export interface TokenService {
  sign(user: SessionUser): Promise<string>;
  verify(token: string): Promise<SessionUser>;
}

export function createTokenService(secret: string, ttlSeconds: number): TokenService {
  const key = new TextEncoder().encode(secret);
  return {
    async sign(user: SessionUser): Promise<string> {
      return new SignJWT({ email: user.email, name: user.name, role: user.role })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(user.id)
        .setIssuedAt()
        .setExpirationTime(`${ttlSeconds}s`)
        .sign(key);
    },
    async verify(token: string): Promise<SessionUser> {
      try {
        const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
        if (!payload.sub) throw new Error('Token has no subject');
        return {
          id: payload.sub,
          email: typeof payload.email === 'string' ? payload.email : '',
          name: typeof payload.name === 'string' ? payload.name : '',
          role: typeof payload.role === 'string' ? payload.role : 'member',
        };
      } catch {
        throw unauthorized('Invalid or expired session token');
      }
    },
  };
}
