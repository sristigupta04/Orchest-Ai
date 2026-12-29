import type { FastifyInstance } from 'fastify';
import { loginSchema, registerSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { conflict, unauthorized } from '../errors.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { shapeUser } from '../serializers.js';

const AUTH_RATE_LIMIT = { rateLimit: { max: 20, timeWindow: '1 minute' } };

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post('/auth/register', { config: AUTH_RATE_LIMIT }, async (request, reply) => {
    const body = parseInput(registerSchema, request.body);
    const existing = await app.prisma.user.findUnique({ where: { email: body.email } });
    if (existing) throw conflict('EMAIL_IN_USE', 'An account with this email already exists');
    const userCount = await app.prisma.user.count();
    const user = await app.prisma.user.create({
      data: {
        email: body.email,
        name: body.name,
        passwordHash: await hashPassword(body.password),
        role: userCount === 0 ? 'admin' : 'member',
      },
    });
    const token = await app.tokens.sign({ id: user.id, email: user.email, name: user.name, role: user.role });
    app.appLog.info('User registered', { userId: user.id });
    return reply.code(201).send({ token, user: shapeUser(user) });
  });

  app.post('/auth/login', { config: AUTH_RATE_LIMIT }, async (request) => {
    const body = parseInput(loginSchema, request.body);
    const user = await app.prisma.user.findUnique({ where: { email: body.email } });
    const valid = user ? await verifyPassword(body.password, user.passwordHash) : false;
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
