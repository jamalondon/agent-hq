import { useCallback, useEffect, useState } from 'react';
import type { AgentId, ChatMessage, FileMeta } from '@agent-hq/shared';
import { getChatHistory, listFiles } from '../api';
import { useLive } from './useHq';

/** One row in the chat transcript: a message, or a file an agent dropped in its Outbox. */
export type TranscriptItem = { kind: 'message'; at: string; message: ChatMessage } | { kind: 'file'; at: string; file: FileMeta };

export interface Conversation {
  items: TranscriptItem[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadOlder: () => void;
  /** Put a message we just sent (POST response) in place right away; the WS copy is deduped by id. */
  upsert: (m: ChatMessage) => void;
}

const byTime = (a: TranscriptItem, b: TranscriptItem): number =>
  a.at === b.at ? (a.kind === 'message' && b.kind === 'message' ? a.message.id - b.message.id : 0) : a.at < b.at ? -1 : 1;

function upsertMessage(items: TranscriptItem[], m: ChatMessage): TranscriptItem[] {
  const i = items.findIndex((x) => x.kind === 'message' && x.message.id === m.id);
  if (i >= 0) {
    const next = items.slice();
    next[i] = { kind: 'message', at: m.createdAt, message: m };
    return next;
  }
  return [...items, { kind: 'message' as const, at: m.createdAt, message: m }].sort(byTime);
}

/** Pure filter, exported for tests: does a live message belong to this view? */
export function belongs(m: ChatMessage, agent: AgentId, taskId: string | null): boolean {
  if (m.agent !== agent) return false;
  return taskId ? m.topic?.taskId === taskId : true;
}

/**
 * The transcript with one agent, optionally narrowed to one kanban card (focus mode).
 * History comes over REST; new and updated messages arrive on the owner socket.
 * Unfocused, the agent's outbound files are mixed in so downloads sit in the conversation.
 */
export function useConversation(agent: AgentId, taskId: string | null): Conversation {
  const live = useLive();
  const [items, setItems] = useState<TranscriptItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setItems([]);
    setLoading(true);
    setError(null);
    setHasMore(false);
    Promise.all([
      getChatHistory(agent, { taskId: taskId ?? undefined }),
      taskId ? Promise.resolve({ files: [] as FileMeta[] }) : listFiles({ direction: 'out', agent, limit: 20 }).catch(() => ({ files: [] as FileMeta[] })),
    ])
      .then(([hist, files]) => {
        if (cancelled) return;
        const rows: TranscriptItem[] = [
          ...hist.messages.map((m) => ({ kind: 'message' as const, at: m.createdAt, message: m })),
          // Only files inside the loaded message window, so older files don't pile up at the top.
          ...files.files
            .filter((f) => !hist.hasMore || !hist.messages[0] || f.createdAt >= hist.messages[0].createdAt)
            .map((f) => ({ kind: 'file' as const, at: f.createdAt, file: f })),
        ];
        setItems((prev) => {
          // Keep anything the socket delivered while we were loading.
          let merged = rows.sort(byTime);
          for (const x of prev) if (x.kind === 'message') merged = upsertMessage(merged, x.message);
          return merged;
        });
        setHasMore(hist.hasMore);
      })
      .catch(() => !cancelled && setError('Couldn’t load the conversation.'))
      .finally(() => !cancelled && setLoading(false));
    const off = live.onMessage((msg) => {
      if ((msg.type === 'chat.message' || msg.type === 'chat.updated') && belongs(msg.message, agent, taskId)) {
        setItems((prev) => upsertMessage(prev, msg.message));
      } else if (!taskId && msg.type === 'file.new' && msg.file.direction === 'out' && msg.file.agent === agent) {
        setItems((prev) => (prev.some((x) => x.kind === 'file' && x.file.id === msg.file.id) ? prev : [...prev, { kind: 'file' as const, at: msg.file.createdAt, file: msg.file }].sort(byTime)));
      }
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [agent, taskId, live]);

  const loadOlder = useCallback(() => {
    const oldest = items.find((x): x is Extract<TranscriptItem, { kind: 'message' }> => x.kind === 'message');
    if (!oldest) return;
    void getChatHistory(agent, { taskId: taskId ?? undefined, before: oldest.message.id })
      .then((hist) => {
        setItems((prev) => {
          let merged = prev;
          for (const m of hist.messages) merged = upsertMessage(merged, m);
          return merged;
        });
        setHasMore(hist.hasMore);
      })
      .catch(() => setError('Couldn’t load older messages.'));
  }, [agent, taskId, items]);

  const upsert = useCallback((m: ChatMessage) => {
    if (belongs(m, agent, taskId)) setItems((prev) => upsertMessage(prev, m));
  }, [agent, taskId]);

  return { items, loading, error, hasMore, loadOlder, upsert };
}
