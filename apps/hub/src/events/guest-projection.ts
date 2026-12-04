import {
  AGENT_IDS,
  isAgentId,
  type AgentId,
  type GuestEvent,
  type GuestState,
  type HqEvent,
  type InteractionKind,
  type OfficeState,
} from '@agent-hq/shared';

/**
 * v2 guest view: turn an owner event into the only thing a Family/Friends guest may see.
 *
 * Allow-list design: the output is built from scratch from (agent, a fixed state, a fixed
 * label, handoff target, time). Nothing from title, summary, payload, taskId, board, chat
 * text or file names is ever copied, so new fields on HqEvent can't leak by accident.
 * Returns null when there is nothing safe to show.
 */
const BY_TYPE: Record<
  Exclude<HqEvent['type'], 'agent.status' | 'agent.state' | 'agent.interaction'>,
  { state: GuestState; label: string }
> = {
  'task.created': { state: 'working', label: 'picking up a task' },
  handoff: { state: 'handoff', label: 'handing off a task' },
  started: { state: 'working', label: 'working' },
  blocked: { state: 'blocked', label: 'stuck on something' },
  needs_approval: { state: 'waiting', label: 'waiting for Jamal' },
  done: { state: 'idle', label: 'finished a task' },
  fallback_used: { state: 'resting', label: 'taking a breather' },
  'chat.message': { state: 'talking', label: 'chatting' },
  'file.shared': { state: 'working', label: 'handling a file' },
};

const BY_PRESENCE: Record<string, { state: GuestState; label: string }> = {
  online: { state: 'idle', label: 'at the desk' },
  busy: { state: 'working', label: 'busy' },
  offline: { state: 'offline', label: 'away' },
};

const BY_OFFICE_STATE: Record<OfficeState, { state: GuestState; label: string }> = {
  idle: { state: 'idle', label: 'hanging out' },
  working: { state: 'working', label: 'working' },
  walking: { state: 'walking', label: 'walking around' },
  talking: { state: 'talking', label: 'talking' },
  reviewing: { state: 'reviewing', label: 'reviewing work' },
  blocked: { state: 'blocked', label: 'stuck on something' },
};

const BY_INTERACTION: Record<InteractionKind, { state: GuestState; label: string }> = {
  handoff: { state: 'handoff', label: 'handing off a task' },
  review: { state: 'reviewing', label: "reviewing a teammate's work" },
  chat: { state: 'talking', label: 'chatting with a teammate' },
};

function lookup<K extends string>(table: Record<K, { state: GuestState; label: string }>, key: unknown) {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key as K] : undefined;
}

function sameAgent(value: unknown): AgentId | null {
  return isAgentId(value) ? AGENT_IDS[AGENT_IDS.indexOf(value)]! : null;
}

export function projectForGuest(event: HqEvent): GuestEvent | null {
  const agent = sameAgent(event.agent);
  if (!agent) return null;
  const payload = (event.payload ?? {}) as Record<string, unknown>;

  let mapped: { state: GuestState; label: string } | undefined;
  let toAgent: AgentId | null = null;
  switch (event.type) {
    case 'agent.status':
      mapped = lookup(BY_PRESENCE, payload.presence);
      break;
    case 'agent.state':
      mapped = lookup(BY_OFFICE_STATE, payload.state);
      toAgent = payload.at === 'other-agent' ? sameAgent(event.targetAgent) : null;
      break;
    case 'agent.interaction':
      mapped = lookup(BY_INTERACTION, payload.kind);
      toAgent = sameAgent(event.targetAgent);
      if (!toAgent) return null;
      break;
    default:
      mapped = lookup(BY_TYPE, event.type);
      toAgent = event.type === 'handoff' ? sameAgent(event.targetAgent) : null;
  }
  if (!mapped) return null;
  const at = new Date(event.createdAt);

  return {
    agent,
    state: mapped.state,
    label: mapped.label,
    toAgent,
    at: Number.isNaN(at.getTime()) ? new Date(0).toISOString() : at.toISOString(),
  };
}
