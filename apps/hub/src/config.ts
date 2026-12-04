import { z } from 'zod';
import { FILE_LIMITS } from '@agent-hq/shared';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  // The owner (username, argon2 hash, TOTP secret) lives in the DB, set by `npm run owner:setup`.
  // Optional: unset = the Dell bridge is refused (401) until it is configured.
  BRIDGE_TOKEN: z.string().min(32, 'must be at least 32 chars (e.g. openssl rand -hex 32)').optional(),
  FILES_DIR: z.string().min(1).default('./data/files'),
  COOKIE_SECURE: bool.default(true),
  SESSION_TTL_HOURS: z.coerce.number().positive().max(24 * 90).default(168),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  ALLOWED_ORIGINS: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean) : [])),
  WEB_DIST_DIR: z.string().optional(),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().max(FILE_LIMITS.maxBytes).default(FILE_LIMITS.maxBytes),
  LOGIN_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(5),
  LOGIN_LOCKOUT_THRESHOLD: z.coerce.number().int().positive().default(10),
  LOGIN_LOCKOUT_MINUTES: z.coerce.number().positive().default(15),
  BRIDGE_HEARTBEAT_TIMEOUT_MS: z.coerce.number().int().positive().default(45_000),
});

export type AppConfig = z.output<typeof schema>;
export const APP_CONFIG = Symbol('APP_CONFIG');

/** Parse and validate env. Throws one readable error listing every bad variable (never their values). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid hub configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}
