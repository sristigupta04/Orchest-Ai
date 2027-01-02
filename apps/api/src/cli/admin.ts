/**
 * Account help for the person who runs the server, because OrchestAI sends no email.
 *
 *   npm run admin -- reset-password ana@example.com
 *   npm run admin -- make-admin ana@example.com
 */
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { loadRootEnv } from '@orchestai/shared/env-file';
import { hashPassword } from '../auth/password.js';

loadRootEnv();
const [command, address] = process.argv.slice(2);
const prisma = new PrismaClient();
try {
  const user = address ? await prisma.user.findUnique({ where: { email: address.trim().toLowerCase() } }) : null;
  if (address && !user) throw new Error(`No account uses ${address}.`);
  if (command === 'reset-password' && user) {
    const password = randomBytes(12).toString('base64url');
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password), sessionVersion: { increment: 1 } } });
    console.log(`New password for ${user.email}: ${password}\nAll sessions of this account were ended. Ask the person to change the password in Settings.`);
  } else if (command === 'make-admin' && user) {
    await prisma.user.update({ where: { id: user.id }, data: { role: 'admin' } });
    console.log(`${user.email} is now a platform admin.`);
  } else {
    throw new Error('Use: reset-password <email> or make-admin <email>');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
