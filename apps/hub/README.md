# Agent HQ hub

NestJS + Postgres (Prisma) backend for Agent HQ. v1 focus:
- **owner login**: password + required TOTP; owner created by `npm run owner:setup`
- **office**: live pixel-art scene state from real bridge events (`agent.state`, `agent.interaction`), `GET /api/hq/office`
- **Dell bridge**: the hub's endpoint for it
- **serves the web app** (same origin) from `WEB_DIST_DIR`

Built and kept for v1.1 UI: **chat** (one conversation per agent), **files** (shared both ways), activity events.

API reference: [`docs/api-contract.md`](../../docs/api-contract.md). Types: `packages/shared`.
Deploying (one Railway service `hq`): [`DEPLOY.md`](../../DEPLOY.md).

## What the hub stores

The hub stores only these:
- events and short log lines
- chat messages
- files Jamal shares

It never stores:
- API keys
- vault notes
- Honcho data

Kingdom Brands board events are stored without their title, summary or payload.

## Local run (~10 min)

Requirements: Node ≥ 24 (26 tested), Docker.

```bash
# 1. From the repo root: install and build the shared types
npm install
npm run build -w @agent-hq/shared

# 2. Postgres in docker (pick your own password)
docker run -d --name agenthq-pg -e POSTGRES_USER=hq -e POSTGRES_PASSWORD=<pick-one> \
  -e POSTGRES_DB=agenthq_dev -p 55432:5432 postgres:17-alpine

# 3. Config
cp apps/hub/.env.example apps/hub/.env
openssl rand -hex 32                            # -> BRIDGE_TOKEN (optional locally)
# edit DATABASE_URL with your password

# 4. Migrate, create the owner, run (watch mode)
cd apps/hub
npx prisma migrate deploy        # uses DATABASE_URL from your shell env or: node --env-file=.env ...
npm run build && npm run owner:setup   # prompts for password, shows the TOTP QR; confirm with a code
npm run dev                      # http://localhost:3000/api/health
```

The Vite dev server (`apps/web`) proxies `/api` and `/ws` to `localhost:3000`. Set `COOKIE_SECURE=false` locally, because browsers drop `Secure` cookies on plain http.

## Tests

```bash
# from repo root
npm run lint
npm test -w @agent-hq/hub                     # unit: TOTP RFC vectors, rate limiter, event scrubbing (incl. office), guest projection, config, owner setup

# e2e needs a throwaway database (tables are TRUNCATED between suites)
docker exec agenthq-pg psql -U hq -d agenthq_dev -c "CREATE DATABASE agenthq_test"
TEST_DATABASE_URL=postgresql://hq:<pw>@localhost:55432/agenthq_test npm run test:e2e -w @agent-hq/hub
```

The e2e suite runs against a real Postgres. It covers:
- **login**: with TOTP, rejected without TOTP, replay, rate limit, lockout, CSRF origin check, logout closing sockets, no login before `owner:setup`
- **office**: live `agent.state`/`agent.interaction` with task details stripped, snapshot via REST + `hello`, restore from DB on boot, guest projection of stored events
- **chat**: the full round trip through a fake bridge, including the offline queue and flush
- **bridge**: heartbeat timeout marking agents offline, and a newer bridge replacing the old one
- **event filters**: including Kingdom Brands scrubbing
- **files**: upload/download, bridge fetch/ack, agent uploads, the 413 size cap, and path traversal

## Layout

| Path | What |
|---|---|
| `src/main.ts` | `createApp()`: security headers, CSRF origin check, JSON limit, SPA serving (placeholder if no build), WS attach |
| `src/config.ts` | zod-validated env (no owner secrets) |
| `src/auth/` | argon2 + TOTP login (secret from the DB), sessions (sha256 of token stored), guards, rate limiter, `owner-setup.ts` |
| `src/cli/owner-setup.ts` | `npm run owner:setup` interactive CLI |
| `src/agents/` | presence + office snapshot (restored from the DB on boot) |
| `src/events/` | event storage/filters, bridge event scrubbing, `projectForGuest()` (v2, not exposed) |
| `src/chat/` | per-agent conversations, pending → sent → delivered/failed |
| `src/files/` | multipart to `FILES_DIR/<uuid>`, metadata, bridge ack |
| `src/realtime/` | raw `ws` upgrades for `/ws` (cookie) and `/bridge` (Bearer), heartbeat |
| `prisma/` | schema + migrations |

## Notes

- **Single instance by design.** Rate limits, agent presence and the bridge socket are kept in memory. Keep `numReplicas: 1`.
- **Login errors.** Every failed login returns the same `401 Invalid credentials`, with no password-only step.
- **TOTP codes are single-use.** `lastTotpStep` is consumed atomically.
- **Downloads.** They are always sent as `application/octet-stream` attachments with `nosniff`, so an uploaded HTML/SVG file can't run on the hub origin.
