import type { FastifyInstance } from 'fastify';
import { loginSchema, registerSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { conflict, unauthorized } from '../errors.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { createPersonalWorkspace } from '../services/access.js';
import { shapeUser } from '../serializers.js';

const AUTH_RATE_LIMIT = { rateLimit: { max: 20, timeWindow: '1 minute' } };

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const unknownUserHash = hashPassword('no account uses this value');

  app.post('/auth/register', { config: AUTH_RATE_LIMIT }, async (request, reply) => {
    const body = parseInput(registerSchema, request.body);
    const existing = await app.prisma.user.findUnique({ where: { email: body.email } });
    if (existing) throw conflict('EMAIL_IN_USE', 'An account with this email already exists');
    const userCount = await app.prisma.user.count();
    const passwordHash = await hashPassword(body.password);
    const user = await app.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: { email: body.email, name: body.name, passwordHash, role: userCount === 0 ? 'admin' : 'member' },
      });
      await createPersonalWorkspace(tx, created);
      return created;
    });
    const token = await app.tokens.sign({ id: user.id, email: user.email, name: user.name, role: user.role });
    app.appLog.info('User registered', { userId: user.id });
    return reply.code(201).send({ token, user: shapeUser(user) });
  });

  app.post('/auth/login', { config: AUTH_RATE_LIMIT }, async (request) => {
    const body = parseInput(loginSchema, request.body);
    const user = await app.prisma.user.findUnique({ where: { email: body.email } });
    // Always do the slow comparison so response time does not reveal which emails exist.
    const valid = await verifyPassword(body.password, user?.passwordHash ?? (await unknownUserHash));
    if (!user || !valid) throw unauthorized('Invalid email or password');
    const token = await app.tokens.sign({ id: user.id, email: user.email, name: user.name, role: user.role });
    return { token, user: shapeUser(user) };
  });

  app.get('/auth/me', { preHandler: app.authenticate }, async (request) => {
    const user = await app.prisma.user.findUnique({ where: { id: request.user!.id } });
    if (!user) throw unauthorized('Session user no longer exists');
    return { user: shapeUser(user) };
  });
}
