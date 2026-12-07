import { AGENT_NAMES, isAgentId, type AgentId, type EventType, type HqEvent } from '@agent-hq/shared';

const name = (a: AgentId | null): string => (a && isAgentId(a) ? AGENT_NAMES[a] : 'Jamal');

function quoted(e: HqEvent): string {
  if (e.title) return `“${e.title}”`;
  return e.board === 'kingdom-brands' ? 'a Kingdom Brands card' : 'a card';
}

/** One readable line per event for the activity feed. Owner-only: may include task titles. */
export function describeEvent(e: HqEvent): string {
  const who = name(e.agent);
  const p = e.payload ?? {};
  switch (e.type) {
    case 'task.created':
      return `New card for ${who}: ${quoted(e)}`;
    case 'handoff':
      return `${who} handed ${quoted(e)} to ${name(e.targetAgent)}`;
    case 'started':
      return `${who} started ${quoted(e)}`;
    case 'blocked':
      return `${who} is blocked on ${quoted(e)}`;
    case 'needs_approval':
      return `${who} needs your approval: ${quoted(e)}`;
    case 'done':
      return `${who} finished ${quoted(e)}`;
    case 'fallback_used': {
      const bits = [p.pool, p.model].filter((v) => typeof v === 'string').join(' / ');
      const cost = typeof p.costUsd === 'number' ? ` ($${p.costUsd.toFixed(2)})` : '';
      return `${who} used a fallback model${bits ? `: ${bits}` : ''}${cost}`;
    }
    case 'chat.message':
      return p.role === 'agent' ? `${who} replied in chat` : `You messaged ${who}`;
    case 'file.shared':
      return p.direction === 'out' ? `${who} shared a file: ${e.title ?? 'file'}` : `You shared ${e.title ?? 'a file'}${e.agent ? ` with ${who}` : ''}`;
    case 'agent.status':
      return `${who} is ${typeof p.presence === 'string' ? p.presence : 'updated'}`;
    case 'agent.state': {
      const state = typeof p.state === 'string' ? p.state : 'moving';
      if (p.at === 'other-agent' && e.targetAgent) return `${who} is ${state} at ${name(e.targetAgent)}'s desk`;
      if (p.at === 'meeting') return `${who} is ${state} at the meeting table`;
      return `${who} is ${state}`;
    }
    case 'agent.interaction': {
      const kind = typeof p.kind === 'string' ? p.kind : 'chat';
      const verb = kind === 'handoff' ? 'hands work to' : kind === 'review' ? 'reviews with' : 'chats with';
      return `${who} ${verb} ${name(e.targetAgent)}`;
    }
    default:
      return e.summary ?? e.type;
  }
}

export const ALERT_TYPES: readonly EventType[] = ['blocked', 'needs_approval'];
export const OFFICE_MOTION_TYPES: readonly EventType[] = ['agent.state', 'agent.interaction', 'agent.status'];

export function isAlert(e: HqEvent): boolean {
  return ALERT_TYPES.includes(e.type);
}

export const TYPE_LABELS: Record<EventType, string> = {
  'task.created': 'Card created',
  handoff: 'Handoff',
  started: 'Started',
  blocked: 'Blocked',
  needs_approval: 'Needs approval',
  done: 'Done',
  fallback_used: 'Fallback model',
  'chat.message': 'Chat',
  'file.shared': 'File',
  'agent.status': 'Presence',
  'agent.state': 'Office move',
  'agent.interaction': 'Office interaction',
};

/** Short label for the focus bar. */
export function describeEventType(t: EventType): string {
  if (t === 'blocked') return 'Blocked';
  if (t === 'needs_approval') return 'Needs approval';
  return TYPE_LABELS[t];
}
