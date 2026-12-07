import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Server } from 'node:http';
import { ForbiddenException, Logger, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';
import { AppModule } from './app.module.js';
import { originAllowed } from './auth/http-auth.js';
import { type AppConfig, loadConfig } from './config.js';
import { RealtimeGateway } from './realtime/realtime.gateway.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Served for page routes when no web build is bundled (hub-only image, or before apps/web exists). */
const PLACEHOLDER_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Agent HQ</title></head>' +
  '<body style="font-family:monospace;background:#111;color:#9f9;padding:2rem"><h1>Agent HQ</h1>' +
  '<p>The hub is running. The office UI is not bundled in this build yet.</p></body></html>';

/** Build (but don't listen) the hub app. Used by main() and by the e2e tests. */
export async function createApp(config: AppConfig, opts: { logger?: false } = {}): Promise<INestApplication> {
  await mkdir(join(config.FILES_DIR, 'tmp'), { recursive: true });
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    bodyParser: false,
    ...(opts.logger === false ? { logger: false } : {}),
  });
  app.set('trust proxy', config.TRUST_PROXY);
  app.disable('x-powered-by');
  app.enableShutdownHooks();

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    if (config.COOKIE_SECURE) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    // CSRF belt-and-braces on top of SameSite=Strict: state-changing browser requests must be same-origin.
    if (!SAFE_METHODS.has(req.method) && !originAllowed(req, config.ALLOWED_ORIGINS)) {
      next(new ForbiddenException('Origin not allowed'));
      return;
    }
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  const webDir = config.WEB_DIST_DIR ? resolve(config.WEB_DIST_DIR) : null;
  const hasWeb = webDir !== null && existsSync(join(webDir, 'index.html'));
  if (webDir && hasWeb) {
    app.use(
      express.static(webDir, {
        index: false,
        setHeaders: (res, file) => {
          // Vite emits content-hashed files under /assets; everything else must revalidate.
          res.setHeader('Cache-Control', file.includes(`${join(webDir, 'assets')}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
        },
      }),
    );
  }
  // SPA fallback for client routes; never shadows /api, /ws or /bridge.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || /^\/(api|ws|bridge)(\/|$)/.test(req.path)) return next();
    res.set('Cache-Control', 'no-cache');
    if (webDir && hasWeb) return res.sendFile(join(webDir, 'index.html'));
    res.type('html').send(PLACEHOLDER_HTML);
  });

  await app.init();
  app.get(RealtimeGateway).attach(app.getHttpServer() as Server);
  return app;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await createApp(config);
  // '::' = dual-stack (IPv4 + IPv6).
  await app.listen(config.PORT, '::');
  new Logger('Hub').log(`Agent HQ hub listening on :${config.PORT}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
