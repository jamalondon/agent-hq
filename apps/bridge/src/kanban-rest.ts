import type { Board } from '@agent-hq/shared';
import WebSocket from 'ws';
import { MAPPED_KINDS, type KanbanReader, type KanbanSnapshot, type RawKanbanEvent } from './kanban.js';

interface BoardTask {
  id: string;
  title: string | null;
  assignee: string | null;
  created_by: string | null;
  status: string;
  current_run_id: number | null;
}

interface WireEvent {
  id: number;
  task_id: string;
  run_id: number | null;
  kind: string;
  payload: unknown;
  created_at: number;
}

const MAPPED = new Set<string>(MAPPED_KINDS);

function payloadObject(p: unknown): Record<string, unknown> {
  if (typeof p === 'string') {
    try {
      p = JSON.parse(p) as unknown;
    } catch {
      return {};
    }
  }
  return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
}

/**
 * Kanban through a running `hermes serve` (opt-in: KANBAN_SOURCE=rest). Read-only, fixed GET routes only:
 *   GET /api/plugins/kanban/board, /runs/{id}, /tasks/{id}   and the WS /api/plugins/kanban/events?since=
 * `refresh()` does the I/O once per poll; the sync KanbanReader methods then answer from what it fetched,
 * so the bridge loop is the same as for SQLite.
 */
export class RestKanbanReader implements KanbanReader {
  private tasks = new Map<string, BoardTask>();
  private latest: number | null = null;
  private events: RawKanbanEvent[] = [];
  private readonly runProfiles = new Map<number, string | null>();
  private readonly reviewRuns = new Map<number, boolean>();

  constructor(
    readonly board: Board,
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly eventWaitMs = 1_500,
  ) {}

  private async get<T>(path: string): Promise<T> {
    const sep = path.includes('?') ? '&' : '?';
    const res = await this.fetchImpl(`${this.baseUrl}/api/plugins/kanban${path}${sep}board=${encodeURIComponent(this.board)}`, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`hermes serve ${res.status} on ${path.split('?')[0]}`);
    return (await res.json()) as T;
  }

  /** Fetch the board, and (with a cursor) the events after it. Throws on any transport/HTTP error. */
  async refresh(after: number | undefined): Promise<void> {
    const b = await this.get<{ columns: { tasks: BoardTask[] }[]; latest_event_id: number }>('/board');
    this.tasks = new Map(b.columns.flatMap((c) => c.tasks).map((t) => [t.id, t]));
    this.latest = Number(b.latest_event_id);
    this.events = [];
    const fresh = after !== undefined && after < this.latest ? await this.eventsSince(after) : [];
    for (const e of fresh) {
      const mapped = MAPPED.has(e.kind);
      const t = this.tasks.get(e.task_id);
      // Unmapped kinds (heartbeats...) still pass through so the cursor moves past them; they map to nothing.
      this.events.push({
        id: Number(e.id),
        taskId: String(e.task_id),
        kind: String(e.kind),
        payload: mapped ? payloadObject(e.payload) : {},
        createdAt: Number(e.created_at),
        runProfile: mapped && e.run_id !== null ? await this.runProfile(e.run_id) : null,
        assignee: t?.assignee ?? null,
        title: t?.title ?? null,
        createdBy: t?.created_by ?? null,
      });
    }
    for (const t of this.tasks.values()) {
      if (t.status === 'running' && t.current_run_id !== null) {
        await this.runProfile(t.current_run_id);
        await this.isReviewRun(t.id, t.current_run_id);
      }
    }
  }

  /** One batch from the dashboard's event stream: connect with since=<cursor>, take the first message, close. */
  private eventsSince(after: number): Promise<WireEvent[]> {
    const u = new URL(`${this.baseUrl}/api/plugins/kanban/events`);
    u.searchParams.set('board', this.board);
    u.searchParams.set('since', String(after));
    u.searchParams.set('token', this.token);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(u, { headers: { Origin: this.baseUrl } });
      const done = (fn: () => void) => {
        clearTimeout(timer);
        ws.removeAllListeners();
        ws.on('error', () => {});
        ws.terminate();
        fn();
      };
      const timer = setTimeout(() => done(() => resolve([])), this.eventWaitMs);
      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(String(data)) as { events?: WireEvent[] };
          done(() => resolve(Array.isArray(msg.events) ? msg.events : []));
        } catch {
          done(() => reject(new Error('hermes serve: bad event frame')));
        }
      });
      ws.on('unexpected-response', (_req, res) => done(() => reject(new Error(`hermes serve ${res.statusCode} on /events`))));
      ws.on('close', (code) => done(() => reject(new Error(`hermes serve closed /events (${code})`))));
      ws.on('error', () => done(() => reject(new Error('hermes serve: /events connection failed'))));
    });
  }

  private async runProfile(runId: number): Promise<string | null> {
    if (!this.runProfiles.has(runId)) {
      const r = await this.get<{ run: { profile: string | null } }>(`/runs/${runId}`);
      this.runProfiles.set(runId, r.run.profile ?? null);
    }
    return this.runProfiles.get(runId) ?? null;
  }

  /** Same rule as SQLite: a run is a review when its `claimed` event says it came from the review column. */
  private async isReviewRun(taskId: string, runId: number): Promise<void> {
    if (this.reviewRuns.has(runId)) return;
    const t = await this.get<{ events: WireEvent[] }>(`/tasks/${encodeURIComponent(taskId)}`);
    const claim = t.events.find((e) => e.kind === 'claimed' && e.run_id === runId);
    this.reviewRuns.set(runId, payloadObject(claim?.payload).source_status === 'review');
  }

  maxEventId(): number | null {
    return this.latest;
  }

  eventsAfter(id: number, limit = 500): RawKanbanEvent[] | null {
    if (this.latest === null) return null;
    return this.events.filter((e) => e.id > id).slice(0, limit);
  }

  snapshot(): KanbanSnapshot | null {
    if (this.latest === null) return null;
    const running: KanbanSnapshot['running'] = [];
    const blocked: string[] = [];
    for (const t of this.tasks.values()) {
      if (t.status === 'running' && t.current_run_id !== null) {
        const profile = this.runProfiles.get(t.current_run_id);
        if (profile) running.push({ profile, review: this.reviewRuns.get(t.current_run_id) ?? false });
      }
      if (t.status === 'blocked' && t.assignee) blocked.push(t.assignee);
    }
    return { running, blocked };
  }

  close(): void {
    this.events = [];
  }
}
