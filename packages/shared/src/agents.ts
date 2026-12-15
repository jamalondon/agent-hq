/** The five Agent HQ agents. `milo` is the Hermes `default` profile. */
export const AGENT_IDS = ['milo', 'shilo', 'rilo', 'hilo', 'lilo'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const AGENT_NAMES: Record<AgentId, string> = {
  milo: 'Milo',
  shilo: 'Shilo',
  rilo: 'Rilo',
  hilo: 'Hilo',
  lilo: 'Lilo',
};

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && (AGENT_IDS as readonly string[]).includes(value);
}

/** online = idle and reachable, busy = working (e.g. answering a chat), offline = bridge/agent down. */
export const AGENT_PRESENCES = ['online', 'busy', 'offline'] as const;
export type AgentPresence = (typeof AGENT_PRESENCES)[number];

export interface AgentStatus {
  agent: AgentId;
  presence: AgentPresence;
  /** Short, human-readable detail ("answering chat"). Max 140 chars. Null when none. */
  detail: string | null;
  /** ISO 8601 timestamp of the last status change. */
  updatedAt: string;
}
