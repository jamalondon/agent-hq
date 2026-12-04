import type { AgentId } from './agents.js';

/**
 * v2 (not exposed yet): the cleaned-up event a Family/Friends guest may see.
 * Built on the server from an HqEvent; never contains titles, bodies, file names,
 * chat text, task ids, boards or any Kingdom Brands data.
 */
export const GUEST_STATES = [
  'working',
  'idle',
  'blocked',
  'waiting',
  'handoff',
  'talking',
  'walking',
  'reviewing',
  'resting',
  'offline',
] as const;
export type GuestState = (typeof GUEST_STATES)[number];

export interface GuestEvent {
  agent: AgentId;
  state: GuestState;
  /** Generic label only, e.g. "coding", "handing off a task". */
  label: string;
  /** Handoffs / interactions / visiting a desk: the other agent. */
  toAgent: AgentId | null;
  /** ISO 8601. */
  at: string;
}
