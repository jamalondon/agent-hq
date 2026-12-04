import type { AgentId, AgentPresence, AgentStatus } from './agents.js';
import type { ChatMessage } from './chat.js';
import type { HqEvent, NewBridgeEvent } from './events.js';
import type { FileMeta } from './files.js';
import type { OfficeAgent } from './office.js';

/** WebSocket paths on the hub (same origin as the REST API). */
export const WS_PATHS = {
  /** Owner live feed. Auth: the `hq_session` cookie. */
  owner: '/ws',
  /** Dell bridge. Auth: `Authorization: Bearer <BRIDGE_TOKEN>` on the upgrade request. */
  bridge: '/bridge',
} as const;

/** Custom close codes. Unauthenticated upgrades are rejected with HTTP 401 before the socket opens. */
export const WS_CLOSE = {
  /** Bridge replaced by a newer bridge connection. */
  replaced: 4000,
  /** No heartbeat within heartbeatTimeoutMs. */
  heartbeatTimeout: 4408,
  /** Owner session expired / logged out. */
  sessionEnded: 4401,
} as const;

export const BRIDGE_HEARTBEAT = {
  /** Bridge sends `{type:"heartbeat"}` this often. */
  intervalMs: 15_000,
  /** Hub drops the bridge (and marks every agent offline) after this much silence. */
  timeoutMs: 45_000,
} as const;

// ---------- Owner WebSocket (/ws) ----------

/** Hub -> owner browser. */
export type OwnerServerMessage =
  /** `office` = same data as GET /api/hq/office, so a reconnect re-syncs the scene. */
  | { type: 'hello'; bridgeConnected: boolean; agents: AgentStatus[]; office: OfficeAgent[] }
  /** Every recorded event, incl. office events `agent.state` / `agent.interaction` (drive the scene from these). */
  | { type: 'event'; event: HqEvent }
  | { type: 'chat.message'; message: ChatMessage }
  | { type: 'chat.updated'; message: ChatMessage }
  | { type: 'agent.status'; status: AgentStatus }
  | { type: 'bridge.status'; connected: boolean }
  | { type: 'file.new'; file: FileMeta }
  | { type: 'file.updated'; file: FileMeta }
  | { type: 'pong' };

/** Owner browser -> hub. Chat is sent over REST, not WS. */
export type OwnerClientMessage = { type: 'ping' };

// ---------- Bridge WebSocket (/bridge) ----------

/** Hub -> bridge. */
export type HubToBridgeMessage =
  | { type: 'welcome'; heartbeatIntervalMs: number; heartbeatTimeoutMs: number }
  | { type: 'heartbeat.ack'; ts: number }
  /** An owner message to run through the agent. Reply with chat.ack, then chat.reply or chat.error. */
  | { type: 'chat.deliver'; message: ChatMessage }
  /** A new upload is waiting. Fetch via GET /api/bridge/files/:id/download, then POST .../ack. */
  | { type: 'file.available'; file: FileMeta }
  | { type: 'error'; message: string };

/** Bridge -> hub. */
export type BridgeToHubMessage =
  | { type: 'hello'; version: string }
  | { type: 'heartbeat'; ts: number }
  | { type: 'event'; event: NewBridgeEvent }
  | { type: 'agent.status'; agent: AgentId; presence: AgentPresence; detail?: string | null }
  /** The owner message reached the agent. */
  | { type: 'chat.ack'; messageId: number }
  /** An agent reply (may be unsolicited, e.g. a proactive note). */
  | { type: 'chat.reply'; agent: AgentId; text: string; replyToId?: number | null }
  /** The agent run failed or timed out for this owner message. */
  | { type: 'chat.error'; messageId: number; error: string };
