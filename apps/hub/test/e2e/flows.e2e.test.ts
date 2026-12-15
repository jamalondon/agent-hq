import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { ChatMessage, EventsResponse, FileMeta, HqEvent } from '@agent-hq/shared';
import { BRIDGE_TOKEN, login, openBridge, openOwner, sleep, startHub, type Harness, type TestSocket } from './harness.js';

describe('bridge + chat + events e2e', () => {
  let h: Harness;
  let cookie: string;
  let owner: TestSocket;

  before(async () => {
    h = await startHub({ BRIDGE_HEARTBEAT_TIMEOUT_MS: '600' });
    cookie = await login(h);
    owner = await openOwner(h, cookie);
    await owner.next((m) => m.type === 'hello');
  });
  after(async () => {
    await owner.close();
    await h.close();
  });

  const api = (path: string, init: RequestInit = {}) =>
    fetch(`${h.base}${path}`, { ...init, headers: { cookie, 'content-type': 'application/json', ...(init.headers ?? {}) } });

  it('rejects a bridge with a wrong token', async () => {
    await assert.rejects(openBridge(h, 'wrong-token'), /HTTP 401/);
    await assert.rejects(openBridge(h, `${BRIDGE_TOKEN}x`), /HTTP 401/);
  });

  it('queues chat while the bridge is offline and flushes on connect', async () => {
    const res = await api('/api/hq/chat/shilo/messages', { method: 'POST', body: JSON.stringify({ text: 'queued hello' }) });
    assert.equal(res.status, 201);
    const queued = (await res.json()) as ChatMessage;
    assert.equal(queued.status, 'pending');

    const bridge = await openBridge(h);
    await bridge.next((m) => m.type === 'welcome');
    const deliver = await bridge.next<{ message: ChatMessage }>((m) => m.type === 'chat.deliver');
    assert.equal(deliver.message.id, queued.id);
    await owner.next((m) => m.type === 'bridge.status' && m.connected === true);
    bridge.send({ type: 'chat.ack', messageId: queued.id });
    const upd = await owner.next<{ message: ChatMessage }>(
      (m) => m.type === 'chat.updated' && (m.message as ChatMessage).id === queued.id && (m.message as ChatMessage).status === 'delivered',
    );
    assert.equal(upd.message.status, 'delivered');
    await bridge.close();
    await owner.next((m) => m.type === 'bridge.status' && m.connected === false);
  });

  it('round-trips a chat message through a fake bridge', async () => {
    const bridge = await openBridge(h);
    await bridge.next((m) => m.type === 'welcome');
    bridge.send({ type: 'hello', version: 'test' });
    bridge.send({ type: 'agent.status', agent: 'rilo', presence: 'online' });
    await owner.next((m) => m.type === 'agent.status' && (m.status as { agent: string }).agent === 'rilo');

    const res = await api('/api/hq/chat/rilo/messages', { method: 'POST', body: JSON.stringify({ text: 'Show me the diff' }) });
    assert.equal(res.status, 201);
    const sent = (await res.json()) as ChatMessage;
    assert.equal(sent.status, 'sent');
    assert.equal(sent.agent, 'rilo');

    const deliver = await bridge.next<{ message: ChatMessage }>((m) => m.type === 'chat.deliver');
    assert.equal(deliver.message.text, 'Show me the diff');
    bridge.send({ type: 'chat.ack', messageId: sent.id });
    bridge.send({ type: 'chat.reply', agent: 'rilo', text: 'Tests pass. Suspicious.', replyToId: sent.id });

    const reply = await owner.next<{ message: ChatMessage }>((m) => m.type === 'chat.message' && (m.message as ChatMessage).role === 'agent');
    assert.equal(reply.message.text, 'Tests pass. Suspicious.');
    assert.equal(reply.message.replyToId, sent.id);

    const hist = (await (await api('/api/hq/chat/rilo/messages')).json()) as { messages: ChatMessage[]; hasMore: boolean };
    assert.deepEqual(hist.messages.map((m) => [m.role, m.status]), [['owner', 'delivered'], ['agent', 'delivered']]);
    assert.equal(hist.hasMore, false);

    // Conversations stay separate per agent.
    const milo = (await (await api('/api/hq/chat/milo/messages')).json()) as { messages: ChatMessage[] };
    assert.equal(milo.messages.length, 0);
    const convs = (await (await api('/api/hq/chat')).json()) as { conversations: { agent: string }[] };
    assert.deepEqual(convs.conversations.map((c) => c.agent), ['milo', 'shilo', 'rilo', 'hilo', 'lilo']);

    // Agent errors mark the owner message failed.
    const r2 = (await (await api('/api/hq/chat/rilo/messages', { method: 'POST', body: JSON.stringify({ text: 'boom' }) })).json()) as ChatMessage;
    await bridge.next((m) => m.type === 'chat.deliver' && (m.message as ChatMessage).id === r2.id);
    bridge.send({ type: 'chat.error', messageId: r2.id, error: 'agent timed out' });
    const failed = await owner.next<{ message: ChatMessage }>((m) => m.type === 'chat.updated' && (m.message as ChatMessage).status === 'failed');
    assert.equal(failed.message.error, 'agent timed out');
    await bridge.close();
  });

  it('validates chat input', async () => {
    assert.equal((await api('/api/hq/chat/bob/messages', { method: 'POST', body: JSON.stringify({ text: 'x' }) })).status, 400);
    assert.equal((await api('/api/hq/chat/milo/messages', { method: 'POST', body: JSON.stringify({ text: '   ' }) })).status, 400);
    assert.equal((await api('/api/hq/chat/milo/messages', { method: 'POST', body: JSON.stringify({ text: 'x'.repeat(8001) }) })).status, 400);
  });

  it('stores bridge events, strips kingdom-brands details, and filters', async () => {
    const bridge = await openBridge(h);
    await bridge.next((m) => m.type === 'welcome');
    bridge.send({ type: 'event', event: { type: 'handoff', agent: 'milo', targetAgent: 'rilo', board: 'personal', taskId: 't_abc', title: 'Build hub' } });
    bridge.send({ type: 'event', event: { type: 'started', agent: 'rilo', board: 'kingdom-brands', taskId: 't_kb1', title: 'Client payroll', summary: 'secret' } });
    bridge.send({ type: 'event', event: { type: 'chat.message', agent: 'rilo' } });
    const err = await bridge.next<{ message: string }>((m) => m.type === 'error');
    assert.match(err.message, /invalid event/);
    const live = await owner.next<{ event: HqEvent }>((m) => m.type === 'event' && (m.event as HqEvent).taskId === 't_kb1');
    assert.equal(live.event.title, null);
    assert.equal(live.event.summary, null);

    const kb = (await (await api('/api/hq/events?board=kingdom-brands')).json()) as EventsResponse;
    assert.equal(kb.events.length, 1);
    assert.equal(kb.events[0]!.title, null);
    const handoffs = (await (await api('/api/hq/events?type=handoff,done&agent=rilo')).json()) as EventsResponse;
    assert.equal(handoffs.events.length, 1);
    assert.equal(handoffs.events[0]!.targetAgent, 'rilo');
    assert.equal(handoffs.events[0]!.title, 'Build hub');

    const page1 = (await (await api('/api/hq/events?limit=2')).json()) as EventsResponse;
    assert.equal(page1.events.length, 2);
    assert.ok(page1.nextBefore);
    assert.ok(page1.events[0]!.id > page1.events[1]!.id);
    const page2 = (await (await api(`/api/hq/events?limit=2&before=${page1.nextBefore}`)).json()) as EventsResponse;
    assert.ok(page2.events.every((e) => e.id < page1.nextBefore!));
    assert.equal((await api('/api/hq/events?type=bogus')).status, 400);
    await bridge.close();
  });

  it('replaces an older bridge and marks agents offline on heartbeat timeout', async () => {
    const b1 = await openBridge(h);
    await b1.next((m) => m.type === 'welcome');
    b1.send({ type: 'agent.status', agent: 'hilo', presence: 'busy', detail: 'burning credits' });
    await owner.next((m) => m.type === 'agent.status' && (m.status as { agent: string; presence: string }).presence === 'busy');
    const b2 = await openBridge(h);
    await b2.next((m) => m.type === 'welcome');
    await sleep(100);
    assert.equal(b1.closeCode, 4000);

    // b2 goes silent: after 600 ms the hub drops it.
    await sleep(1200);
    assert.equal(b2.closeCode, 4408);
    const agents = (await (await api('/api/hq/agents')).json()) as { bridgeConnected: boolean; agents: { presence: string }[] };
    assert.equal(agents.bridgeConnected, false);
    assert.ok(agents.agents.every((a) => a.presence === 'offline'));
    const statusEvents = (await (await api('/api/hq/events?type=agent.status&agent=hilo')).json()) as EventsResponse;
    assert.equal(statusEvents.events[0]!.payload.presence, 'offline');
  });

  it('answers heartbeats', async () => {
    const b = await openBridge(h);
    await b.next((m) => m.type === 'welcome');
    b.send({ type: 'heartbeat', ts: 123 });
    const ack = await b.next<{ ts: number }>((m) => m.type === 'heartbeat.ack');
    assert.equal(ack.ts, 123);
    await b.close();
  });
});

describe('files e2e', () => {
  let h: Harness;
  let cookie: string;
  before(async () => {
    h = await startHub({ MAX_UPLOAD_BYTES: String(1024 * 1024) });
    cookie = await login(h);
  });
  after(() => h.close());

  const bridgeHeaders = { authorization: `Bearer ${BRIDGE_TOKEN}` };

  function form(name: string, data: Buffer, fields: Record<string, string> = {}): FormData {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    f.append('file', new Blob([new Uint8Array(data)], { type: 'text/html' }), name);
    return f;
  }

  it('uploads, lists and downloads an inbound file; bridge fetches and acks it', async () => {
    const bridge = await openBridge(h);
    await bridge.next((m) => m.type === 'welcome');

    const data = randomBytes(200_000);
    const up = await fetch(`${h.base}/api/hq/files`, {
      method: 'POST',
      headers: { cookie },
      body: form('../../evil<script>.html', data, { agent: 'milo', note: 'for you' }),
    });
    assert.equal(up.status, 201);
    const meta = (await up.json()) as FileMeta;
    assert.equal(meta.direction, 'in');
    assert.equal(meta.agent, 'milo');
    assert.equal(meta.name, 'evil_script_.html');
    assert.equal(meta.size, data.length);
    assert.equal(meta.sha256, createHash('sha256').update(data).digest('hex'));
    assert.equal(meta.deliveredAt, null);

    const avail = await bridge.next<{ file: FileMeta }>((m) => m.type === 'file.available');
    assert.equal(avail.file.id, meta.id);

    const list = (await (await fetch(`${h.base}/api/hq/files?direction=in`, { headers: { cookie } })).json()) as { files: FileMeta[] };
    assert.equal(list.files[0]!.id, meta.id);

    const dl = await fetch(`${h.base}/api/hq/files/${meta.id}/download`, { headers: { cookie } });
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
    assert.match(dl.headers.get('content-disposition') ?? '', /^attachment; filename="evil_script_.html"/);
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await dl.arrayBuffer()), data);

    // Bridge side.
    const pending = (await (await fetch(`${h.base}/api/bridge/files/pending`, { headers: bridgeHeaders })).json()) as { files: FileMeta[] };
    assert.deepEqual(pending.files.map((f) => f.id), [meta.id]);
    const bdl = await fetch(`${h.base}/api/bridge/files/${meta.id}/download`, { headers: bridgeHeaders });
    assert.deepEqual(Buffer.from(await bdl.arrayBuffer()), data);
    const ack = await fetch(`${h.base}/api/bridge/files/${meta.id}/ack`, { method: 'POST', headers: bridgeHeaders });
    assert.equal(ack.status, 201);
    assert.ok(((await ack.json()) as FileMeta).deliveredAt);
    const after = (await (await fetch(`${h.base}/api/bridge/files/pending`, { headers: bridgeHeaders })).json()) as { files: FileMeta[] };
    assert.equal(after.files.length, 0);
    await bridge.close();
  });

  it('accepts agent uploads via the bridge as outbound files', async () => {
    const data = Buffer.from('report body');
    const up = await fetch(`${h.base}/api/bridge/files`, { method: 'POST', headers: bridgeHeaders, body: form('report.md', data, { agent: 'hilo' }) });
    assert.equal(up.status, 201);
    const meta = (await up.json()) as FileMeta;
    assert.equal(meta.direction, 'out');
    assert.equal(meta.agent, 'hilo');
    const dl = await fetch(`${h.base}/api/hq/files/${meta.id}/download`, { headers: { cookie } });
    assert.equal(await dl.text(), 'report body');
    const ev = (await (await fetch(`${h.base}/api/hq/events?type=file.shared`, { headers: { cookie } })).json()) as EventsResponse;
    assert.equal(ev.events[0]!.payload.direction, 'out');
    const noAgent = await fetch(`${h.base}/api/bridge/files`, { method: 'POST', headers: bridgeHeaders, body: form('x.txt', data) });
    assert.equal(noAgent.status, 400);
  });

  it('v1.1: sends a chat message about a card with attached files; the reply keeps the topic', async () => {
    const bridge = await openBridge(h);
    await bridge.next((m) => m.type === 'welcome');
    const json = { cookie, 'content-type': 'application/json' };
    const up = await fetch(`${h.base}/api/hq/files`, { method: 'POST', headers: { cookie }, body: form('notes.txt', Buffer.from('hi'), { agent: 'rilo' }) });
    const meta = (await up.json()) as FileMeta;

    const topic = { taskId: 't_abc123', board: 'personal', title: 'Fix the deploy' };
    const res = await fetch(`${h.base}/api/hq/chat/rilo/messages`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ text: '', topic, fileIds: [meta.id] }),
    });
    assert.equal(res.status, 201);
    const sent = (await res.json()) as ChatMessage;
    assert.deepEqual(sent.topic, topic);
    assert.deepEqual(sent.attachments, [{ id: meta.id, name: 'notes.txt', size: 2 }]);

    const deliver = await bridge.next<{ message: ChatMessage }>((m) => m.type === 'chat.deliver' && (m.message as ChatMessage).id === sent.id);
    assert.deepEqual(deliver.message.topic, topic);
    assert.equal(deliver.message.attachments[0]!.id, meta.id);
    bridge.send({ type: 'chat.reply', agent: 'rilo', text: 'On it.', replyToId: sent.id });
    await sleep(150);

    // Other-topic and no-topic messages stay out of the focused history.
    await fetch(`${h.base}/api/hq/chat/rilo/messages`, { method: 'POST', headers: json, body: JSON.stringify({ text: 'unrelated' }) });
    const focused = (await (await fetch(`${h.base}/api/hq/chat/rilo/messages?taskId=t_abc123`, { headers: { cookie } })).json()) as { messages: ChatMessage[] };
    assert.deepEqual(focused.messages.map((m) => [m.role, m.text, m.topic?.taskId]), [
      ['owner', '', 't_abc123'],
      ['agent', 'On it.', 't_abc123'],
    ]);

    // The activity feed sees which card the chat was about.
    const ev = (await (await fetch(`${h.base}/api/hq/events?type=chat.message&limit=5`, { headers: { cookie } })).json()) as EventsResponse;
    assert.ok(ev.events.some((e) => e.taskId === 't_abc123' && e.title === 'Fix the deploy'));

    // kingdom-brands titles are dropped; empty text needs a file; unknown / outbound file ids are rejected.
    const kb = (await (
      await fetch(`${h.base}/api/hq/chat/rilo/messages`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ text: 'kb', topic: { taskId: 't_kb1', board: 'kingdom-brands', title: 'secret client' } }),
      })
    ).json()) as ChatMessage;
    assert.equal(kb.topic?.title, null);
    const post = (body: unknown) => fetch(`${h.base}/api/hq/chat/rilo/messages`, { method: 'POST', headers: json, body: JSON.stringify(body) });
    assert.equal((await post({ text: '  ' })).status, 400);
    assert.equal((await post({ text: 'x', fileIds: ['00000000-0000-4000-8000-000000000000'] })).status, 400);
    assert.equal((await post({ text: 'x', fileIds: ['nope'] })).status, 400);
    assert.equal((await post({ text: 'x', topic: { taskId: '' } })).status, 400);
    await bridge.close();
  });

  it('enforces auth, size cap and id validation', async () => {
    assert.equal((await fetch(`${h.base}/api/hq/files`, { method: 'POST', body: form('a.txt', Buffer.from('x')) })).status, 401);
    assert.equal((await fetch(`${h.base}/api/bridge/files/pending`)).status, 401);
    assert.equal((await fetch(`${h.base}/api/bridge/files/pending`, { headers: { authorization: 'Bearer nope' } })).status, 401);
    const big = await fetch(`${h.base}/api/hq/files`, { method: 'POST', headers: { cookie }, body: form('big.bin', randomBytes(1024 * 1024 + 1)) });
    assert.equal(big.status, 413);
    assert.equal((await fetch(`${h.base}/api/hq/files/../../etc/passwd/download`, { headers: { cookie } })).status, 404);
    assert.equal((await fetch(`${h.base}/api/hq/files/not-a-uuid/download`, { headers: { cookie } })).status, 404);
    assert.equal((await fetch(`${h.base}/api/hq/files/00000000-0000-4000-8000-000000000000`, { headers: { cookie } })).status, 404);
    assert.equal((await fetch(`${h.base}/api/hq/files`, { method: 'POST', headers: { cookie }, body: new FormData() })).status, 400);
  });
});
