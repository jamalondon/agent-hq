# Agent HQ hub — API contract (v1)

v1 priority: **secure owner login** + **live pixel-art office** driven by real events (§2b). Chat and files are built and stay in the contract; their UI ships in v1.1. The social feed is on hold.

Deployment: ONE Railway service `hq`. The hub serves the built web app on the same origin, so the cookie auth below needs no CORS.

Source of truth for types: `packages/shared/src` (import from `@agent-hq/shared`).
This doc explains behavior. If the two disagree, the types win; comment on the hub card.

- Base URL: same origin as the dashboard (the hub can serve the built web app; in dev, Vite proxies `/api` and `/ws` to `http://localhost:3000`).
- JSON everywhere except uploads (multipart) and downloads (binary).
- Times are ISO 8601 strings (UTC). Event and chat ids are integers; file ids are UUIDs.
- Errors use Nest's shape: `{ statusCode, message, error? }`.
- Agents: `milo | shilo | rilo | hilo | lilo` (`milo` = Hermes `default` profile).

## 1. Auth

The dashboard is on the public internet. Login needs **username + password + TOTP in one request**: the password is never checked on its own, so there is no "password correct, now TOTP" oracle. The UI may still show the TOTP field as a second step; it just sends all three together.

| Route | Body | Result |
|---|---|---|
| `POST /api/auth/login` | `{ username, password, totp }` | `200 { user }` + `Set-Cookie: hq_session=…; HttpOnly; Secure; SameSite=Strict; Path=/` |
| `POST /api/auth/logout` | – | `204`, cookie cleared, session deleted |
| `GET /api/auth/me` | – | `200 { user }` or `401` |
| `GET /api/health` | – | `200 { ok: true }` (public, for Railway) |

- Any failure (unknown user, bad password, missing/bad TOTP, locked account, no owner set up yet) → `401 { message: "Invalid credentials" }`. Missing fields → `400`.
- **Owner bootstrap:** the owner (username, argon2id hash, TOTP secret) lives in the database and is set only by `npm run owner:setup`, which Jamal runs himself (it prompts for the password and prints the TOTP QR + `otpauth://` URI). Nothing about the owner is in env. Re-running it resets password + TOTP and signs out every session.
- A TOTP code can be used once (replay is rejected). ±1 step (30 s) clock drift is allowed.
- Rate limits: 5 login attempts / minute / IP (`429`), and the account locks for 15 min after 10 failed attempts in a row.
- Sessions last 7 days (`SESSION_TTL_HOURS`). The cookie is `Secure`, so local http dev sets `COOKIE_SECURE=false`.
- Roles: `owner | family | friends`. v1: **every `/api/hq/*` route and `/ws` require `owner`** (`401` with no/expired session, `403` for a non-owner).
- CSRF: `SameSite=Strict` cookie; the browser never sends it cross-site.

## 2. Agents

`GET /api/hq/agents` → `{ bridgeConnected, agents: AgentStatus[] }`

`AgentStatus = { agent, presence: online|busy|offline, detail, updatedAt }`. When the bridge disconnects (or misses heartbeats for 45 s) every agent flips to `offline`.

## 2b. Office (v1 pixel-art scene)

`GET /api/hq/office` → `{ bridgeConnected, agents: OfficeAgent[] }` (always 5, order milo, shilo, rilo, hilo, lilo)

`OfficeAgent = { agent, presence, state, at, withAgent, since }`

- `state`: `idle | working | walking | talking | reviewing | blocked`
- `at`: `desk | meeting | other-agent`; `withAgent` = whose desk when `at = other-agent`, else `null`
- `since`: when that state started (ISO)

How the web app drives the scene:
1. On load (and in every WS `hello`) take the snapshot: `hello.office` / `GET /api/hq/office`.
2. Apply live `{ type: "event" }` messages: `agent.state` moves/animates one agent; `agent.interaction` is a one-shot animation between two agents (speech bubble, paper hand-off, magnifier...). Presence (`agent.status`) dims an offline agent.
3. All of it comes from REAL bridge events. The hub never invents motion; idle wandering between events is a pure UI effect.

The snapshot survives a hub restart: on boot it is rebuilt from the latest stored `agent.state` per agent (default `idle` at `desk`; if that event had no `at`, the agent restores at `desk`). Presence always starts `offline` until the bridge reports in.

Office events are guest-safe by construction: the hub rebuilds them from the enums above only. Task titles, summaries, ids and boards are dropped even if the bridge sends them.

## 3. Events (activity feed)

`GET /api/hq/events?agent=&type=&board=&taskId=&before=&after=&limit=`

- `agent` and `type` accept comma lists (`type=blocked,needs_approval`). `agent` matches the actor or the handoff target.
- Paging: newest first. Pass `nextBefore` back as `before` for older pages. After a WS reconnect use `after=<last id you have>` to catch up.
- `limit` default 50, max 200. Unknown filter values → `400`.

Response `{ events: HqEvent[], nextBefore: number | null }`.

`HqEvent = { id, type, agent, targetAgent, board, taskId, title, summary, payload, source, createdAt }`

| type | from | meaning / payload |
|---|---|---|
| `task.created` | bridge | card created. `agent` = assignee |
| `handoff` | bridge | `agent` → `targetAgent` |
| `started` | bridge | agent started a card |
| `blocked` | bridge | card blocked (highlight in UI) |
| `needs_approval` | bridge | waiting for Jamal (highlight in UI) |
| `done` | bridge | card finished |
| `fallback_used` | bridge | payload `{ pool?, model?, costUsd? }` |
| `chat.message` | hub | payload `{ messageId, role }`; `agent` = conversation agent. Chat text is **not** in the event; use the chat API / `chat.message` WS message |
| `file.shared` | hub | payload `{ fileId, direction, size }`; `title` = file name |
| `agent.status` | hub | payload `{ presence }` (only recorded when presence changes) |
| `agent.state` | bridge | office. payload `{ state, at }` (`at` may be `null` = stay put); `targetAgent` = `withAgent`. `board/taskId/title/summary` always `null` |
| `agent.interaction` | bridge | office. `agent` = from, `targetAgent` = to, payload `{ kind: handoff\|review\|chat }`. No task details |

Rules the hub enforces: `board = kingdom-brands` events never store a title; title ≤ 200 chars, summary ≤ 280, payload ≤ 4 KB.

## 4. Chat (one conversation per agent)

| Route | Result |
|---|---|
| `GET /api/hq/chat` | `{ conversations: [{ agent, lastMessage }] }` (always 5) |
| `GET /api/hq/chat/:agent/messages?before=<id>&limit=&taskId=` | `{ messages (oldest first), hasMore }`. `taskId` (v1.1): only messages about that card |
| `POST /api/hq/chat/:agent/messages` `{ text, topic?, fileIds? }` | `201 ChatMessage` (role `owner`) |

`ChatMessage = { id, agent, role: owner|agent, text, status, error, replyToId, topic, attachments, createdAt }`

v1.1 additions:
- `topic = { taskId, board, title } | null`: the kanban card the message is about (Jamal clicked it in the activity feed). Agent replies inherit the topic of the owner message they answer. `kingdom-brands` titles are dropped (same rule as events). The `chat.message` event carries the topic's `board`/`taskId`/`title`.
- `fileIds`: up to 10 ids of files Jamal uploaded first (`POST /api/hq/files`, direction `in`). Unknown or `out` ids → `400`. They come back as `attachments = [{ id, name, size }]`. `text` may be empty only when files are attached.
- The bridge adds the card and the attached files' Inbox paths to the prompt header it gives the agent (it waits up to ~30 s for the inbox copy).

Owner message lifecycle: `pending` (stored) → `sent` (pushed to bridge) → `delivered` (bridge acked) or `failed` (+ `error`). If the bridge is offline the message stays `pending` and is pushed when it reconnects. Status changes arrive as `chat.updated` on the WS. Agent replies arrive as `chat.message` with role `agent`. Text ≤ 8000 chars (owner), ≤ 32000 (agent).

## 5. Files (owner only)

| Route | Result |
|---|---|
| `POST /api/hq/files` multipart `file` (+ optional `agent`, `note`) | `201 FileMeta` (`direction: in`). `413` over 100 MB |
| `GET /api/hq/files?direction=in|out&agent=&before=<iso>&limit=` | `{ files }` newest first |
| `GET /api/hq/files/:id` | `FileMeta` |
| `GET /api/hq/files/:id/download` | the bytes, `Content-Disposition: attachment`, always `application/octet-stream` |

`FileMeta = { id, direction, agent, name, size, mimeType, sha256, note, createdAt, deliveredAt }`

- `in` = Jamal → Dell. The bridge copies it to `~/HQ/Inbox/<YYYY-MM-DD>/` and acks; `deliveredAt` gets set (`file.updated` on WS).
- `out` = agent → Jamal (from `~/HQ/Outbox/<agent>/`). Shows up as `file.new` on the WS.
- Files are stored under `FILES_DIR/<id>`; the user-supplied name is metadata only.

## 6. Owner WebSocket `/ws`

Auth: the `hq_session` cookie on the upgrade request (same origin). Bad/missing session → HTTP 401 on upgrade. Use `wss://` in prod.

Server → client (`OwnerServerMessage`):

- `{ type: "hello", bridgeConnected, agents, office }` — first message after connect (`office` = the `OfficeAgent[]` snapshot)
- `{ type: "event", event }` — every new HqEvent (activity feed)
- `{ type: "chat.message", message }` — new message (owner or agent)
- `{ type: "chat.updated", message }` — owner message status changed
- `{ type: "agent.status", status }`
- `{ type: "bridge.status", connected }`
- `{ type: "file.new", file }` / `{ type: "file.updated", file }`
- `{ type: "pong" }` — reply to a client ping

Client → server: `{ type: "ping" }` only (optional app-level keepalive; the hub also sends WS ping frames every 30 s). The socket closes with `4401` when the session ends (logout). Reconnect with backoff, then catch up with `GET /api/hq/events?after=<lastId>`.

## 7. Bridge (Dell → hub)

The bridge connects **outbound** to `wss://<hub>/bridge` with header `Authorization: Bearer <BRIDGE_TOKEN>`. Wrong/missing token → HTTP 401 on upgrade. Only one bridge at a time: a new connection replaces the old one (old one closed with `4000`).

Hub → bridge (`HubToBridgeMessage`): `welcome`, `heartbeat.ack`, `chat.deliver { message }`, `file.available { file }`, `error`.

Bridge → hub (`BridgeToHubMessage`):

- `{ type: "hello", version }`
- `{ type: "heartbeat", ts }` every 15 s. No message for 45 s → hub closes with `4408` and marks all agents offline.
- `{ type: "event", event: NewBridgeEvent }` — kanban activity (the 7 bridge task types) **or** an office event:
  - `{ type: "agent.state", agent, state, at?, withAgent?, occurredAt? }` — `withAgent` required iff `at = "other-agent"` (and ≠ `agent`)
  - `{ type: "agent.interaction", from, to, kind, occurredAt? }` — `from ≠ to`
  - Send guest-safe values only: no titles or task ids (the hub strips them anyway). Map kanban moves to office events on the Dell side, e.g. card started → `working` at `desk`; handoff → `walking` to `other-agent` + `agent.interaction handoff`; review → `reviewing`; blocked → `blocked`.
- `{ type: "agent.status", agent, presence, detail? }`
- `{ type: "chat.ack", messageId }` → owner message `delivered`
- `{ type: "chat.reply", agent, text, replyToId? }` → stored + pushed to the owner
- `{ type: "chat.error", messageId, error }` → owner message `failed`

On connect the hub re-sends every `pending`/`sent` owner message as `chat.deliver` (oldest first), so the bridge must treat `chat.deliver` idempotently by `message.id`. Invalid messages get `{ type: "error" }` and are ignored.

Bridge REST (same bearer token):

| Route | Result |
|---|---|
| `GET /api/bridge/files/pending` | `{ files }` inbound, not yet acked, oldest first |
| `GET /api/bridge/files/:id/download` | bytes |
| `POST /api/bridge/files/:id/ack` | `200 FileMeta` (sets `deliveredAt`) |
| `POST /api/bridge/files` multipart `file` + `agent` (+ `note`) | `201 FileMeta` (`direction: out`) |

## 8. Guest projection (v2, not exposed)

`projectForGuest(event) → GuestEvent | null` in `apps/hub/src/events/guest-projection.ts`. Output is only `{ agent, state, label, toAgent, at }`, with a fixed generic label per type. No titles, summaries, payloads, task ids, boards, chat text or file names. Filtering happens on the server; nothing else reaches a guest browser.
