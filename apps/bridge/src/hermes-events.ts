import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { AgentId } from '@agent-hq/shared';
import { profileBase } from './chat.js';
import { AGENT_PROFILES } from './config.js';
import { realTimers, type Timers } from './office.js';

/**
 * Tails a JSONL file (the hq-observer plugin's hermes-events.jsonl).
 * Starts at the current end, so a restart never replays old lines. Truncation (size shrank) and
 * rotation (new inode) restart from offset 0 of the new content. A trailing partial line waits for its newline.
 */
export class JsonlTailer {
  /** null = never looked; 0 = file was missing (a file that appears later is read from its start). */
  private ino: number | null = null;
  private offset = 0;
  private partial = '';
  private decoder = new StringDecoder('utf8');

  constructor(
    private readonly path: string,
    private readonly maxBytes = 1 << 20,
  ) {}

  /** Complete new lines since the last call. */
  read(): string[] {
    let st;
    try {
      st = statSync(this.path);
    } catch {
      if (this.ino === null) this.ino = 0;
      return [];
    }
    if (this.ino === null) {
      this.ino = st.ino;
      this.offset = st.size;
      return [];
    }
    if (st.ino !== this.ino || st.size < this.offset) {
      this.ino = st.ino;
      this.offset = 0;
      this.partial = '';
      this.decoder = new StringDecoder('utf8');
    }
    if (st.size === this.offset) return [];
    const buf = Buffer.alloc(Math.min(st.size - this.offset, this.maxBytes));
    const fd = openSync(this.path, 'r');
    let n: number;
    try {
      n = readSync(fd, buf, 0, buf.length, this.offset);
    } finally {
      closeSync(fd);
    }
    this.offset += n;
    const lines = (this.partial + this.decoder.write(buf.subarray(0, n))).split('\n');
    this.partial = lines.pop() ?? '';
    return lines.filter((l) => l.trim());
  }
}

export interface HermesActivityEvent {
  sessionId: string;
  /** pre_* hook = the agent is thinking or running a tool; post_* = that step ended. */
  busy: boolean;
  /** Tool name on pre_tool_call (plain identifiers only), else null. */
  tool: string | null;
}

const HOOKS = new Set(['pre_llm_call', 'post_llm_call', 'pre_tool_call', 'post_tool_call']);
const TOOL_NAME = /^[\w.:-]{1,40}$/;

/** One hq-observer line -> session + busy flag + tool name. Nothing else (no content) is read. */
export function parseHermesEvent(line: string): HermesActivityEvent | null {
  let ev: { hook?: unknown; session_id?: unknown; tool_name?: unknown };
  try {
    ev = JSON.parse(line) as typeof ev;
  } catch {
    return null;
  }
  if (typeof ev.hook !== 'string' || !HOOKS.has(ev.hook)) return null;
  if (typeof ev.session_id !== 'string' || !ev.session_id) return null;
  const tool = ev.hook === 'pre_tool_call' && typeof ev.tool_name === 'string' && TOOL_NAME.test(ev.tool_name) ? ev.tool_name : null;
  return { sessionId: ev.session_id, busy: ev.hook.startsWith('pre_'), tool };
}

/**
 * session id -> agent, by asking each profile's session store on the API server (`GET /api/sessions/{id}`:
 * 200 = that profile owns it, 404 = not there). Only status codes are used; bodies are never read.
 * Hits are cached for good; misses for `missTtlMs` (a brand-new session may not be stored yet).
 * Transport/auth errors throw and are not cached.
 */
export class SessionResolver {
  private readonly cache = new Map<string, { agent: AgentId | null; at: number }>();

  constructor(
    private readonly apiUrl: string,
    private readonly keys: Partial<Record<AgentId, string>>,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly missTtlMs = 60_000,
    private readonly maxEntries = 2_000,
  ) {}

  async resolve(sessionId: string): Promise<AgentId | null> {
    const hit = this.cache.get(sessionId);
    if (hit && (hit.agent || this.now() - hit.at < this.missTtlMs)) return hit.agent;
    const agent = await this.lookup(sessionId);
    this.cache.delete(sessionId);
    const oldest = this.cache.keys().next();
    if (this.cache.size >= this.maxEntries && !oldest.done) this.cache.delete(oldest.value);
    this.cache.set(sessionId, { agent, at: this.now() });
    return agent;
  }

  private async lookup(sessionId: string): Promise<AgentId | null> {
    for (const [agent, key] of Object.entries(this.keys) as [AgentId, string][]) {
      const res = await this.fetchImpl(`${profileBase(this.apiUrl, AGENT_PROFILES[agent])}/api/sessions/${encodeURIComponent(sessionId)}`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(5_000),
      });
      await res.body?.cancel();
      if (res.ok) return agent;
      if (res.status !== 404) throw new Error(`hermes api ${res.status} resolving a session for ${agent}`);
    }
    return null;
  }
}

/**
 * Which agents are busy in Hermes right now. A pre_* event marks the agent busy; a post_* event lets it go idle
 * after `idleAfterMs` unless another pre_* arrives first (tool -> llm -> tool chains don't flicker).
 * A busy agent with no follow-up event for `staleMs` (crashed run) goes idle too.
 */
export class HermesActivity {
  private readonly timers = new Map<AgentId, unknown>();
  private readonly tools = new Map<AgentId, string | null>();

  constructor(
    private readonly onChange: () => void,
    private readonly t: Timers = realTimers,
    private readonly idleAfterMs = 3_000,
    private readonly staleMs = 10 * 60_000,
  ) {}

  isBusy(agent: AgentId): boolean {
    return this.timers.has(agent);
  }

  /** Tool the busy agent is running (null while thinking or idle). */
  tool(agent: AgentId): string | null {
    return this.tools.get(agent) ?? null;
  }

  note(agent: AgentId, busy: boolean, tool: string | null = null): void {
    const was = this.timers.has(agent);
    if (!busy && !was) return;
    if (was) this.t.clearTimeout(this.timers.get(agent));
    const toolChanged = busy && this.tool(agent) !== tool;
    if (busy) this.tools.set(agent, tool);
    this.timers.set(
      agent,
      this.t.setTimeout(
        () => {
          this.timers.delete(agent);
          this.tools.delete(agent);
          this.onChange();
        },
        busy ? this.staleMs : this.idleAfterMs,
      ),
    );
    if (!was || toolChanged) this.onChange();
  }

  stop(): void {
    for (const h of this.timers.values()) this.t.clearTimeout(h);
    this.timers.clear();
    this.tools.clear();
  }
}

/** Read new observer lines, resolve each session to an agent, update activity. Unresolvable events are dropped. */
export async function pumpHermesEvents(tailer: JsonlTailer, resolver: SessionResolver, activity: HermesActivity): Promise<void> {
  for (const line of tailer.read()) {
    const ev = parseHermesEvent(line);
    if (!ev) continue;
    const agent = await resolver.resolve(ev.sessionId);
    if (agent) activity.note(agent, ev.busy, ev.tool);
  }
}
