# Agent HQ bridge on the Hermes API

Card t_1a8a8073 (Jamal approved 2026-12-13 after the spike in `origin/Milos-Changes:docs/hermes-backend-spike.md`).
The pixel office, the Railway hub and its password + TOTP login are unchanged; no hub or web event shapes changed.

## What changed

| Part | Before | Now |
|---|---|---|
| Chat (`chat.ts`) | spawn `hermes -p <profile> chat` per message | `POST /v1/chat/completions` on the loopback API server **for agents that have an API key**; the others keep the spawn (see routing below) |
| Kanban (`kanban.ts`, `kanban-rest.ts`) | `node:sqlite` read-only on `kanban.db` | unchanged by default; `KANBAN_SOURCE=rest` reads the boards from a running `hermes serve` |
| Office (`hermes-events.ts`, `bridge.ts`) | desk = kanban state, or `working` during a hub chat | also `working` (presence `busy`, `thinking` / `using <tool>`) while the agent is busy in a Hermes turn, from the `hq-observer` log |

## 0. Per-agent chat routing: findings

Hermes v1.0.4 (`hermes --version` = `Hermes Agent v1.0.4 (2026.9.24) · stable`). One gateway API server on `127.0.0.1:8642`
serves every profile because `~/.hermes/config.yaml` has `multiplex_profiles: true`:

- `/<route>` = the default profile (Milo).
- `/p/<profile>/<route>` = a named profile (`gateway/platforms/api_server_profile_prefix.py`; `api_server.py` `/p/{profile}/{tail:.*}`).
  Unknown profiles fail closed with 404 `profile_unknown`.
- `X-Hermes-Session-Id` picks/continues a session inside that profile. It does **not** select a profile.

Auth per profile (`api_server.py` `_expected_api_key` / `_check_auth`): the default profile checks the gateway's `API_SERVER_KEY`.
A named profile checks **its own** `API_SERVER_KEY` (profile secret scope, at least 16 chars) and, when it has none,
rejects every request: *"named profiles fail closed rather than inherit the owner's key."*

Real output on the Dell, 2026-12-14 (key sent from `~/.config/agent-hq/hermes-api.env`, never printed):

```
$ curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8642/v1/models                      # no key
401
$ curl ... -H "Authorization: Bearer $HERMES_API_KEY" http://127.0.0.1:8642/v1/models
200
/p/shilo/v1/models -> {"error": {"message": "Invalid gateway API key (API_SERVER_KEY)", "type": "gateway_auth_error", "code": "gateway_auth_failed"}}
/p/rilo/v1/models -> {"error": {"message": "Invalid gateway API key (API_SERVER_KEY)", "type": "gateway_auth_error", "code": "gateway_auth_failed"}}
/p/hilo/v1/models -> {"error": {"message": "Invalid gateway API key (API_SERVER_KEY)", "type": "gateway_auth_error", "code": "gateway_auth_failed"}}
/p/lilo/v1/models -> {"error": {"message": "Invalid gateway API key (API_SERVER_KEY)", "type": "gateway_auth_error", "code": "gateway_auth_failed"}}
/p/nope/v1/models -> {"error": "Unknown or unconfigured profile", "code": "profile_unknown"}

$ grep -c '^API_SERVER_KEY=' per profile .env
default API_SERVER_KEY lines: 1
shilo API_SERVER_KEY lines: 0
rilo API_SERVER_KEY lines: 0
hilo API_SERVER_KEY lines: 0
lilo API_SERVER_KEY lines: 0
```

**Result:** today only Milo can be reached over the API. Shilo, Rilo, Hilo and Lilo keep `hermes -p <profile> chat`
until each profile gets its own `API_SERVER_KEY`. The bridge decides per agent at startup: key present → API, no key → spawn.
No guessing, no shared key reuse.

To move another agent onto the API later (Jamal's call; it is a secret change):
1. Add a fresh `API_SERVER_KEY=<openssl rand -hex 32>` to `~/.hermes/profiles/<profile>/.env`.
2. Add the same value as `HERMES_API_KEY_<AGENT>` (e.g. `HERMES_API_KEY_RILO`) to `~/.config/agent-hq/hermes-api.env`.
3. If `/p/<profile>/v1/models` still returns 401, restart `hermes-gateway` **when no kanban card is running** (a restart stops workers).
4. Restart `agent-hq-bridge`.

### Session continuity

The old spawn used `-c agent-hq-<agent> --create-if-missing`, so the session is a *title*. The API chat first looks it up
(`GET /api/sessions?title=agent-hq-<agent>`, exact-title match in `_handle_list_sessions`) and continues that session id
with `X-Hermes-Session-Id`; if none exists yet the name itself becomes the id. Live:

```
agent-hq-milo matches: 1 [('local-ffb1…31f7', 'agent-hq-milo')]
agent-hq-nobody matches: 0 []
```

Smoke test of the built `runHermesApiChat` against the real gateway (session from the earlier "remember PINEAPPLE" probe):

```
chat default: { ok: true, timedOut: false, error: null, replyIsPineapple: true, ms: 874 }
chat rilo with default key: { ok: false, error: 'hermes api 401: Invalid gateway API key (API_SERVER_KEY)' }
```

The reply is streamed (`stream: true`), so the SSE keepalives hold long turns open; the bridge still sends the hub one
reply message per turn, exactly as before (the hub contract never had token streaming). `CHAT_TIMEOUT_MS` still applies.

## Kanban

There is no stable long-running `hermes serve` on the Dell (the spike ran it on a spare port), so **SQLite stays the default**.
`KANBAN_SOURCE=rest` is opt-in and needs a `hermes serve` that stays up plus its session token.
It calls only fixed read-only routes: `GET /api/plugins/kanban/board`, `/runs/{id}`, `/tasks/{id}` and the events WebSocket
`/api/plugins/kanban/events?since=<cursor>` (one batch per poll). Events map through the same `mapKanbanEvent`, so the hub
still gets only type / agent / card id. Live smoke against `hermes serve --port 9131`:

```
rest personal { latest: 914, events: 15, kinds: 'heartbeat', withRunProfile: 0, snapshot: { running: [ [Object] ], blocked: [] } }
rest kingdom-brands { latest: 280, events: 15, kinds: 'review_requested,worker_result,claimed,spawned,owner_admitted,worker_bound,heartbeat,completed,promoted,spawn_failed,gave_up', withRunProfile: 5, snapshot: { running: [], blocked: [ 'default', 'shilo' ] } }
```

## Live office events

- Tails `HERMES_EVENTS_FILE` (`hq-observer` output) from its **end** at startup (no replay), handles partial lines,
  truncation (size shrinks → reread from 0) and rotation (new inode → read the new file from 0).
- `pre_llm_call` / `pre_tool_call` → agent busy (desk `working`, presence `busy` with detail `thinking` or `using <tool>`).
  `post_*` → idle after a 3 s debounce,
  re-armed by the next `pre_*` so tool/LLM chains don't flicker. No follow-up for 10 min → idle (crashed run).
  The office has no separate thinking/typing state in the shared `OfficeState` list, so both map to `working`; adding one
  would change the hub/web contract, which this card avoids.
- `session_id` → agent: `GET /api/sessions/{id}` on each keyed profile (`/` for Milo, `/p/<profile>/` for others).
  200 = owner, 404 = not there; bodies are never read. Hits cached for good, misses for 60 s. **Unresolved events are dropped.**
  Live: `resolver over 21 distinct recent sessions: { milo: 21 }`.
- Only agent + state + tool name go to the hub (the existing `agent.state` / presence messages; tool names must match
  `^[\w.:-]{1,40}$` or are left out). Session ids and message content never leave the bridge.
- Without any `HERMES_API_KEY*` nothing can resolve, so the tail is not started (logged once).

**Limitation found:** `hq-observer` lives in `~/.hermes/plugins/` and only logs the default profile's runs. Kanban workers and
chats for the named profiles run as their own `hermes -p <profile>` processes and do not write to the log
(0 lines from this card's own Shilo session in the file). Those agents' desks still follow kanban state as before.

## New env vars

| Var | Default | Notes |
|---|---|---|
| `HERMES_API_KEY` | — | Milo's (default profile) `API_SERVER_KEY`. Enables API chat for Milo and the live tail. |
| `HERMES_API_KEY_<AGENT>` | — | `SHILO`/`RILO`/`HILO`: that profile's own key. Missing → spawn. (Lilo is not an `AgentId` in `@agent-hq/shared` yet.) |
| `HERMES_API_URL` | `http://127.0.0.1:8642` | Loopback only (config exits 78 otherwise). |
| `HERMES_EVENTS_FILE` | `~/.local/state/agent-hq-bridge/hermes-events.jsonl` | |
| `HERMES_EVENTS_POLL_MS` | `500` | min 50 |
| `KANBAN_SOURCE` | `sqlite` | `sqlite` or `rest` |
| `HERMES_DASHBOARD_URL` | `http://127.0.0.1:9119` | Loopback only. Used only when `rest`. |
| `HERMES_DASHBOARD_TOKEN` | — | Required when `rest` (the `hermes serve` session token). |

All `HERMES_*` vars are stripped from spawned agent processes (`agentEnv`), so keys never reach an agent's shell.

## systemd change (not applied; Jamal does this)

`apps/bridge/deploy/agent-hq-bridge.service` now has a second, optional env file:

```ini
EnvironmentFile=%h/.config/agent-hq/bridge.env
EnvironmentFile=-%h/.config/agent-hq/hermes-api.env
```

`~/.config/agent-hq/hermes-api.env` already exists (mode 600, holds `HERMES_API_KEY`). To apply after the merge + deploy:

1. `cp apps/bridge/deploy/agent-hq-bridge.service ~/.config/systemd/user/`
2. `systemctl --user daemon-reload`
3. `systemctl --user restart agent-hq-bridge`
4. `journalctl --user -u agent-hq-bridge -n 30` — no `hermes events:` / `hermes api` errors.

## Rollback

Redeploy the previous commit (`6a19194`, main before this change), rebuild, restart:

```
cd ~/agent-hq-bridge && git checkout 6a19194 && npm ci && npm run build -w @agent-hq/shared -w @agent-hq/bridge
systemctl --user restart agent-hq-bridge
```

Quicker partial rollback without a redeploy: remove the `EnvironmentFile=-…hermes-api.env` line (or the keys in it) and restart.
With no keys the bridge spawns `hermes chat` for everyone and the live tail stays off; `KANBAN_SOURCE` defaults to `sqlite`.

## Security

- Every Hermes URL must be loopback (`loopbackUrl` in `config.ts`); nothing on the Dell is exposed, the bridge stays outbound-only.
- Fixed route allowlist, all built in code: `/api/sessions?title=`, `/api/sessions/{id}`, `/v1/chat/completions`, and the four kanban
  routes above. The hub cannot make the bridge call any other path.
- Keys are only sent as `Authorization` headers to loopback; errors carry only status codes and Hermes's own error message.
