import { SignJWT, jwtVerify } from 'jose';
import { unauthorized } from '../errors.js';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

/** The version lets a person end all sessions that are open. */
export type Session = SessionUser & { sessionVersion: number };

export interface TokenService {
  sign(user: Session): Promise<string>;
  verify(token: string): Promise<Session>;
}

export function createTokenService(secret: string, ttlSeconds: number): TokenService {
  const key = new TextEncoder().encode(secret);
  return {
    async sign(user) {
      return new SignJWT({ email: user.email, name: user.name, role: user.role, version: user.sessionVersion })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(user.id)
        .setIssuedAt()
        .setExpirationTime(`${ttlSeconds}s`)
        .sign(key);
    },
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
        if (!payload.sub) throw new Error('Token has no subject');
        return {
          id: payload.sub,
          email: typeof payload.email === 'string' ? payload.email : '',
          name: typeof payload.name === 'string' ? payload.name : '',
          role: typeof payload.role === 'string' ? payload.role : 'member',
          // Sessions from before this claim existed are version 1, like every account at that time.
          sessionVersion: typeof payload.version === 'number' ? payload.version : 1,
        };
      } catch {
        throw unauthorized('Invalid or expired session token');
      }
    },
  };
}
