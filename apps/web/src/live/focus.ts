import { isAgentId, type AgentId, type Board, type ChatTopic, type EventType, type HqEvent } from '@agent-hq/shared';
import { isAlert } from './eventText';

/** The card Jamal clicked in the activity feed; the chat dock narrows to it. */
export interface Focus {
  taskId: string;
  board: Board | null;
  title: string | null;
  /** The agent the item was about (null = a card event with no agent). */
  agent: AgentId | null;
  /** The clicked event, so the dock can show what needed him. */
  eventId: number;
  type: EventType;
  summary: string | null;
  /** blocked / needs_approval. */
  alert: boolean;
}

/** Only card events can be focused (chat about "a card" needs a card id). */
export function focusFromEvent(e: HqEvent): Focus | null {
  if (!e.taskId) return null;
  return {
    taskId: e.taskId,
    board: e.board,
    title: e.title,
    agent: e.agent && isAgentId(e.agent) ? e.agent : null,
    eventId: e.id,
    type: e.type,
    summary: e.summary,
    alert: isAlert(e),
  };
}

export function topicOf(f: Focus): ChatTopic {
  return { taskId: f.taskId, board: f.board, title: f.title };
}
