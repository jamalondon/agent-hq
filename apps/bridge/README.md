# Agent HQ bridge (`apps/bridge`)

Runs on the Dell as user `milo`. Connects **outbound only** to the hub's `wss://<hub>/bridge` with `BRIDGE_TOKEN`. No open ports.

| Job | How |
|---|---|
| **Activity** | Reads the Hermes kanban DBs for `personal` and `kingdom-brands` **read-only** (`~/.hermes/kanban/boards/<board>/kanban.db`) and sends new events as hub task events. |
| **Office** | Maps real kanban state to `agent.state` / `agent.interaction` (see below). `BRIDGE_DEMO=1` sends fake office traffic instead. |
| **Chat** | Owner message for agent X → `hermes -p <profile> chat -Q --query-file - -c agent-hq-<agent> --create-if-missing --source tool --format stream-json`. Reply → hub. Agents with a `HERMES_API_KEY[_<AGENT>]` chat over the loopback Hermes API server instead (see `docs/hermes-api-bridge.md`). |
| **Files** | Hub uploads → `~/HQ/Inbox/<YYYY-MM-DD>/` (sha256-checked, then acked). `~/HQ/Outbox/<agent>/` → uploaded as that agent, then moved to `Outbox/<agent>/.sent/<date>/`. Only plain regular files are sent: symlinks, hard links and anything resolving outside `Outbox/<agent>/` are refused (logged once). After 5 failed uploads a file is parked until it changes. |
| **Status** | `online` / `busy` / `offline` per agent, every 60 s and on every change. |

## Why the kanban DB and not `hermes kanban list`
The CLI refuses inside agent child contexts, and `watch` is a poller anyway. The bridge opens each board DB with `readOnly` + `PRAGMA query_only` and keeps a per-board event-id cursor in its state file, so a restart never replays or drops events. On the very first start it begins at "now" (history is not replayed into the feed).

## Privacy
- **kingdom-brands**: only event type, agent(s), board and card id leave the Dell. No titles, summaries or payloads (tested).
- Office events are enums only (guest-safe).
- Logs never contain chat text, file contents or the token. Agent runs get the bridge's env **minus** `BRIDGE_*`, `HUB_URL` and `HERMES_*`.
- Chat text goes to `hermes` on **stdin** (no shell, not visible in `ps`).

## Mapping
| Kanban | Hub event | Office |
|---|---|---|
| `created` (by agent A for B) | `task.created` + `handoff` A→B | A walks to B (`handoff`) |
| `assigned` A→B | `handoff` | A walks to B |
| `claimed` | `started` | live run → B **working** at desk |
| `review_requested` to agent R | `handoff` → R | impl walks to R (`review`); R's review run → **reviewing** |
| `review_requested`, no agent reviewer | `needs_approval` | — |
| `changes_requested` | `handoff` reviewer → impl | reviewer walks to impl |
| `blocked` (`NEEDS JAMAL` / `needs_input`) | `needs_approval` | assignee **blocked** |
| `blocked` (other) | `blocked` | assignee **blocked** |
| `completed` | `done` | back to **idle** when no live run |
| `commented` by another agent | — | author walks to card owner (`chat`) |

Desk state comes from live `task_runs` + `blocked` cards across both boards (working/reviewing > blocked > idle). An agent answering a chat shows as working/busy.

## Setup on the Dell (~10 min)
1. Checkout + build:
   ```bash
   git clone -b Rilos-Changes git@github.com:jamalondon/agent-hq.git ~/agent-hq-bridge
   cd ~/agent-hq-bridge && npm ci && npm run build -w @agent-hq/shared -w @agent-hq/bridge
   ```
2. Token (same value on Railway service `hq` as `BRIDGE_TOKEN`):
   ```bash
   mkdir -p ~/.config/agent-hq && install -m 600 apps/bridge/deploy/bridge.env.example ~/.config/agent-hq/bridge.env
   # put the value in BRIDGE_TOKEN= with an editor; never paste it in chat
   ```
3. Smoke test in the foreground: `cd apps/bridge && node --env-file=$HOME/.config/agent-hq/bridge.env dist/src/main.js` → expect `hub connected`.
4. Service:
   ```bash
   mkdir -p ~/.config/systemd/user && cp deploy/agent-hq-bridge.service ~/.config/systemd/user/
   systemctl --user daemon-reload && systemctl --user enable --now agent-hq-bridge
   loginctl enable-linger milo
   journalctl --user -u agent-hq-bridge -f
   ```
5. Undo: `systemctl --user disable --now agent-hq-bridge && rm ~/.config/systemd/user/agent-hq-bridge.service`.

Demo mode for testing the office: add `BRIDGE_DEMO=1` to the env file and restart. Turn it off again for real traffic.

## Dev
```bash
npm run build -w @agent-hq/shared
npm test -w @agent-hq/bridge     # mock hub (WS + file REST), fake hermes binary, fake board DBs
```
