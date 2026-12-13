# Spike: Hermes built-in backend as the Agent HQ backend

Date: 2026-12-13 · Author: Milo · Hermes v0.23.6 (stable v1.0.3 available, not installed)

## Question
Can Agent HQ use Hermes's own dashboard/backend instead of our custom plumbing,
while keeping the pixel office as the UI?

## Answer
Mostly yes, as a hybrid. Keep `hub` (Railway, owner login + TOTP, office UI).
Make the Dell `bridge` a thin client of the Hermes backend API instead of
spawning `hermes chat` and reading kanban SQLite files directly.

## What was tested (real runs, loopback only)
- `hermes serve --port 9131` on 127.0.0.1 with a deployment session token
  (`HERMES_DASHBOARD_SESSION_TOKEN`). Live gateway untouched (stayed `active`).
- Without a token every `/api/*` route returns 401, even on loopback.
- `GET /openapi.json`: 361 routes.
- With `Authorization: Bearer <token>`, all returned 200:
  - `/api/profiles`: all 6 profiles with model, provider, description, gateway state
  - `/api/profiles/sessions/sidebar`: recent sessions across sources (discord, cron, ...)
  - `/api/plugins/kanban/boards`, `/board?board=<slug>`, `/assignees`, `/workers/active`
  - `/api/cron/jobs`, `/api/analytics/usage` (daily tokens, cost, sessions, API calls)
  - `/api/sessions`, `/api/sessions/{id}/messages|timeline`
- `/api/events` is the dashboard UI's stream and is disabled on headless `serve`.

## What the bridge could swap
| Today (bridge) | Hermes backend |
|---|---|
| Reads `kanban.db` per board, read-only | Kanban REST: board, task log, comments, reassign, unblock, dispatch (read + write) |
| Spawns `hermes -p <agent> chat` per message (cold start each time) | API server platform / `hermes peer dm`: one persistent Bot Chat per agent, agent-to-agent DMs, group chats |
| No cost/usage data | `/api/analytics/usage`, `/api/analytics/models` |
| No cron view | `/api/cron/jobs` (+ runs, pause, trigger) |
| Office animations from kanban events only | Observer-hook plugin (`pre/post_tool_call`, `pre/post_llm_call`) pushing per-agent "typing / tool / idle" events |

## Not tested yet (needs a gateway restart)
- `api_server` platform (needed for Bot Chat over HTTP; `platforms.api_server` unset).
- Observer-hook plugin streaming live tool calls.
- Agents view / Webapp (`webapp.enabled: false`).
- Upgrading to v1.0.3.
A gateway restart stops running kanban workers, so do these when no card is running.

## Security notes
- Keep the Hermes backend on 127.0.0.1. The bridge connects outbound to the hub
  as today; nothing on the Dell is exposed.
- Token lives in `~/.config/agent-hq/bridge.env` (600), never in the repo.
- The Hermes backend has write routes (config, gateway stop/restart, env). The bridge
  must call an allowlist of routes only; the hub must never proxy arbitrary paths.

## Proposed next steps
1. When the board is idle: back up, update to v1.0.3, enable `api_server`, restart gateway.
2. Prove one chat round-trip to a Bot Chat over HTTP and one observer-hook event.
3. Card for Shilo: bridge swaps `kanban.ts` to REST and `chat.ts` to Bot Chat; Hilo reviews.
