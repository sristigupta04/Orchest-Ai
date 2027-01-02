import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { User } from '@prisma/client';
import { changePasswordSchema, loginSchema, registerSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { badRequest, conflict, forbidden, unauthorized } from '../errors.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { createPersonalWorkspace } from '../services/access.js';
import { shapeUser } from '../serializers.js';

const AUTH_RATE_LIMIT = { rateLimit: { max: 20, timeWindow: '1 minute' } };
const DEMO_EMAIL = 'demo@orchestai.local';
/** Any fixed number. It makes two first sign-ups at the same moment wait for each other. */
const FIRST_ACCOUNT_LOCK = 481_516;

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const { config, prisma } = app;
  const auth = { preHandler: app.authenticate };
  const unknownUserHash = hashPassword('no account uses this value');
  const session = async (user: User) => ({ token: await app.tokens.sign(user), user: shapeUser(user) });

  /** What the sign-in page needs to know before anyone is signed in. */
  app.get('/auth/options', async () => {
    const [users, demo] = await Promise.all([
      prisma.user.count({ take: 1 }),
      config.nodeEnv === 'production' ? null : prisma.user.findUnique({ where: { email: DEMO_EMAIL }, select: { id: true } }),
    ]);
    return { firstAccount: users === 0, openSignUp: config.openSignUp || users === 0, demoAccount: demo !== null };
  });

  app.post('/auth/register', { config: AUTH_RATE_LIMIT }, async (request, reply) => {
    const body = parseInput(registerSchema, request.body);
    const passwordHash = await hashPassword(body.password);
    const user = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${FIRST_ACCOUNT_LOCK})`;
      const first = (await tx.user.count({ take: 1 })) === 0;
      if (!first && !config.openSignUp) {
        const invitation = body.inviteToken
          ? await tx.workspaceInvitation.findUnique({ where: { tokenHash: createHash('sha256').update(body.inviteToken).digest('hex') } })
          : null;
        const valid = invitation && invitation.email === body.email && !invitation.revokedAt && !invitation.acceptedAt && invitation.expiresAt > new Date();
        if (!valid) throw forbidden('You need an invitation to create an account here. Open the invitation link and use the email address that was invited.');
      }
      if (await tx.user.findUnique({ where: { email: body.email } })) throw conflict('EMAIL_IN_USE', 'An account with this email already exists');
      const created = await tx.user.create({ data: { email: body.email, name: body.name, passwordHash, role: first ? 'admin' : 'member' } });
      await createPersonalWorkspace(tx, created);
      return created;
    });
    app.appLog.info('User registered', { userId: user.id });
    return reply.code(201).send(await session(user));
  });

  app.post('/auth/login', { config: AUTH_RATE_LIMIT }, async (request) => {
    const body = parseInput(loginSchema, request.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    // Always do the slow comparison so response time does not reveal which emails exist.
    const valid = await verifyPassword(body.password, user?.passwordHash ?? (await unknownUserHash));
    if (!user || !valid) throw unauthorized('Invalid email or password');
    return session(user);
  });

  app.get('/auth/me', auth, async (request) => {
    const user = await prisma.user.findUnique({ where: { id: request.user!.id } });
    if (!user) throw unauthorized('Session user no longer exists');
    return { user: shapeUser(user) };
  });

  /** Ends every other session and returns a new one for this browser. */
  app.post('/auth/password', { ...auth, config: AUTH_RATE_LIMIT }, async (request) => {
    const body = parseInput(changePasswordSchema, request.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: request.user!.id } });
    if (!(await verifyPassword(body.currentPassword, user.passwordHash))) throw badRequest('WRONG_PASSWORD', 'The current password is not correct');
    const passwordHash = await hashPassword(body.newPassword);
    const updated = await prisma.user.update({ where: { id: user.id }, data: { passwordHash, sessionVersion: { increment: 1 } } });
    app.appLog.info('Password changed', { userId: user.id });
    return session(updated);
  });

  app.post('/auth/end-other-sessions', auth, async (request) =>
    session(await prisma.user.update({ where: { id: request.user!.id }, data: { sessionVersion: { increment: 1 } } })),
  );
}
