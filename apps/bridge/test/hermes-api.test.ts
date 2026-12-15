import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { appendFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { WebSocketServer } from 'ws';
import { Bridge } from '../src/bridge.js';
import { hermesChat, parseChatSse, profileBase, runHermesApiChat, type RunAgentOptions } from '../src/chat.js';
import { AGENT_PROFILES, ConfigError, loadConfig } from '../src/config.js';
import { HermesActivity, JsonlTailer, parseHermesEvent, pumpHermesEvents, SessionResolver } from '../src/hermes-events.js';
import { RestKanbanReader } from '../src/kanban-rest.js';
import type { Timers } from '../src/office.js';
import { StateStore } from '../src/state.js';
import { MockHub, TOKEN, testConfig, tmp, waitFor } from './helpers.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;

const servers: Server[] = [];
after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

async function mockServer(handler: Handler): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => handler(req, res, body));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function line(hook: string, sessionId: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ ts: 1, hook, session_id: sessionId, tool_name: 'terminal', platform: 'cli', ...extra }) + '\n';
}

/** Manual timers: run() fires everything due by `now`. */
class FakeTimers implements Timers {
  now = 0;
  private seq = 0;
  private readonly due = new Map<number, { at: number; fn: () => void }>();
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.due.set(id, { at: this.now + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown): void => {
    this.due.delete(h as number);
  };
  advance(ms: number): void {
    this.now += ms;
    for (const [id, t] of [...this.due]) {
      if (t.at <= this.now) {
        this.due.delete(id);
        t.fn();
      }
    }
  }
}

describe('hermes event mapping', () => {
  it('pre_* = busy, post_* = not busy; tool name only on pre_tool_call', () => {
    assert.deepEqual(parseHermesEvent(line('pre_llm_call', 's1')), { sessionId: 's1', busy: true, tool: null });
    assert.deepEqual(parseHermesEvent(line('pre_tool_call', 's1')), { sessionId: 's1', busy: true, tool: 'terminal' });
    assert.deepEqual(parseHermesEvent(line('post_llm_call', 's1')), { sessionId: 's1', busy: false, tool: null });
    assert.deepEqual(parseHermesEvent(line('post_tool_call', 's1', { status: 'error' })), { sessionId: 's1', busy: false, tool: null });
    assert.equal(parseHermesEvent(line('pre_tool_call', 's1', { tool_name: 'rm -rf / && echo secret' }))?.tool, null, 'odd tool names are not passed on');
  });

  it('drops unknown hooks, missing session ids and junk', () => {
    assert.equal(parseHermesEvent(line('on_session_start', 's1')), null);
    assert.equal(parseHermesEvent(JSON.stringify({ hook: 'pre_llm_call' })), null);
    assert.equal(parseHermesEvent(JSON.stringify({ hook: 'pre_llm_call', session_id: '' })), null);
    assert.equal(parseHermesEvent('{not json'), null);
  });
});

describe('JsonlTailer', () => {
  it('starts at the end of an existing file (no replay on restart)', () => {
    const f = join(tmp(), 'ev.jsonl');
    writeFileSync(f, line('pre_llm_call', 'old'));
    const t = new JsonlTailer(f);
    assert.deepEqual(t.read(), []);
    appendFileSync(f, line('pre_llm_call', 'new'));
    assert.deepEqual(t.read().map((l) => parseHermesEvent(l)?.sessionId), ['new']);
    assert.deepEqual(t.read(), []);
  });

  it('holds a partial line until its newline arrives (incl. a split UTF-8 char)', () => {
    const f = join(tmp(), 'ev.jsonl');
    writeFileSync(f, '');
    const t = new JsonlTailer(f);
    t.read();
    const full = Buffer.from(line('pre_tool_call', 'sé'));
    const cut = full.indexOf(Buffer.from('é')) + 1; // inside the 2-byte é
    appendFileSync(f, full.subarray(0, cut));
    assert.deepEqual(t.read(), []);
    appendFileSync(f, full.subarray(cut));
    assert.deepEqual(t.read().map((l) => parseHermesEvent(l)?.sessionId), ['sé']);
  });

  it('re-reads from the start after truncation', () => {
    const f = join(tmp(), 'ev.jsonl');
    writeFileSync(f, line('pre_llm_call', 'a') + line('post_llm_call', 'a'));
    const t = new JsonlTailer(f);
    t.read();
    writeFileSync(f, line('pre_llm_call', 'b'));
    assert.deepEqual(t.read().map((l) => parseHermesEvent(l)?.sessionId), ['b']);
  });

  it('follows rotation (new file at the same path) and a file that appears later', () => {
    const dir = tmp();
    const f = join(dir, 'ev.jsonl');
    const t = new JsonlTailer(f);
    assert.deepEqual(t.read(), []); // missing
    writeFileSync(f, line('pre_llm_call', 'first'));
    assert.deepEqual(t.read().map((l) => parseHermesEvent(l)?.sessionId), ['first']);
    renameSync(f, join(dir, 'ev.jsonl.1'));
    writeFileSync(f, line('pre_llm_call', 'rotated-a') + line('pre_llm_call', 'rotated-b'));
    assert.deepEqual(t.read().map((l) => parseHermesEvent(l)?.sessionId), ['rotated-a', 'rotated-b']);
  });
});

describe('SessionResolver', () => {
  it('asks each profile with its own key, caches hits, re-asks misses after the TTL', async () => {
    const calls: string[] = [];
    const { url } = await mockServer((req, res) => {
      const auth = req.headers.authorization ?? '';
      calls.push(`${req.url} ${auth}`);
      if (req.url === '/p/rilo/api/sessions/s-rilo' && auth === 'Bearer key-rilo') return json(res, 200, { id: 's-rilo', title: 'secret' });
      json(res, 404, { error: { message: 'Session not found' } });
    });
    let now = 0;
    const r = new SessionResolver(url, { milo: 'key-milo', rilo: 'key-rilo' }, fetch, () => now, 1_000);
    assert.equal(await r.resolve('s-rilo'), 'rilo');
    assert.deepEqual(calls, ['/api/sessions/s-rilo Bearer key-milo', '/p/rilo/api/sessions/s-rilo Bearer key-rilo']);
    assert.equal(await r.resolve('s-rilo'), 'rilo');
    assert.equal(calls.length, 2, 'hit is cached');
    assert.equal(await r.resolve('s-ghost'), null);
    assert.equal(calls.length, 4);
    now = 500;
    assert.equal(await r.resolve('s-ghost'), null);
    assert.equal(calls.length, 4, 'miss cached within TTL');
    now = 1_500;
    await r.resolve('s-ghost');
    assert.equal(calls.length, 6, 'miss re-asked after TTL');
  });

  it('throws on auth errors and does not cache them', async () => {
    let status = 401;
    const { url } = await mockServer((_req, res) => json(res, status, {}));
    const r = new SessionResolver(url, { milo: 'k' });
    await assert.rejects(r.resolve('s1'), /hermes api 401/);
    status = 200;
    assert.equal(await r.resolve('s1'), 'milo');
  });
});

describe('HermesActivity', () => {
  it('busy on pre_*, idle only after the debounce, re-armed by the next pre_*', () => {
    const timers = new FakeTimers();
    let changes = 0;
    const a = new HermesActivity(() => changes++, timers, 3_000, 60_000);
    a.note('rilo', false);
    assert.equal(a.isBusy('rilo'), false);
    assert.equal(changes, 0, 'post_* while idle is a no-op');
    a.note('rilo', true);
    assert.equal(a.isBusy('rilo'), true);
    assert.equal(changes, 1);
    a.note('rilo', false);
    timers.advance(2_000);
    a.note('rilo', true, 'terminal'); // llm -> tool chain: no flicker, tool shown
    assert.equal(a.tool('rilo'), 'terminal');
    assert.equal(changes, 2, 'tool change refreshes presence');
    timers.advance(2_000);
    assert.equal(a.isBusy('rilo'), true);
    a.note('rilo', false);
    timers.advance(3_000);
    assert.equal(a.isBusy('rilo'), false);
    assert.equal(a.tool('rilo'), null);
    assert.equal(changes, 3);
  });

  it('a busy agent with no follow-up goes idle after the stale timeout', () => {
    const timers = new FakeTimers();
    const a = new HermesActivity(() => {}, timers, 3_000, 60_000);
    a.note('hilo', true);
    timers.advance(59_999);
    assert.equal(a.isBusy('hilo'), true);
    timers.advance(1);
    assert.equal(a.isBusy('hilo'), false);
  });

  it('pump: resolved sessions drive the agent, unresolved events are dropped', async () => {
    const { url } = await mockServer((req, res) =>
      req.url === '/api/sessions/s-milo' ? json(res, 200, {}) : json(res, 404, {}),
    );
    const f = join(tmp(), 'ev.jsonl');
    writeFileSync(f, '');
    const tailer = new JsonlTailer(f);
    tailer.read();
    const timers = new FakeTimers();
    const seen: string[] = [];
    const activity = new HermesActivity(() => seen.push('change'), timers);
    appendFileSync(f, line('pre_llm_call', 's-unknown') + line('pre_tool_call', 's-milo') + 'garbage\n');
    await pumpHermesEvents(tailer, new SessionResolver(url, { milo: 'k' }), activity);
    assert.equal(activity.isBusy('milo'), true);
    assert.equal(activity.tool('milo'), 'terminal');
    for (const a of ['shilo', 'rilo', 'hilo', 'lilo'] as const) assert.equal(activity.isBusy(a), false);
    assert.deepEqual(seen, ['change']);
  });
});

describe('API chat', () => {
  const opts = (over: Partial<RunAgentOptions> = {}): RunAgentOptions => ({
    hermesBin: 'hermes',
    profile: 'default',
    sessionName: 'agent-hq-milo',
    prompt: 'hello there',
    timeoutMs: 5_000,
    cwd: tmp(),
    ...over,
  });

  function sse(chunks: string[]): string {
    const frames = chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
    return [': keepalive\n\n', 'event: hermes.tool.progress\ndata: {"tool":"terminal"}\n\n', ...frames, 'data: [DONE]\n\n'].join('');
  }

  it('continues the titled session, streams the reply, sends only the prompt', async () => {
    const seen: { url: string; auth: string; sid: string | undefined; body: string }[] = [];
    const { url } = await mockServer((req, res, body) => {
      seen.push({ url: req.url ?? '', auth: req.headers.authorization ?? '', sid: req.headers['x-hermes-session-id'] as string | undefined, body });
      if (req.url?.startsWith('/p/rilo/api/sessions?title=')) return json(res, 200, { object: 'list', data: [{ id: 'local-abc', title: 'agent-hq-rilo' }] });
      if (req.url === '/p/rilo/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return res.end(sse(['Hi ', 'Jamal']));
      }
      json(res, 404, {});
    });
    const r = await runHermesApiChat({ ...opts({ profile: 'rilo', sessionName: 'agent-hq-rilo' }), apiUrl: url, apiKey: 'k-rilo' });
    assert.deepEqual(r, { ok: true, text: 'Hi Jamal', error: null, timedOut: false });
    assert.equal(seen[0]?.url, '/p/rilo/api/sessions?title=agent-hq-rilo');
    assert.equal(seen[1]?.sid, 'local-abc');
    assert.equal(seen[1]?.auth, 'Bearer k-rilo');
    assert.deepEqual(JSON.parse(seen[1]?.body ?? '{}'), { stream: true, messages: [{ role: 'user', content: 'hello there' }] });
  });

  it('first chat ever: the session name becomes the session id', async () => {
    let sid: string | undefined;
    const { url } = await mockServer((req, res) => {
      if (req.url?.startsWith('/api/sessions?')) return json(res, 200, { object: 'list', data: [] });
      sid = req.headers['x-hermes-session-id'] as string;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse(['ok']));
    });
    const r = await runHermesApiChat({ ...opts(), apiUrl: url, apiKey: 'k' });
    assert.equal(r.ok, true);
    assert.equal(sid, 'agent-hq-milo');
  });

  it('reports HTTP errors, stream errors and timeouts (never the key)', async () => {
    const { url } = await mockServer((req, res) => {
      if (req.url?.startsWith('/api/sessions?')) return json(res, 200, { data: [] });
      if (req.headers['x-hermes-session-id'] === 'agent-hq-milo') return json(res, 401, { error: { message: 'Invalid API key' } });
      if (req.headers['x-hermes-session-id'] === 'agent-hq-err') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return res.end('data: {"error":{"message":"provider down"}}\n\ndata: [DONE]\n\n');
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); // hang
    });
    const r401 = await runHermesApiChat({ ...opts(), apiUrl: url, apiKey: 'super-secret-key' });
    assert.equal(r401.ok, false);
    assert.equal(r401.error, 'hermes api 401: Invalid API key');
    assert.ok(!JSON.stringify(r401).includes('super-secret-key'));
    const rErr = await runHermesApiChat({ ...opts({ sessionName: 'agent-hq-err' }), apiUrl: url, apiKey: 'k' });
    assert.equal(rErr.error, 'provider down');
    const rSlow = await runHermesApiChat({ ...opts({ sessionName: 'agent-hq-slow', timeoutMs: 300 }), apiUrl: url, apiKey: 'k' });
    assert.equal(rSlow.timedOut, true);
  });

  it('hermesChat: API for agents with a key, spawn for the rest', async () => {
    const spawned: string[] = [];
    const { url } = await mockServer((req, res) => {
      if (req.url?.startsWith('/api/sessions?')) return json(res, 200, { data: [] });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse(['via api']));
    });
    const run = hermesChat({ hermesApiUrl: url, hermesApiKeys: { milo: 'k' } }, async (o) => {
      spawned.push(o.profile);
      return { ok: true, text: 'via spawn', error: null, timedOut: false };
    });
    assert.equal((await run(opts())).text, 'via api');
    assert.equal((await run(opts({ profile: 'shilo', sessionName: 'agent-hq-shilo' }))).text, 'via spawn');
    assert.deepEqual(spawned, ['shilo']);
  });

  it('parseChatSse / profileBase', () => {
    assert.deepEqual(parseChatSse('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: {"choices":[{"delta":{"content":" a"}}]}\n\ndata: [DONE]\n'), {
      text: 'a',
      error: null,
    });
    assert.equal(profileBase('http://127.0.0.1:8642', 'default'), 'http://127.0.0.1:8642');
    assert.equal(profileBase('http://127.0.0.1:8642', 'hilo'), 'http://127.0.0.1:8642/p/hilo');
  });
});

describe('config: Hermes API', () => {
  const base = { BRIDGE_TOKEN: TOKEN, HUB_URL: 'https://hub.example.com' };
  it('reads per-agent keys and defaults', () => {
    const c = loadConfig({ ...base, HERMES_API_KEY: 'a', HERMES_API_KEY_RILO: 'b' });
    assert.deepEqual(c.hermesApiKeys, { milo: 'a', rilo: 'b' });
    assert.equal(c.hermesApiUrl, 'http://127.0.0.1:8642');
    assert.equal(c.kanbanSource, 'sqlite');
  });
  it('maps lilo to Hermes profile lilo with key HERMES_API_KEY_LILO', () => {
    assert.equal(AGENT_PROFILES.lilo, 'lilo');
    assert.deepEqual(loadConfig({ ...base, HERMES_API_KEY_LILO: 'l' }).hermesApiKeys, { lilo: 'l' });
  });
  it('refuses non-loopback Hermes URLs and rest without a token', () => {
    assert.throws(() => loadConfig({ ...base, HERMES_API_URL: 'http://10.0.0.5:8642' }), ConfigError);
    assert.throws(() => loadConfig({ ...base, HERMES_DASHBOARD_URL: 'https://example.com' }), ConfigError);
    assert.throws(() => loadConfig({ ...base, KANBAN_SOURCE: 'rest' }), /HERMES_DASHBOARD_TOKEN/);
    assert.throws(() => loadConfig({ ...base, KANBAN_SOURCE: 'db' }), ConfigError);
  });
});

describe('bridge: live Hermes activity reaches the hub', () => {
  it('resolved session -> agent busy with tool, then idle; unresolved dropped; no ids or content sent', async () => {
    const hub = new MockHub();
    await hub.start();
    const { url } = await mockServer((req, res) => (req.url === '/api/sessions/s-milo' ? json(res, 200, {}) : json(res, 404, {})));
    const dir = tmp();
    const cfg = testConfig({ hubUrl: hub.url, hermesHome: join(dir, 'hermes'), hqDir: join(dir, 'HQ'), stateFile: join(dir, 'state.json'), hermesApiUrl: url, hermesApiKeys: { milo: 'k' } });
    writeFileSync(cfg.hermesEventsFile, line('pre_llm_call', 's-milo')); // old line: must not replay
    const bridge = new Bridge(cfg, { state: new StateStore(cfg.stateFile), readers: [], profileExists: () => true });
    try {
      await bridge.start();
      await waitFor(() => hub.of('agent.status').length >= 4, 3_000, 'statuses');
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(!hub.of('agent.status').some((m) => m.presence === 'busy'), 'old line not replayed');
      appendFileSync(cfg.hermesEventsFile, line('pre_tool_call', 's-ghost', { model: 'SECRET-CONTENT' }) + line('pre_tool_call', 's-milo'));
      await waitFor(() => hub.of('agent.status').some((m) => m.agent === 'milo' && m.presence === 'busy' && m.detail === 'using terminal'), 3_000, 'milo busy');
      await waitFor(() => hub.events('agent.state').some((e) => e.agent === 'milo' && e.state === 'working'), 3_000, 'milo working');
      assert.ok(!hub.of('agent.status').some((m) => m.agent !== 'milo' && m.presence === 'busy'), 'ghost session dropped');
      const t0 = Date.now();
      appendFileSync(cfg.hermesEventsFile, line('post_tool_call', 's-milo'));
      const lastMilo = () => hub.events('agent.state').filter((e) => e.agent === 'milo').at(-1);
      await new Promise((r) => setTimeout(r, 1_000));
      assert.equal(lastMilo()?.state, 'working', 'still working inside the debounce');
      await waitFor(() => lastMilo()?.state === 'idle', 6_000, 'milo idle');
      assert.ok(Date.now() - t0 >= 2_900, 'idle only after the 3 s debounce');
      const sent = JSON.stringify(hub.received);
      for (const s of ['s-milo', 's-ghost', 'SECRET-CONTENT', 'Bearer']) assert.ok(!sent.includes(s), `${s} leaked to the hub`);
    } finally {
      bridge.stop();
      await hub.stop();
    }
  });
});

describe('RestKanbanReader', () => {
  it('reads board, events (via WS since=), run profiles and review runs; same shape as SQLite', async () => {
    const paths: string[] = [];
    const { url, server } = await mockServer((req, res) => {
      paths.push(req.url ?? '');
      if (req.headers.authorization !== 'Bearer dash-tok') return json(res, 401, {});
      const u = new URL(req.url ?? '', 'http://x');
      assert.equal(u.searchParams.get('board'), 'personal');
      if (u.pathname === '/api/plugins/kanban/board')
        return json(res, 200, {
          latest_event_id: 12,
          columns: [
            { name: 'running', tasks: [{ id: 't_1', title: 'Card one', assignee: 'rilo', created_by: 'milo', status: 'running', current_run_id: 7 }] },
            { name: 'blocked', tasks: [{ id: 't_2', title: 'Card two', assignee: 'hilo', created_by: 'milo', status: 'blocked', current_run_id: null }] },
          ],
        });
      if (u.pathname === '/api/plugins/kanban/runs/7') return json(res, 200, { run: { id: 7, profile: 'hilo' } });
      if (u.pathname === '/api/plugins/kanban/tasks/t_1')
        return json(res, 200, { events: [{ id: 11, run_id: 7, kind: 'claimed', payload: { source_status: 'review' } }] });
      json(res, 404, {});
    });
    const wss = new WebSocketServer({ server, path: '/api/plugins/kanban/events' });
    const wsSeen: { since: string | null; token: string | null; origin: string | undefined }[] = [];
    wss.on('connection', (ws, req) => {
      const u = new URL(req.url ?? '', 'http://x');
      wsSeen.push({ since: u.searchParams.get('since'), token: u.searchParams.get('token'), origin: req.headers.origin });
      ws.send(
        JSON.stringify({
          cursor: 12,
          events: [
            { id: 10, task_id: 't_1', run_id: 7, kind: 'heartbeat', payload: {}, created_at: 100 },
            { id: 11, task_id: 't_1', run_id: 7, kind: 'claimed', payload: { source_status: 'review' }, created_at: 101 },
            { id: 12, task_id: 't_1', run_id: 7, kind: 'completed', payload: '{"summary":"done it"}', created_at: 102 },
          ],
        }),
      );
    });

    const r = new RestKanbanReader('personal', url, 'dash-tok');
    await r.refresh(undefined);
    assert.equal(r.maxEventId(), 12);
    assert.deepEqual(r.eventsAfter(12), []);
    assert.equal(wsSeen.length, 0, 'no cursor yet: board only');
    assert.deepEqual(r.snapshot(), { running: [{ profile: 'hilo', review: true }], blocked: ['hilo'] }, 'running cards resolved without a cursor');

    await r.refresh(9);
    assert.deepEqual(wsSeen, [{ since: '9', token: 'dash-tok', origin: url }]);
    const evs = r.eventsAfter(9) ?? [];
    assert.deepEqual(
      evs.map((e) => [e.id, e.kind, e.runProfile, e.assignee, e.title, e.createdBy]),
      [
        [10, 'heartbeat', null, 'rilo', 'Card one', 'milo'],
        [11, 'claimed', 'hilo', 'rilo', 'Card one', 'milo'],
        [12, 'completed', 'hilo', 'rilo', 'Card one', 'milo'],
      ],
    );
    assert.deepEqual(evs[2]?.payload, { summary: 'done it' });
    assert.deepEqual(r.eventsAfter(11)?.map((e) => e.id), [12]);
    assert.deepEqual(r.snapshot(), { running: [{ profile: 'hilo', review: true }], blocked: ['hilo'] });
    assert.ok(paths.every((p) => p.startsWith('/api/plugins/kanban/')), 'only kanban GET routes');
    wss.close();
  });

  it('surfaces HTTP errors (bridge logs them and keeps polling)', async () => {
    const { url } = await mockServer((_req, res) => json(res, 401, {}));
    await assert.rejects(new RestKanbanReader('personal', url, 'bad').refresh(undefined), /hermes serve 401 on \/board/);
  });
});
