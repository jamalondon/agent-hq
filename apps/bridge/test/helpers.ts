import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AgentId, FileMeta, HubToBridgeMessage } from '@agent-hq/shared';
import type { BridgeConfig } from '../src/config.js';

export const TOKEN = 'test-token-0123456789abcdef0123456789abcdef';

export function tmp(prefix = 'hq-bridge-'): string {
  return mkdtempSync(join(process.env.TMPDIR || tmpdir(), prefix));
}

export async function waitFor<T>(fn: () => T | undefined | null | false, ms = 5_000, what = 'condition'): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

interface StoredFile {
  meta: FileMeta;
  bytes: Buffer;
}

/** A fake hub: /bridge WS with bearer auth + the bridge file REST routes. Records everything. */
export class MockHub {
  readonly received: Record<string, unknown>[] = [];
  readonly files = new Map<string, StoredFile>();
  readonly acked: string[] = [];
  readonly uploads: { agent: string; name: string; bytes: Buffer }[] = [];
  connections = 0;
  rejected = 0;
  socket: WebSocket | null = null;
  private server!: Server;
  private wss!: WebSocketServer;
  url = '';

  async start(): Promise<void> {
    this.wss = new WebSocketServer({ noServer: true });
    this.server = createServer((req, res) => void this.rest(req, res));
    this.server.on('upgrade', (req, sock, head) => {
      if (req.url !== '/bridge' || req.headers.authorization !== `Bearer ${TOKEN}`) {
        this.rejected++;
        sock.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
      }
      this.wss.handleUpgrade(req, sock, head, (ws) => {
        this.connections++;
        this.socket = ws;
        ws.on('message', (d) => {
          const m = JSON.parse(String(d)) as Record<string, unknown>;
          this.received.push(m);
          if (m.type === 'heartbeat') this.send({ type: 'heartbeat.ack', ts: m.ts as number });
        });
        this.send({ type: 'welcome', heartbeatIntervalMs: 15_000, heartbeatTimeoutMs: 45_000 });
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    const addr = this.server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    this.url = `http://127.0.0.1:${addr.port}`;
  }

  send(m: HubToBridgeMessage): void {
    this.socket?.send(JSON.stringify(m));
  }

  dropBridge(): void {
    this.socket?.terminate();
    this.socket = null;
  }

  of(type: string): Record<string, unknown>[] {
    return this.received.filter((m) => m.type === type);
  }

  events(type?: string): Record<string, unknown>[] {
    return this.of('event')
      .map((m) => m.event as Record<string, unknown>)
      .filter((e) => !type || e.type === type);
  }

  addUpload(name: string, bytes: Buffer, agent: AgentId | null = null): FileMeta {
    const meta: FileMeta = {
      id: randomUUID(),
      direction: 'in',
      agent,
      name,
      size: bytes.length,
      mimeType: 'application/octet-stream',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      note: null,
      createdAt: new Date().toISOString(),
      deliveredAt: null,
    };
    this.files.set(meta.id, { meta, bytes });
    return meta;
  }

  private async rest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { statusCode: 401 });
    const url = req.url ?? '';
    const m = url.match(/^\/api\/bridge\/files(?:\/([^/]+)(?:\/(download|ack))?)?$/);
    if (!m) return json(404, { statusCode: 404 });
    const [, id, action] = m;
    if (req.method === 'GET' && id === 'pending') {
      const files = [...this.files.values()].filter((f) => f.meta.direction === 'in' && !f.meta.deliveredAt).map((f) => f.meta);
      return json(200, { files });
    }
    const f = id ? this.files.get(id) : undefined;
    if (req.method === 'GET' && action === 'download') {
      if (!f) return json(404, {});
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(f.bytes);
      return;
    }
    if (req.method === 'POST' && action === 'ack') {
      if (!f) return json(404, {});
      f.meta.deliveredAt = new Date().toISOString();
      this.acked.push(f.meta.id);
      return json(200, f.meta);
    }
    if (req.method === 'POST' && !id) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const form = await new Response(Buffer.concat(chunks), {
        headers: { 'content-type': String(req.headers['content-type']) },
      }).formData();
      const file = form.get('file') as File;
      const bytes = Buffer.from(await file.arrayBuffer());
      this.uploads.push({ agent: String(form.get('agent')), name: file.name, bytes });
      return json(201, { id: randomUUID(), direction: 'out', agent: form.get('agent'), name: file.name, size: bytes.length });
    }
    return json(404, {});
  }

  async stop(): Promise<void> {
    for (const c of this.wss.clients) c.terminate();
    this.wss.close();
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

/**
 * A fake `hermes` executable. Reads the prompt on stdin and answers in stream-json.
 * Prompt contains "SLEEP" -> hangs (timeout test); "FAIL" -> exits 3. It also writes its argv,
 * stdin and whether BRIDGE_TOKEN leaked to <dir>/calls.jsonl.
 */
export function fakeHermes(dir: string): string {
  const path = join(dir, 'fake-hermes.mjs');
  writeFileSync(
    path,
    `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  appendFileSync(${JSON.stringify(join(dir, 'calls.jsonl'))}, JSON.stringify({ argv: process.argv.slice(2), input, tokenLeaked: 'BRIDGE_TOKEN' in process.env, hermesEnv: Object.keys(process.env).filter((k) => k.startsWith('HERMES_')) }) + '\\n');
  if (input.includes('SLEEP')) { setInterval(() => {}, 1000); return; }
  if (input.includes('FAIL')) { process.stderr.write('boom: provider error\\n'); process.exit(3); }
  const profile = process.argv[process.argv.indexOf('-p') + 1];
  const text = 'reply from ' + profile + ': ' + input.split('\\n\\n').slice(1).join('\\n\\n');
  console.log(JSON.stringify({ type: 'system', subtype: 'init' }));
  console.log(JSON.stringify({ type: 'text', text }));
  console.log(JSON.stringify({ type: 'result', session_id: 'local-x', exit_code: 0, text }));
  process.stderr.write('session_id: local-x\\n');
});
`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** A board DB with the subset of the Hermes kanban schema the bridge reads. */
export class FakeBoardDb {
  readonly db: DatabaseSync;
  private runId = 0;
  constructor(readonly path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, assignee TEXT, status TEXT NOT NULL, created_by TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, run_id INTEGER, kind TEXT NOT NULL, payload TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE task_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, profile TEXT, status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, outcome TEXT);
    `);
  }

  now(): number {
    return Math.floor(Date.now() / 1000);
  }

  task(id: string, title: string, assignee: string, status = 'ready', createdBy = 'milo'): void {
    this.db.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?)').run(id, title, assignee, status, createdBy, this.now());
  }

  setTask(id: string, fields: { status?: string; assignee?: string }): void {
    if (fields.status) this.db.prepare('UPDATE tasks SET status=? WHERE id=?').run(fields.status, id);
    if (fields.assignee) this.db.prepare('UPDATE tasks SET assignee=? WHERE id=?').run(fields.assignee, id);
  }

  run(taskId: string, profile: string): number {
    const r = this.db.prepare(`INSERT INTO task_runs (task_id, profile, status, started_at) VALUES (?,?,'running',?)`).run(taskId, profile, this.now());
    this.runId = Number(r.lastInsertRowid);
    return this.runId;
  }

  endRun(runId: number, status: string): void {
    this.db.prepare('UPDATE task_runs SET status=?, outcome=?, ended_at=? WHERE id=?').run(status, status, this.now(), runId);
  }

  event(taskId: string, kind: string, payload: Record<string, unknown> | null = null, runId: number | null = null): number {
    const r = this.db
      .prepare('INSERT INTO task_events (task_id, run_id, kind, payload, created_at) VALUES (?,?,?,?,?)')
      .run(taskId, runId, kind, payload ? JSON.stringify(payload) : null, this.now());
    return Number(r.lastInsertRowid);
  }

  close(): void {
    this.db.close();
  }
}

export function testConfig(over: Partial<BridgeConfig>): BridgeConfig {
  const dir = tmp();
  return {
    hubUrl: 'http://127.0.0.1:1',
    bridgeToken: TOKEN,
    hqDir: join(dir, 'HQ'),
    hermesHome: join(dir, 'hermes'),
    hermesBin: 'hermes',
    boards: ['personal', 'kingdom-brands'],
    stateFile: join(dir, 'state.json'),
    demo: false,
    kanbanPollMs: 50,
    outboxPollMs: 50,
    statusIntervalMs: 60_000,
    chatTimeoutMs: 5_000,
    chatSessionPrefix: 'agent-hq',
    reconnectMinMs: 20,
    reconnectMaxMs: 200,
    hermesApiUrl: 'http://127.0.0.1:1',
    hermesApiKeys: {},
    kanbanSource: 'sqlite',
    hermesDashboardUrl: 'http://127.0.0.1:1',
    hermesDashboardToken: null,
    hermesEventsFile: join(dir, 'hermes-events.jsonl'),
    eventsPollMs: 50,
    ...over,
  };
}
