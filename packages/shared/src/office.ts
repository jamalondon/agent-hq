import type { AgentId, AgentPresence } from './agents.js';

/**
 * v1 office scene (pixel-art): what each agent is visibly doing and where.
 * Driven by REAL events from the bridge: `agent.state` and `agent.interaction`.
 * Guest-safe by construction: these events never carry task titles, bodies, ids or boards.
 */
export const OFFICE_STATES = ['idle', 'working', 'walking', 'talking', 'reviewing', 'blocked'] as const;
export type OfficeState = (typeof OFFICE_STATES)[number];

/** Where the agent is. `other-agent` = standing at another agent's desk (see `withAgent`). */
export const OFFICE_SPOTS = ['desk', 'meeting', 'other-agent'] as const;
export type OfficeSpot = (typeof OFFICE_SPOTS)[number];

export const INTERACTION_KINDS = ['handoff', 'review', 'chat'] as const;
export type InteractionKind = (typeof INTERACTION_KINDS)[number];

/** HqEvent.payload for type `agent.state` (agent = HqEvent.agent, withAgent = HqEvent.targetAgent). */
export interface AgentStatePayload {
  state: OfficeState;
  at: OfficeSpot | null;
}

/** HqEvent.payload for type `agent.interaction` (from = HqEvent.agent, to = HqEvent.targetAgent). */
export interface AgentInteractionPayload {
  kind: InteractionKind;
}

/** Bridge -> hub, inside `{ type: "event", event }`. */
export interface BridgeAgentStateEvent {
  type: 'agent.state';
  agent: AgentId;
  state: OfficeState;
  at?: OfficeSpot | null;
  /** Required when at = "other-agent": whose desk. */
  withAgent?: AgentId | null;
  occurredAt?: string;
}

/** Bridge -> hub, inside `{ type: "event", event }`. from !== to. */
export interface BridgeAgentInteractionEvent {
  type: 'agent.interaction';
  from: AgentId;
  to: AgentId;
  kind: InteractionKind;
  occurredAt?: string;
}

/** One agent in the office snapshot. */
export interface OfficeAgent {
  agent: AgentId;
  presence: AgentPresence;
  state: OfficeState;
  at: OfficeSpot;
  withAgent: AgentId | null;
  /** ISO 8601: when this state started. */
  since: string;
}

/** GET /api/hq/office: initial scene; then apply live `event` messages from /ws. */
export interface OfficeResponse {
  bridgeConnected: boolean;
  agents: OfficeAgent[];
}
