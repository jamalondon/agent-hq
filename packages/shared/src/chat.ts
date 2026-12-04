import type { AgentId } from './agents.js';

export type ChatRole = 'owner' | 'agent';

/**
 * Owner messages move pending -> sent (pushed to bridge) -> delivered (bridge acked)
 * or -> failed (bridge reported an error; see `error`). Agent replies are always `delivered`.
 * Pending messages are flushed to the bridge automatically when it reconnects.
 */
export type ChatStatus = 'pending' | 'sent' | 'delivered' | 'failed';

export const CHAT_LIMITS = {
  ownerTextMaxChars: 8000,
  agentTextMaxChars: 32000,
  historyDefaultLimit: 50,
  historyMaxLimit: 200,
} as const;

export interface ChatMessage {
  /** Monotonic integer id across all conversations. */
  id: number;
  /** Conversation key: exactly one conversation per agent. */
  agent: AgentId;
  role: ChatRole;
  text: string;
  status: ChatStatus;
  /** Set when status = failed. */
  error: string | null;
  /** For agent replies: the owner message being answered, when the bridge knows it. */
  replyToId: number | null;
  /** ISO 8601. */
  createdAt: string;
}

export interface ConversationSummary {
  agent: AgentId;
  lastMessage: ChatMessage | null;
}
