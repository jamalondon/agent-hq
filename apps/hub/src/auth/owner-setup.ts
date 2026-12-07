import * as argon2 from 'argon2';
import type { PrismaClient } from '../generated/prisma/client.js';

/**
 * Owner bootstrap, used by `npm run owner:setup` (src/cli/owner-setup.ts) and the e2e tests.
 * The password never travels through env, chat or logs: Jamal types it into the CLI, and only
 * its argon2id hash reaches the database.
 */

export const OWNER_PASSWORD_MIN_CHARS = 12;
export const OWNER_PASSWORD_MAX_CHARS = 256;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;

/** Returns an error message, or null when the input is acceptable. */
export function validateOwnerInput(username: string, password: string): string | null {
  if (!USERNAME_RE.test(username)) return 'Username: 3-64 chars, lowercase letters, digits, . _ - (start with a letter/digit).';
  if (password.length < OWNER_PASSWORD_MIN_CHARS) return `Password must be at least ${OWNER_PASSWORD_MIN_CHARS} characters.`;
  if (password.length > OWNER_PASSWORD_MAX_CHARS) return `Password must be at most ${OWNER_PASSWORD_MAX_CHARS} characters.`;
  if (password.toLowerCase().includes(username)) return 'Password must not contain the username.';
  return null;
}

export function hashOwnerPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

/** otpauth:// URI for authenticator apps (Google Authenticator, 1Password, Authy...). */
export function otpauthUri(username: string, secret: string, issuer = 'Agent HQ'): string {
  const label = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export interface SaveOwnerInput {
  username: string;
  passwordHash: string;
  totpSecret: string;
  /** TOTP step already used to confirm the authenticator; that code can't be replayed at login. */
  usedTotpStep?: number;
}

/**
 * Create or reset THE owner in one transaction:
 *  - upsert the user with role owner, new hash + TOTP secret, cleared lockout;
 *  - disable any other owner account (username changed);
 *  - delete every owner session (a reset signs out all browsers).
 */
export async function saveOwner(prisma: PrismaClient, input: SaveOwnerInput): Promise<{ created: boolean; disabledOthers: number }> {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({ where: { username: input.username } });
    const data = {
      role: 'owner' as const,
      passwordHash: input.passwordHash,
      totpSecret: input.totpSecret,
      lastTotpStep: input.usedTotpStep ?? 0,
      failedLogins: 0,
      lockedUntil: null,
      disabled: false,
    };
    await tx.user.upsert({ where: { username: input.username }, create: { username: input.username, ...data }, update: data });
    const { count } = await tx.user.updateMany({
      where: { role: 'owner', username: { not: input.username }, disabled: false },
      data: { disabled: true },
    });
    await tx.session.deleteMany({ where: { user: { role: 'owner' } } });
    return { created: !existing, disabledOthers: count };
  });
}
