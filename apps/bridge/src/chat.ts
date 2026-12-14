import { spawn } from 'node:child_process';
import type { AgentId, ChatMessage, ChatTopic } from '@agent-hq/shared';
import { CHAT_LIMITS } from '@agent-hq/shared';
import { AGENT_PROFILES, type BridgeConfig } from './config.js';
import { agentFromProfile } from './kanban.js';
import { errMsg, log } from './state.js';

export interface HermesRunResult {
  ok: boolean;
  text: string;
  error: string | null;
  timedOut: boolean;
}

export interface RunAgentOptions {
  hermesBin: string;
  profile: string;
  sessionName: string;
  prompt: string;
  timeoutMs: number;
  cwd: string;
}

/**
 * Env for agent runs: the parent env minus anything that must not leak into an agent
 * (the bridge token) or that would make Hermes think it is a kanban worker / delegated child.
 */
export function agentEnv(parent: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(parent)) {
    if (k === 'BRIDGE_TOKEN' || k === 'HUB_URL' || k.startsWith('HERMES_') || k.startsWith('BRIDGE_')) continue;
    env[k] = v;
  }
  return env;
}

/**
 * Run `hermes -p <profile> chat -Q --query-file - -c <session> --create-if-missing --format stream-json`.
 * The message goes in on stdin, so nothing is shell-interpreted and it never shows in `ps`.
 * `-c <name> --create-if-missing` keeps ONE ongoing Hermes session per agent conversation.
 */
export function runHermesChat(o: RunAgentOptions): Promise<HermesRunResult> {
  return new Promise((resolve) => {
    const args = [
      '-p', o.profile,
      'chat', '-Q',
      '--query-file', '-',
      '-c', o.sessionName, '--create-if-missing',
      '--source', 'tool',
      '--format', 'stream-json',
    ];
    let child;
    try {
      child = spawn(o.hermesBin, args, { cwd: o.cwd, env: agentEnv(process.env), stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    } catch (err) {
      resolve({ ok: false, text: '', error: `could not start hermes: ${errMsg(err)}`, timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (r: HermesRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 5_000).unref();
    }, o.timeoutMs);

    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < 4_000_000) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString('utf8')).slice(-4_000);
    });
    child.on('error', (err) => finish({ ok: false, text: '', error: `could not start hermes: ${err.message}`, timedOut: false }));
    child.on('close', (code) => {
      if (timedOut) {
        finish({ ok: false, text: '', error: `timed out after ${Math.round(o.timeoutMs / 1000)} s`, timedOut: true });
        return;
      }
      const parsed = parseStreamJson(stdout);
      if (code === 0 && parsed.text) {
        finish({ ok: true, text: parsed.text, error: null, timedOut: false });
        return;
      }
      const why = parsed.error ?? lastLine(stderr) ?? (code === 0 ? 'empty reply' : `hermes exited with code ${code}`);
      finish({ ok: false, text: '', error: why.slice(0, 300), timedOut: false });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(o.prompt);
  });
}

function lastLine(s: string): string | null {
  const lines = s.split('\n').map((l) => l.trim()).filter((l) => l && !/^session(_id)?:/i.test(l));
  return lines.at(-1) ?? null;
}

/** Parse Hermes `--format stream-json`: prefer the final `result.text`, else join `text` chunks. */
export function parseStreamJson(out: string): { text: string; error: string | null } {
  let result: string | null = null;
  let error: string | null = null;
  const chunks: string[] = [];
  for (const line of out.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (ev.type === 'text' && typeof ev.text === 'string') chunks.push(ev.text);
    else if (ev.type === 'result') {
      if (typeof ev.text === 'string') result = ev.text;
      if (typeof ev.exit_code === 'number' && ev.exit_code !== 0 && typeof ev.error === 'string') error = ev.error;
    } else if (ev.type === 'error' && typeof ev.message === 'string') error = ev.message;
  }
  return { text: (result ?? chunks.join('')).trim(), error };
}

/** API server base for a profile: `default` (Milo) at the root, named profiles under /p/<profile> (multiplex_profiles). */
export function profileBase(apiUrl: string, profile: string): string {
  return profile === 'default' ? apiUrl : `${apiUrl}/p/${encodeURIComponent(profile)}`;
}

export interface ApiChatOptions extends RunAgentOptions {
  apiUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

/**
 * One chat turn through the Hermes API server instead of a `hermes chat` process.
 * Continuity: the CLI path names the session `<prefix>-<agent>` (a title), so look that title up and continue
 * the same session with `X-Hermes-Session-Id`; with no such session yet, the name itself becomes the id.
 * Streams (SSE keepalives hold the connection open for long turns) and returns the joined text.
 */
export async function runHermesApiChat(o: ApiChatOptions): Promise<HermesRunResult> {
  const f = o.fetchImpl ?? fetch;
  const base = profileBase(o.apiUrl, o.profile);
  const auth = { Authorization: `Bearer ${o.apiKey}` };
  const signal = AbortSignal.timeout(o.timeoutMs);
  const fail = (error: string): HermesRunResult => ({ ok: false, text: '', error: error.slice(0, 300), timedOut: false });
  try {
    const found = await f(`${base}/api/sessions?title=${encodeURIComponent(o.sessionName)}`, { headers: auth, signal });
    if (!found.ok) return fail(await apiError(found));
    const list = (await found.json()) as { data?: { id?: unknown }[] };
    const first = list.data?.[0]?.id;
    const sessionId = typeof first === 'string' && first ? first : o.sessionName;
    const res = await f(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json', 'X-Hermes-Session-Id': sessionId },
      body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: o.prompt }] }),
      signal,
    });
    if (!res.ok) return fail(await apiError(res));
    const parsed = parseChatSse(await res.text());
    if (parsed.error) return fail(parsed.error);
    if (!parsed.text) return fail('empty reply');
    return { ok: true, text: parsed.text, error: null, timedOut: false };
  } catch (err) {
    if (signal.aborted) return { ok: false, text: '', error: `timed out after ${Math.round(o.timeoutMs / 1000)} s`, timedOut: true };
    return fail(`hermes api: ${errMsg(err)}`);
  }
}

async function apiError(res: Response): Promise<string> {
  let detail = '';
  try {
    const body = (await res.json()) as { error?: { message?: unknown } };
    if (typeof body.error?.message === 'string') detail = `: ${body.error.message}`;
  } catch {
    /* not JSON */
  }
  return `hermes api ${res.status}${detail}`;
}

/** OpenAI chat-completion SSE: join `choices[0].delta.content`; an `error` object wins. Other events are ignored. */
export function parseChatSse(raw: string): { text: string; error: string | null } {
  const chunks: string[] = [];
  let error: string | null = null;
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    let ev: { choices?: { delta?: { content?: unknown } }[]; error?: { message?: unknown } };
    try {
      ev = JSON.parse(data) as typeof ev;
    } catch {
      continue;
    }
    if (ev.error) error = typeof ev.error.message === 'string' ? ev.error.message : 'hermes api error';
    const c = ev.choices?.[0]?.delta?.content;
    if (typeof c === 'string') chunks.push(c);
  }
  return { text: chunks.join('').trim(), error };
}

/**
 * Chat transport per agent: the API server when the bridge has that profile's API_SERVER_KEY,
 * else the `hermes -p <profile> chat` spawn (named profiles reject the default key; see docs/hermes-api-bridge.md).
 */
export function hermesChat(
  cfg: Pick<BridgeConfig, 'hermesApiUrl' | 'hermesApiKeys'>,
  spawnRun: (o: RunAgentOptions) => Promise<HermesRunResult> = runHermesChat,
): (o: RunAgentOptions) => Promise<HermesRunResult> {
  return (o) => {
    const agent = agentFromProfile(o.profile);
    const apiKey = agent ? cfg.hermesApiKeys[agent] : undefined;
    return apiKey ? runHermesApiChat({ ...o, apiUrl: cfg.hermesApiUrl, apiKey }) : spawnRun(o);
  };
}

export type ChatSend = (
  msg:
    | { type: 'chat.ack'; messageId: number }
    | { type: 'chat.reply'; agent: AgentId; text: string; replyToId?: number | null }
    | { type: 'chat.error'; messageId: number; error: string },
) => void;

export interface ChatRunnerDeps {
  send: ChatSend;
  run: (o: RunAgentOptions) => Promise<HermesRunResult>;
  hasDone: (id: number) => boolean;
  markDone: (id: number) => void;
  onBusyChange: (agent: AgentId, busy: boolean) => void;
  hermesBin: string;
  cwd: string;
  timeoutMs: number;
  sessionPrefix: string;
  hqDir: string;
  /** Resolve attachment ids to local paths (waits briefly for the inbox copy). */
  attachmentPath?: AttachmentLookup;
}

/** Where an attached file ended up on the Dell (null = not copied yet / failed). */
export type AttachmentLookup = (fileId: string) => Promise<string | null>;

/**
 * Context header so the agent knows where the message came from, which card it is about and where
 * files are. Everything after the header is Jamal's text, verbatim.
 */
export function framePrompt(
  agent: AgentId,
  text: string,
  hqDir: string,
  extra: { topic?: ChatTopic | null; files?: { name: string; path: string | null }[] } = {},
): string {
  const lines = [
    `[Agent HQ dashboard: message from Jamal. Files he shares land in ${hqDir}/Inbox/; ` +
      `to send him a file, save it in ${hqDir}/Outbox/${agent}/.]`,
  ];
  const t = extra.topic;
  if (t) {
    const title = t.title ? ` "${oneLine(t.title)}"` : '';
    lines.push(
      `[About kanban card ${t.taskId}${t.board ? ` on board ${t.board}` : ''}${title}. ` +
        `He opened it from the activity feed; check the card (hermes kanban show ${t.taskId}${t.board ? ` --board ${t.board}` : ''}) and help him resolve it.]`,
    );
  }
  for (const f of extra.files ?? []) {
    lines.push(f.path ? `[Attached file: ${f.path}]` : `[Attached file "${oneLine(f.name)}" is still being copied to ${hqDir}/Inbox/.]`);
  }
  return `${lines.join('\n')}\n\n${text}`;
}

function oneLine(s: string): string {
  return s.replace(/[\r\n[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Owner chat -> agent run -> reply. One queue per agent (messages run in order),
 * agents run in parallel. Idempotent by message id: the hub re-sends pending/sent messages on reconnect.
 */
export class ChatRunner {
  private readonly queues = new Map<AgentId, ChatMessage[]>();
  private readonly active = new Set<AgentId>();
  private readonly inFlight = new Set<number>();

  constructor(private readonly d: ChatRunnerDeps) {}

  isBusy(agent: AgentId): boolean {
    return this.active.has(agent);
  }

  deliver(message: ChatMessage): void {
    if (message.role !== 'owner') return;
    // Ack first: the message reached the Dell. Re-acks are harmless.
    this.d.send({ type: 'chat.ack', messageId: message.id });
    if (this.d.hasDone(message.id) || this.inFlight.has(message.id)) return;
    this.inFlight.add(message.id);
    const q = this.queues.get(message.agent) ?? [];
    q.push(message);
    this.queues.set(message.agent, q);
    void this.drain(message.agent);
  }

  /** Resolves when every queue is empty (tests / shutdown). */
  async idle(): Promise<void> {
    while (this.active.size || [...this.queues.values()].some((q) => q.length)) {
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  private async drain(agent: AgentId): Promise<void> {
    if (this.active.has(agent)) return;
    const q = this.queues.get(agent);
    if (!q?.length) return;
    this.active.add(agent);
    this.d.onBusyChange(agent, true);
    try {
      while (q.length) {
        const m = q.shift() as ChatMessage;
        await this.handle(m);
      }
    } finally {
      this.active.delete(agent);
      this.d.onBusyChange(agent, false);
    }
  }

  private async handle(m: ChatMessage): Promise<void> {
    log.info(`chat ${m.id} -> ${m.agent}`);
    let r: HermesRunResult;
    try {
      const attachments = m.attachments ?? [];
      const files = await Promise.all(
        attachments.map(async (a) => ({ name: a.name, path: this.d.attachmentPath ? await this.d.attachmentPath(a.id).catch(() => null) : null })),
      );
      r = await this.d.run({
        hermesBin: this.d.hermesBin,
        profile: AGENT_PROFILES[m.agent],
        sessionName: `${this.d.sessionPrefix}-${m.agent}`,
        prompt: framePrompt(m.agent, m.text, this.d.hqDir, { topic: m.topic ?? null, files }),
        timeoutMs: this.d.timeoutMs,
        cwd: this.d.cwd,
      });
    } catch (err) {
      r = { ok: false, text: '', error: errMsg(err), timedOut: false };
    }
    if (r.ok) {
      const text =
        r.text.length > CHAT_LIMITS.agentTextMaxChars ? `${r.text.slice(0, CHAT_LIMITS.agentTextMaxChars - 1)}…` : r.text;
      this.d.send({ type: 'chat.reply', agent: m.agent, text, replyToId: m.id });
      log.info(`chat ${m.id} answered by ${m.agent}`);
    } else {
      this.d.send({ type: 'chat.error', messageId: m.id, error: r.error ?? 'agent run failed' });
      log.warn(`chat ${m.id} failed for ${m.agent}: ${r.timedOut ? 'timeout' : 'error'}`);
    }
    this.d.markDone(m.id);
    this.inFlight.delete(m.id);
  }
}
