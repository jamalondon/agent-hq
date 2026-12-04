import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import argon2 from 'argon2';
import WebSocket from 'ws';
import { SESSION_COOKIE } from '@agent-hq/shared';
import { AuthService } from '../../src/auth/auth.service.js';
import { saveOwner } from '../../src/auth/owner-setup.js';
import { generateTotpSecret, totpAt } from '../../src/auth/totp.js';
import { loadConfig, type AppConfig } from '../../src/config.js';
import { createApp } from '../../src/main.js';
import { PrismaService } from '../../src/prisma.service.js';

const HUB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export const OWNER = { username: 'jamal', password: 'correct horse battery staple' };
export const BRIDGE_TOKEN = 'test-bridge-token-'.padEnd(48, 'x');

let migrated = false;
let cachedHash: string | undefined;

function testDbUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL to a throwaway Postgres database (see apps/hub/README.md)');
  return url;
}

export interface Harness {
  app: INestApplication;
  config: AppConfig;
  base: string;
  wsBase: string;
  totpSecret: string;
  /** Fake clock for the auth service; advance by 30 s per login so each TOTP step is fresh. */
  now: { t: number };
  prisma: PrismaService;
  close(): Promise<void>;
}

export interface SeedOptions {
  /** false = start with no owner (owner:setup not run yet). */
  owner?: boolean;
  /** Extra DB setup before the hub boots (e.g. stored events the hub must restore). */
  before?: (db: PrismaService) => Promise<void>;
}

export async function startHub(overrides: Record<string, string> = {}, seed: SeedOptions = {}): Promise<Harness> {
  const url = testDbUrl();
  if (!migrated) {
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: HUB_DIR, env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
    migrated = true;
  }
  cachedHash ??= await argon2.hash(OWNER.password);
  const totpSecret = generateTotpSecret();
  const filesDir = await mkdtemp(join(tmpdir(), 'hq-files-'));
  const config = loadConfig({
    DATABASE_URL: url,
    PORT: '0',
    BRIDGE_TOKEN,
    FILES_DIR: filesDir,
    COOKIE_SECURE: 'true',
    TRUST_PROXY: '0',
    BRIDGE_HEARTBEAT_TIMEOUT_MS: '45000',
    ...overrides,
  });

  // Fresh tables for every hub instance, then seed the owner the same way `npm run owner:setup` does.
  const reset = new PrismaService(config);
  await reset.$executeRawUnsafe(
    'TRUNCATE "Session", "User", "Event", "ChatMessage", "Conversation", "SharedFile" RESTART IDENTITY CASCADE',
  );
  if (seed.owner !== false) await saveOwner(reset, { username: OWNER.username, passwordHash: cachedHash, totpSecret });
  if (seed.before) await seed.before(reset);
  await reset.$disconnect();

  const app = await createApp(config, { logger: false });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  const now = { t: Date.now() };
  app.get(AuthService).clock = () => now.t;
  return {
    app,
    config,
    base: `http://127.0.0.1:${port}`,
    wsBase: `ws://127.0.0.1:${port}`,
    totpSecret,
    now,
    prisma: app.get(PrismaService),
    close: () => app.close(),
  };
}

export function freshTotp(h: Harness): string {
  h.now.t += 30_000;
  return totpAt(h.totpSecret, h.now.t);
}

export function cookieFrom(res: Response): string {
  const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  if (!raw) throw new Error('no session cookie');
  return raw.split(';')[0]!;
}

export async function login(h: Harness): Promise<string> {
  const res = await fetch(`${h.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...OWNER, totp: freshTotp(h) }),
  });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${await res.text()}`);
  return cookieFrom(res);
}

/** A WebSocket client that buffers messages so tests can await specific ones. */
export class TestSocket {
  readonly messages: Record<string, unknown>[] = [];
  private waiters: { pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }[] = [];
  closeCode: number | null = null;

  constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as Record<string, unknown>;
      this.messages.push(msg);
      for (const w of [...this.waiters]) {
        if (w.pred(msg)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.resolve(msg);
        }
      }
    });
    ws.on('close', (code) => (this.closeCode = code));
  }

  static open(url: string, headers: Record<string, string>): Promise<TestSocket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers });
      const sock = new TestSocket(ws);
      ws.once('open', () => resolve(sock));
      ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.once('error', reject);
    });
  }

  /** Resolve with the first message (already received or future) matching pred. */
  next<T = Record<string, unknown>>(pred: (m: Record<string, unknown>) => boolean, timeoutMs = 5000): Promise<T> {
    const seen = this.messages.find(pred);
    if (seen) {
      this.messages.splice(this.messages.indexOf(seen), 1);
      return Promise.resolve(seen as T);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for message; got ${JSON.stringify(this.messages)}`)), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(timer);
          this.messages.splice(this.messages.indexOf(m), 1);
          resolve(m as T);
        },
      });
    });
  }

  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }

  close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

export function openBridge(h: Harness, token = BRIDGE_TOKEN): Promise<TestSocket> {
  return TestSocket.open(`${h.wsBase}/bridge`, { Authorization: `Bearer ${token}` });
}

export function openOwner(h: Harness, cookie: string, extra: Record<string, string> = {}): Promise<TestSocket> {
  return TestSocket.open(`${h.wsBase}/ws`, { Cookie: cookie, ...extra });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
