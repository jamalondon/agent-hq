import {
  AGENT_IDS,
  isAgentId,
  OFFICE_SPOTS,
  OFFICE_STATES,
  type AgentId,
  type AgentStatus,
  type HqEvent,
  type OfficeAgent,
  type OfficeSpot,
  type OfficeState,
  type OwnerServerMessage,
} from '@agent-hq/shared';

/** Everything the office scene + header need, rebuilt from `hello` and kept fresh by live messages. */
export interface OfficeModel {
  /** False until the first `hello` (or GET /api/hq/office) arrives. */
  loaded: boolean;
  bridgeConnected: boolean;
  agents: Record<AgentId, OfficeAgent>;
  status: Record<AgentId, AgentStatus | null>;
}

function defaultAgent(agent: AgentId): OfficeAgent {
  return { agent, presence: 'offline', state: 'idle', at: 'desk', withAgent: null, since: new Date(0).toISOString() };
}

export function emptyOfficeModel(): OfficeModel {
  const agents = {} as Record<AgentId, OfficeAgent>;
  const status = {} as Record<AgentId, AgentStatus | null>;
  for (const id of AGENT_IDS) {
    agents[id] = defaultAgent(id);
    status[id] = null;
  }
  return { loaded: false, bridgeConnected: false, agents, status };
}

/** Replace the scene with a snapshot (WS hello or GET /api/hq/office). */
export function applySnapshot(model: OfficeModel, bridgeConnected: boolean, office: OfficeAgent[], statuses: AgentStatus[] = []): OfficeModel {
  const agents = { ...model.agents };
  const status = { ...model.status };
  for (const a of office) if (isAgentId(a.agent)) agents[a.agent] = { ...a };
  for (const s of statuses) {
    if (!isAgentId(s.agent)) continue;
    status[s.agent] = s;
    agents[s.agent] = { ...agents[s.agent], presence: s.presence };
  }
  return { loaded: true, bridgeConnected, agents, status };
}

const isOfficeState = (v: unknown): v is OfficeState => typeof v === 'string' && (OFFICE_STATES as readonly string[]).includes(v);
const isOfficeSpot = (v: unknown): v is OfficeSpot => typeof v === 'string' && (OFFICE_SPOTS as readonly string[]).includes(v);

/** Apply one `agent.state` event. `at: null` means "stay where you are". Unknown values are ignored. */
export function applyAgentStateEvent(model: OfficeModel, event: HqEvent): OfficeModel {
  if (event.type !== 'agent.state' || !event.agent || !isAgentId(event.agent)) return model;
  const { state, at } = event.payload as { state?: unknown; at?: unknown };
  if (!isOfficeState(state)) return model;
  const prev = model.agents[event.agent];
  let nextAt = prev.at;
  let withAgent = prev.withAgent;
  if (isOfficeSpot(at)) {
    if (at === 'other-agent') {
      // Needs a valid, different target agent; otherwise keep the old spot.
      if (event.targetAgent && isAgentId(event.targetAgent) && event.targetAgent !== event.agent) {
        nextAt = at;
        withAgent = event.targetAgent;
      }
    } else {
      nextAt = at;
      withAgent = null;
    }
  }
  return {
    ...model,
    agents: { ...model.agents, [event.agent]: { ...prev, state, at: nextAt, withAgent, since: event.createdAt } },
  };
}

function setPresence(model: OfficeModel, s: AgentStatus): OfficeModel {
  if (!isAgentId(s.agent)) return model;
  return {
    ...model,
    status: { ...model.status, [s.agent]: s },
    agents: { ...model.agents, [s.agent]: { ...model.agents[s.agent], presence: s.presence } },
  };
}

/** Reducer for owner WebSocket messages. Returns the same object when nothing changed. */
export function applyServerMessage(model: OfficeModel, msg: OwnerServerMessage): OfficeModel {
  switch (msg.type) {
    case 'hello':
      return applySnapshot(model, msg.bridgeConnected, msg.office, msg.agents);
    case 'event':
      return applyAgentStateEvent(model, msg.event);
    case 'agent.status':
      return setPresence(model, msg.status);
    case 'bridge.status': {
      if (msg.connected) return { ...model, bridgeConnected: true };
      // Hub marks everyone offline when the bridge drops; mirror it immediately.
      let next: OfficeModel = { ...model, bridgeConnected: false };
      for (const id of AGENT_IDS) {
        const prev = next.status[id];
        next = setPresence(next, { agent: id, presence: 'offline', detail: prev?.detail ?? null, updatedAt: new Date().toISOString() });
      }
      return next;
    }
    default:
      return model;
  }
}
