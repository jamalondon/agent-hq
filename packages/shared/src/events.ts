import type { AgentId } from './agents.js';
import type { BridgeAgentInteractionEvent, BridgeAgentStateEvent } from './office.js';

/** Every event type the hub records. */
export const EVENT_TYPES = [
  'task.created',
  'handoff',
  'started',
  'blocked',
  'needs_approval',
  'done',
  'fallback_used',
  'chat.message',
  'file.shared',
  'agent.status',
  'agent.state',
  'agent.interaction',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Kanban/task event types the bridge may send (shape: NewBridgeEvent). */
export const BRIDGE_TASK_EVENT_TYPES = [
  'task.created',
  'handoff',
  'started',
  'blocked',
  'needs_approval',
  'done',
  'fallback_used',
] as const satisfies readonly EventType[];

/** Office-scene event types the bridge may send (shapes in office.ts). Never carry task details. */
export const OFFICE_EVENT_TYPES = ['agent.state', 'agent.interaction'] as const satisfies readonly EventType[];

/** Every event type the bridge may send up. chat.message, file.shared, agent.status come from the hub itself. */
export const BRIDGE_EVENT_TYPES = [...BRIDGE_TASK_EVENT_TYPES, ...OFFICE_EVENT_TYPES] as const;
export type BridgeEventType = (typeof BRIDGE_EVENT_TYPES)[number];
export type BridgeTaskEventType = (typeof BRIDGE_TASK_EVENT_TYPES)[number];

export function isEventType(value: unknown): value is EventType {
  return typeof value === 'string' && (EVENT_TYPES as readonly string[]).includes(value);
}

/** Kanban boards on the Dell. kingdom-brands events never carry titles (hub strips them too). */
export const BOARDS = ['personal', 'kingdom-brands'] as const;
export type Board = (typeof BOARDS)[number];

export const EVENT_LIMITS = {
  titleMaxChars: 200,
  summaryMaxChars: 280,
  taskIdMaxChars: 64,
  payloadMaxBytes: 4096,
} as const;

/** A stored event, as returned by REST and pushed over the owner WebSocket. */
export interface HqEvent {
  /** Monotonic integer id. Newer events have larger ids. */
  id: number;
  type: EventType;
  /** The acting agent, or null when the actor is Jamal / the hub. */
  agent: AgentId | null;
  /** Receiving agent for `handoff` (and the target of a chat/file when relevant). */
  targetAgent: AgentId | null;
  board: Board | null;
  /** Kanban card id (e.g. "t_6bc4b389"). */
  taskId: string | null;
  /** Card title. Always null for board = kingdom-brands. */
  title: string | null;
  /** One short log line for the feed. */
  summary: string | null;
  /** Small type-specific JSON (<= 4 KB). See docs/api-contract.md for known keys. */
  payload: Record<string, unknown>;
  source: 'bridge' | 'hub';
  /** ISO 8601. */
  createdAt: string;
}

/** What the bridge sends inside a `{ type: "event" }` WS message: a task event or an office event. */
export type NewBridgeEvent = NewBridgeTaskEvent | BridgeAgentStateEvent | BridgeAgentInteractionEvent;

export interface NewBridgeTaskEvent {
  type: BridgeTaskEventType;
  agent: AgentId | null;
  targetAgent?: AgentId | null;
  board?: Board | null;
  taskId?: string | null;
  title?: string | null;
  summary?: string | null;
  payload?: Record<string, unknown>;
  /** Optional ISO time the change happened on the Dell. Defaults to receive time. */
  occurredAt?: string;
}

/** Known payload keys (all optional; the hub does not require them). */
export interface FallbackUsedPayload {
  /** e.g. "google-cloud" | "it-anthropic" */
  pool?: string;
  model?: string;
  costUsd?: number;
}
export interface ChatMessageEventPayload {
  messageId: number;
  role: 'owner' | 'agent';
}
export interface FileSharedEventPayload {
  fileId: string;
  direction: 'in' | 'out';
  size: number;
}
export interface AgentStatusEventPayload {
  presence: 'online' | 'busy' | 'offline';
}
