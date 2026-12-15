import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentId, Board, InteractionKind, NewBridgeTaskEvent, OfficeState } from '@agent-hq/shared';
import { EVENT_LIMITS } from '@agent-hq/shared';

/** Hermes profile / author name -> agent. `default` is Milo. Anything else (jamal, cli...) is not an agent. */
export function agentFromProfile(name: unknown): AgentId | null {
  if (typeof name !== 'string') return null;
  const n = name.trim().toLowerCase();
  if (n === 'default' || n === 'milo') return 'milo';
  if (n === 'shilo' || n === 'rilo' || n === 'hilo' || n === 'lilo') return n;
  return null;
}

/** One row of the board's task_events, joined with its run and task. */
export interface RawKanbanEvent {
  id: number;
  taskId: string;
  kind: string;
  payload: Record<string, unknown>;
  /** Unix seconds. */
  createdAt: number;
  /** Profile of the run the event belongs to (the actor for claimed/completed/blocked). */
  runProfile: string | null;
  assignee: string | null;
  title: string | null;
  createdBy: string | null;
}

export interface KanbanSnapshot {
  /** Profiles with a live run, and whether that run is a review. */
  running: { profile: string; review: boolean }[];
  /** Assignees of cards sitting in `blocked`. */
  blocked: string[];
}

/** Event kinds the bridge maps. Everything else (heartbeats, spawn noise) is never read. */
export const MAPPED_KINDS = [
  'created',
  'assigned',
  'claimed',
  'review_requested',
  'changes_requested',
  'blocked',
  'completed',
  'commented',
] as const;

export interface KanbanReader {
  readonly board: Board;
  /** Async readers (REST) fetch here once per poll; the sync methods below answer from that fetch. */
  refresh?(after: number | undefined): Promise<void>;
  maxEventId(): number | null;
  eventsAfter(id: number, limit?: number): RawKanbanEvent[] | null;
  snapshot(): KanbanSnapshot | null;
  close(): void;
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Read-only view of one Hermes kanban board DB (~/.hermes/kanban/boards/<board>/kanban.db).
 * Never writes: opened with readOnly + query_only. Returns null while the DB is missing.
 */
export class SqliteKanbanReader implements KanbanReader {
  private db: DatabaseSync | null = null;

  constructor(
    readonly board: Board,
    private readonly path: string,
  ) {}

  static forBoard(hermesHome: string, board: Board): SqliteKanbanReader {
    return new SqliteKanbanReader(board, join(hermesHome, 'kanban', 'boards', board, 'kanban.db'));
  }

  private open(): DatabaseSync | null {
    if (this.db) return this.db;
    if (!existsSync(this.path)) return null;
    const db = new DatabaseSync(this.path, { readOnly: true });
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 2000;');
    this.db = db;
    return db;
  }

  maxEventId(): number | null {
    const db = this.open();
    if (!db) return null;
    const row = db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM task_events').get() as { m: number };
    return Number(row.m);
  }

  eventsAfter(id: number, limit = 500): RawKanbanEvent[] | null {
    const db = this.open();
    if (!db) return null;
    const kinds = MAPPED_KINDS.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT e.id, e.task_id, e.kind, e.payload, e.created_at, r.profile AS run_profile,
                t.assignee, t.title, t.created_by
           FROM task_events e
           LEFT JOIN task_runs r ON r.id = e.run_id
           LEFT JOIN tasks t ON t.id = e.task_id
          WHERE e.id > ? AND e.kind IN (${kinds})
          ORDER BY e.id
          LIMIT ?`,
      )
      .all(id, ...MAPPED_KINDS, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      taskId: String(r.task_id),
      kind: String(r.kind),
      payload: parsePayload(r.payload),
      createdAt: Number(r.created_at),
      runProfile: (r.run_profile as string | null) ?? null,
      assignee: (r.assignee as string | null) ?? null,
      title: (r.title as string | null) ?? null,
      createdBy: (r.created_by as string | null) ?? null,
    }));
  }

  snapshot(): KanbanSnapshot | null {
    const db = this.open();
    if (!db) return null;
    const running = db
      .prepare(
        `SELECT r.profile,
                (SELECT c.payload FROM task_events c WHERE c.run_id = r.id AND c.kind = 'claimed' ORDER BY c.id LIMIT 1) AS claim
           FROM task_runs r
          WHERE r.status = 'running' AND r.ended_at IS NULL`,
      )
      .all() as { profile: string | null; claim: string | null }[];
    const blocked = db.prepare(`SELECT assignee FROM tasks WHERE status = 'blocked' AND assignee IS NOT NULL`).all() as {
      assignee: string;
    }[];
    return {
      running: running
        .filter((r) => r.profile)
        .map((r) => ({ profile: r.profile as string, review: parsePayload(r.claim).source_status === 'review' })),
      blocked: blocked.map((b) => b.assignee),
    };
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}

// ---------------- mapping (pure) ----------------

export interface MappedKanbanEvent {
  tasks: NewBridgeTaskEvent[];
  interactions: { from: AgentId; to: AgentId; kind: InteractionKind }[];
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

function firstLine(v: unknown, max: number = EVENT_LIMITS.summaryMaxChars): string | null {
  const s = str(v);
  if (!s) return null;
  const line = s.split('\n').find((l) => l.trim()) ?? '';
  const flat = line.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Card blocked on Jamal (NEEDS JAMAL convention, or a typed needs_input block). */
export function isNeedsApproval(payload: Record<string, unknown>): boolean {
  return /NEEDS JAMAL/i.test(str(payload.reason) ?? '') || payload.kind === 'needs_input';
}

/**
 * Turn one kanban event into hub task events + office interactions.
 * kingdom-brands: only type, agent(s), board and card id leave the Dell. No title, summary or payload.
 */
export function mapKanbanEvent(board: Board, ev: RawKanbanEvent): MappedKanbanEvent {
  const out: MappedKanbanEvent = { tasks: [], interactions: [] };
  const kb = board === 'kingdom-brands';
  const occurredAt = new Date(ev.createdAt * 1000).toISOString();
  const actor = agentFromProfile(ev.runProfile) ?? agentFromProfile(ev.assignee);
  const task = (
    type: NewBridgeTaskEvent['type'],
    agent: AgentId | null,
    extra: { targetAgent?: AgentId | null; summary?: string | null } = {},
  ): void => {
    const e: NewBridgeTaskEvent = { type, agent, board, taskId: ev.taskId, occurredAt };
    if (extra.targetAgent) e.targetAgent = extra.targetAgent;
    if (!kb) {
      if (ev.title) e.title = ev.title.slice(0, EVENT_LIMITS.titleMaxChars);
      if (extra.summary) e.summary = extra.summary;
    }
    out.tasks.push(e);
  };

  switch (ev.kind) {
    case 'created': {
      const assignee = agentFromProfile(ev.payload.assignee) ?? agentFromProfile(ev.assignee);
      task('task.created', assignee);
      const creator = agentFromProfile(ev.createdBy);
      if (creator && assignee && creator !== assignee) {
        task('handoff', creator, { targetAgent: assignee });
        out.interactions.push({ from: creator, to: assignee, kind: 'handoff' });
      }
      break;
    }
    case 'assigned': {
      const from = agentFromProfile(ev.payload.from);
      const to = agentFromProfile(ev.payload.assignee);
      if (from && to && from !== to) {
        task('handoff', from, { targetAgent: to });
        out.interactions.push({ from, to, kind: 'handoff' });
      }
      break;
    }
    case 'claimed':
      task('started', actor);
      break;
    case 'review_requested': {
      const impl = agentFromProfile(ev.payload.implementer) ?? actor;
      const reviewer = agentFromProfile(ev.payload.reviewer);
      if (reviewer && impl !== reviewer) {
        task('handoff', impl, { targetAgent: reviewer, summary: firstLine(ev.payload.summary) });
        if (impl) out.interactions.push({ from: impl, to: reviewer, kind: 'review' });
      } else {
        // No agent reviewer named: the card waits on a human review.
        task('needs_approval', impl, { summary: firstLine(ev.payload.summary) });
      }
      break;
    }
    case 'changes_requested': {
      const reviewer = agentFromProfile(ev.payload.reviewer) ?? actor;
      const impl = agentFromProfile(ev.payload.implementer);
      task('handoff', reviewer, { targetAgent: impl, summary: firstLine(ev.payload.reason) });
      if (reviewer && impl && reviewer !== impl) out.interactions.push({ from: reviewer, to: impl, kind: 'review' });
      break;
    }
    case 'blocked':
      task(isNeedsApproval(ev.payload) ? 'needs_approval' : 'blocked', actor, { summary: firstLine(ev.payload.reason) });
      break;
    case 'completed':
      task('done', actor, { summary: firstLine(ev.payload.summary) });
      break;
    case 'commented': {
      const author = agentFromProfile(ev.payload.author);
      const owner = agentFromProfile(ev.assignee);
      if (author && owner && author !== owner) out.interactions.push({ from: author, to: owner, kind: 'chat' });
      break;
    }
  }
  return out;
}

/** What each agent does at its desk, from all boards' snapshots. working/reviewing > blocked > idle. */
export function homeStates(snapshots: KanbanSnapshot[]): Map<AgentId, OfficeState> {
  const rank: Record<OfficeState, number> = { working: 3, reviewing: 3, blocked: 2, idle: 0, walking: 0, talking: 0 };
  const out = new Map<AgentId, OfficeState>();
  const bump = (agent: AgentId | null, state: OfficeState) => {
    if (!agent) return;
    const cur = out.get(agent) ?? 'idle';
    // Working beats reviewing on a tie: the desk shows real build work first.
    if (rank[state] > rank[cur] || (state === 'working' && cur === 'reviewing')) out.set(agent, state);
  };
  for (const s of snapshots) {
    for (const r of s.running) bump(agentFromProfile(r.profile), r.review ? 'reviewing' : 'working');
    for (const b of s.blocked) bump(agentFromProfile(b), 'blocked');
  }
  return out;
}
