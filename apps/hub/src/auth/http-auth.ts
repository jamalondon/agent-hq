import { timingSafeEqual, createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { parseCookie } from 'cookie';
import { SESSION_COOKIE } from '@agent-hq/shared';

export function readSessionToken(req: Pick<IncomingMessage, 'headers'>): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  return parseCookie(header)[SESSION_COOKIE] ?? undefined;
}

/** Constant-time compare of `Authorization: Bearer <token>` against the bridge secret. */
export function bearerMatches(req: Pick<IncomingMessage, 'headers'>, secret: string | undefined): boolean {
  // No secret configured = bridge disabled: nothing matches (never compare against an empty string).
  if (!secret) return false;
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return false;
  const given = createHash('sha256').update(auth.slice(7)).digest();
  const expected = createHash('sha256').update(secret).digest();
  return timingSafeEqual(given, expected);
}

/**
 * True when the request's Origin (if any) is the hub's own origin or listed in ALLOWED_ORIGINS.
 * Requests without an Origin header (curl, the bridge) pass; browsers always send one on
 * cross-origin and WebSocket requests.
 */
export function originAllowed(req: Pick<IncomingMessage, 'headers'>, allowed: string[]): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const normalized = origin.replace(/\/$/, '');
  if (allowed.includes(normalized)) return true;
  try {
    const host = req.headers['x-forwarded-host'] ?? req.headers.host;
    return new URL(normalized).host === (Array.isArray(host) ? host[0] : host);
  } catch {
    return false;
  }
}
