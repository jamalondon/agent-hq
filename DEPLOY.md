# Deploying Agent HQ (Railway, ONE service `hq`)

Railway project **agent-hq** (`5c907669-a0c2-450a-bbbe-92f3472e68cf`), environment **production**.

| Service | What |
|---|---|
| `hq` | This repo's root `Dockerfile`: NestJS hub + built web app on the same origin. Runs `prisma migrate deploy` on every start. |
| `Postgres` | Railway Postgres. `hq` reads it via `DATABASE_URL=${{Postgres.DATABASE_URL}}`. |

Public URL: https://hq-production-938d678a.up.railway.app — health: `/api/health`.

Rules: deploy only a reviewed branch, from a clean checkout. Never merge to main for a deploy.

## 1. Service variables (`hq`)

| Var | Value | Notes |
|---|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | already set |
| `NODE_ENV` | `production` | already set |
| `SESSION_TTL_HOURS` | `168` | already set |
| `BRIDGE_TOKEN` | `openssl rand -hex 32` | optional at first; without it every bridge connection gets 401. Set it in the Railway UI and in the Dell bridge config. Never in git/chat. |
| `RAILWAY_RUN_UID` | `0` | only if a volume is attached (Railway mounts volumes as root; the image runs as `node`) |

Nothing about the owner goes in variables. The image already sets `PORT=3000`, `FILES_DIR=/data/files`, `WEB_DIST_DIR=/app/web`; Railway's `PORT` wins if set.

Shared files: attach a volume to `hq` at `/data` so uploads survive deploys (v1.1 feature; without it files vanish on redeploy):

```bash
railway volume add --mount-path /data      # with service hq linked
```

## 2. Deploy

```bash
D=$(mktemp -d) && git clone --branch Rilos-Changes git@github.com:jamalondon/agent-hq.git "$D" && cd "$D"
git status --short            # must be empty
railway link --project 5c907669-a0c2-450a-bbbe-92f3472e68cf --environment production --service hq
railway up --service hq --ci  # builds /Dockerfile per /railway.json, healthcheck /api/health
curl -s https://hq-production-938d678a.up.railway.app/api/health     # {"ok":true}
```

The web app is bundled automatically once `apps/web` exists in the deployed branch (`npm run build -w apps/web` → `apps/web/dist`). Before that, `/` shows a placeholder page and the API is fully live.

Undo: in Railway → `hq` → Deployments, redeploy the previous one (migrations are additive).

## 3. Create the owner (Jamal, once)

Jamal runs this himself. It asks for the password (hidden, twice), prints the TOTP QR + `otpauth://` URI, and saves only after a valid 6-digit code from the authenticator.

```bash
railway ssh --service hq          # opens a shell in the running container
npm run owner:setup               # in /app/apps/hub
```

Alternative from a laptop (uses Postgres's public URL, so the password never leaves the terminal):

```bash
cd apps/hub && npm run build
DATABASE_URL="$(railway variables --service Postgres --kv | sed -n 's/^DATABASE_PUBLIC_URL=//p')" npm run owner:setup
```

Re-running resets the password + TOTP and signs out every session (lost phone = run it again). Until it has been run once, every login returns 401 and the log says `No owner account yet`.

## 4. Check

1. `GET /api/health` → `200 {"ok":true}`
2. `GET /api/hq/office` without a cookie → `401`
3. Log in at `/` with username, password and TOTP → office loads
4. Bridge connected (`bridgeConnected: true` in `/api/hq/office`) once `BRIDGE_TOKEN` is set on both sides

## Local docker check (same image)

```bash
docker build -t agent-hq .
docker run --rm -p 3000:3000 -e DATABASE_URL=... -e COOKIE_SECURE=false agent-hq
```
