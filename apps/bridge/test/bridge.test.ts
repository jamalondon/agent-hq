import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ChatMessage } from '@agent-hq/shared';
import { Bridge } from '../src/bridge.js';
import { runHermesChat } from '../src/chat.js';
import { localDate } from '../src/files.js';
import { SqliteKanbanReader } from '../src/kanban.js';
import { StateStore } from '../src/state.js';
import { FakeBoardDb, fakeHermes, MockHub, testConfig, tmp, waitFor } from './helpers.js';

function ownerMsg(id: number, agent: ChatMessage['agent'], text: string): ChatMessage {
  return { id, agent, role: 'owner', text, status: 'pending', error: null, replyToId: null, topic: null, attachments: [], createdAt: new Date().toISOString() };
}

describe('bridge against a mock hub', () => {
  const hub = new MockHub();
  const dir = tmp();
  let personal: FakeBoardDb;
  let kb: FakeBoardDb;
  let bridge: Bridge;
  let state: StateStore;
  let cfg: ReturnType<typeof testConfig>;
  let hermesDir: string;

  before(async () => {
    await hub.start();
    hermesDir = tmp('hq-fakehermes-');
    const home = join(dir, 'hermes');
    for (const b of ['personal', 'kingdom-brands']) mkdirSync(join(home, 'kanban', 'boards', b), { recursive: true });
    mkdirSync(join(home, 'profiles', 'shilo'), { recursive: true });
    mkdirSync(join(home, 'profiles', 'rilo'), { recursive: true });
    writeFileSync(join(home, 'config.yaml'), '');
    // hilo + lilo profiles missing on purpose -> offline
    personal = new FakeBoardDb(join(home, 'kanban', 'boards', 'personal', 'kanban.db'));
    kb = new FakeBoardDb(join(home, 'kanban', 'boards', 'kingdom-brands', 'kanban.db'));
    personal.task('t_old', 'old', 'shilo');
    personal.event('t_old', 'created', { assignee: 'shilo' }); // history: must NOT be replayed
    cfg = testConfig({ hubUrl: hub.url, hermesHome: home, hqDir: join(dir, 'HQ'), stateFile: join(dir, 'state.json'), hermesBin: fakeHermes(hermesDir), chatTimeoutMs: 1_500 });
    state = new StateStore(cfg.stateFile);
    process.env.BRIDGE_TOKEN = 'must-not-leak-to-agents';
    bridge = new Bridge(cfg, { state });
    await bridge.start();
    await waitFor(() => hub.of('hello').length, 5_000, 'hello');
  });

  after(async () => {
    bridge.stop();
    personal.close();
    kb.close();
    delete process.env.BRIDGE_TOKEN;
    await hub.stop();
  });

  it('connects with the bearer token and sends 5 agent statuses + a full office pose', async () => {
    await waitFor(() => hub.of('agent.status').length >= 5, 2_000, 'statuses');
    const st = Object.fromEntries(hub.of('agent.status').map((m) => [m.agent, m.presence]));
    assert.deepEqual(st, { milo: 'online', shilo: 'online', rilo: 'online', hilo: 'offline', lilo: 'offline' });
    await waitFor(() => hub.events('agent.state').length >= 5, 2_000, 'poses');
  });

  it('does not replay kanban history from before the first start', () => {
    assert.equal(hub.events('task.created').length, 0);
    assert.equal(state.data.cursors.personal, 1);
  });

  it('sends new personal-board events with titles; office follows real runs', async () => {
    personal.task('t_new1', 'Build the bridge', 'rilo', 'ready', 'default');
    personal.event('t_new1', 'created', { assignee: 'rilo' });
    const run = personal.run('t_new1', 'rilo');
    personal.setTask('t_new1', { status: 'running' });
    personal.event('t_new1', 'claimed', { run_id: run }, run);
    await waitFor(() => hub.events('started').length, 3_000, 'started');
    const created = hub.events('task.created')[0];
    assert.equal(created?.title, 'Build the bridge');
    assert.equal(created?.taskId, 't_new1');
    assert.equal(created?.board, 'personal');
    const handoff = hub.events('handoff')[0];
    assert.deepEqual([handoff?.agent, handoff?.targetAgent], ['milo', 'rilo']);
    assert.ok(hub.events('agent.interaction').some((e) => e.from === 'milo' && e.to === 'rilo' && e.kind === 'handoff'));
    await waitFor(() => hub.events('agent.state').some((e) => e.agent === 'rilo' && e.state === 'working' && e.at === 'desk'), 3_000, 'rilo working');
    await waitFor(() => hub.of('agent.status').some((m) => m.agent === 'rilo' && m.presence === 'busy'), 3_000, 'rilo busy');

    personal.event('t_new1', 'review_requested', { implementer: 'rilo', reviewer: 'default', summary: 'ready' }, run);
    personal.endRun(run, 'review');
    personal.setTask('t_new1', { status: 'review' });
    await waitFor(() => hub.events('agent.interaction').some((e) => e.kind === 'review'), 3_000, 'review walk');
    assert.ok(hub.events('agent.state').some((e) => e.agent === 'rilo' && e.state === 'walking' && e.withAgent === 'milo'));
  });

  it('kingdom-brands: only agent, type, board and card id leave the Dell', async () => {
    kb.task('t_kb1', 'CONFIDENTIAL client launch', 'shilo', 'ready', 'default');
    kb.event('t_kb1', 'created', { assignee: 'shilo' });
    const run = kb.run('t_kb1', 'shilo');
    kb.event('t_kb1', 'claimed', {}, run);
    kb.event('t_kb1', 'completed', { summary: 'CONFIDENTIAL numbers' }, run);
    await waitFor(() => hub.events('done').some((e) => e.taskId === 't_kb1'), 3_000, 'kb done');
    const kbEvents = hub.events().filter((e) => e.board === 'kingdom-brands');
    assert.ok(kbEvents.length >= 3);
    assert.ok(!JSON.stringify(hub.received).includes('CONFIDENTIAL'));
  });

  it('chat: runs the right profile in its own session, replies, acks, never leaks the token', async () => {
    hub.send({ type: 'chat.deliver', message: ownerMsg(101, 'milo', 'hello "milo" $(whoami)') });
    hub.send({ type: 'chat.deliver', message: ownerMsg(102, 'shilo', 'hi shilo') });
    await waitFor(() => hub.of('chat.reply').length >= 2, 8_000, 'replies');
    const replies = Object.fromEntries(hub.of('chat.reply').map((m) => [m.replyToId, m]));
    assert.equal(replies[101]?.agent, 'milo');
    assert.equal(replies[101]?.text, 'reply from default: hello "milo" $(whoami)');
    assert.equal(replies[102]?.text, 'reply from shilo: hi shilo');
    assert.deepEqual(
      hub.of('chat.ack').map((m) => m.messageId).sort(),
      [101, 102],
    );
    const calls = readFileSync(join(hermesDir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { argv: string[]; tokenLeaked: boolean; hermesEnv: string[] });
    const milo = calls.find((c) => c.argv[1] === 'default');
    assert.deepEqual(milo?.argv.slice(0, 2), ['-p', 'default']);
    assert.ok(milo?.argv.includes('--create-if-missing'));
    assert.equal(milo?.argv[milo.argv.indexOf('-c') + 1], 'agent-hq-milo');
    assert.ok(calls.every((c) => !c.tokenLeaked && c.hermesEnv.length === 0));
  });

  it('chat: a re-delivered message is acked again but not re-run', async () => {
    const before = hub.of('chat.reply').length;
    hub.send({ type: 'chat.deliver', message: ownerMsg(101, 'milo', 'hello again') });
    await waitFor(() => hub.of('chat.ack').filter((m) => m.messageId === 101).length === 2, 2_000, 're-ack');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(hub.of('chat.reply').length, before);
  });

  it('chat: a failing or hung agent run becomes chat.error', async () => {
    hub.send({ type: 'chat.deliver', message: ownerMsg(103, 'rilo', 'please FAIL') });
    hub.send({ type: 'chat.deliver', message: ownerMsg(104, 'shilo', 'SLEEP forever') });
    await waitFor(() => hub.of('chat.error').length >= 2, 8_000, 'errors');
    const errs = Object.fromEntries(hub.of('chat.error').map((m) => [m.messageId, String(m.error)]));
    assert.match(errs[103] ?? '', /boom: provider error/);
    assert.match(errs[104] ?? '', /timed out/);
  });

  it('files: downloads uploads to Inbox/<date>/, verifies, acks; no double download', async () => {
    const a = hub.addUpload('../../evil name.txt', Buffer.from('hello inbox'));
    const b = hub.addUpload('evil name.txt', Buffer.from('second'));
    hub.send({ type: 'file.available', file: a });
    await waitFor(() => hub.acked.length >= 2, 4_000, 'acks');
    const day = join(cfg.hqDir, 'Inbox', localDate(new Date(a.createdAt)));
    assert.deepEqual(readdirSync(day).sort(), ['evil name (1).txt', 'evil name.txt']);
    assert.equal(readFileSync(state.data.filesSaved[a.id] ?? '', 'utf8'), 'hello inbox');
    assert.equal(readFileSync(state.data.filesSaved[b.id] ?? '', 'utf8'), 'second');
  });

  it('files: Outbox/<agent>/ uploads as that agent once stable, then moves to .sent', async () => {
    const p = join(cfg.hqDir, 'Outbox', 'hilo', 'mock.png');
    writeFileSync(p, 'PNGDATA');
    writeFileSync(join(cfg.hqDir, 'Outbox', 'hilo', '.hidden'), 'x');
    await waitFor(() => hub.uploads.length, 4_000, 'upload');
    assert.deepEqual(
      hub.uploads.map((u) => [u.agent, u.name, u.bytes.toString()]),
      [['hilo', 'mock.png', 'PNGDATA']],
    );
    await waitFor(() => !existsSync(p), 2_000, 'moved');
    assert.ok(existsSync(join(cfg.hqDir, 'Outbox', 'hilo', '.sent', localDate(new Date()), 'mock.png')));
  });

  it('reconnects after the hub drops it and re-syncs the office', async () => {
    const posesBefore = hub.events('agent.state').length;
    hub.dropBridge();
    await waitFor(() => hub.connections >= 2, 5_000, 'reconnect');
    await waitFor(() => hub.events('agent.state').length >= posesBefore + 4, 3_000, 'resync');
  });
});

describe('bridge auth and demo', () => {
  it('a wrong token is refused and the bridge keeps retrying', async () => {
    const hub = new MockHub();
    await hub.start();
    const cfg = testConfig({ hubUrl: hub.url, bridgeToken: 'wrong-token-wrong-token-wrong-token-xx', demo: true });
    const bridge = new Bridge(cfg, { state: new StateStore(cfg.stateFile), profileExists: () => true });
    await bridge.start();
    await waitFor(() => hub.rejected >= 2, 5_000, 'retries');
    assert.equal(hub.connections, 0);
    bridge.stop();
    await hub.stop();
  });

  it('demo mode emits valid office events without reading kanban', async () => {
    const hub = new MockHub();
    await hub.start();
    const cfg = testConfig({ hubUrl: hub.url, demo: true });
    const bridge = new Bridge(cfg, { state: new StateStore(cfg.stateFile), profileExists: () => true });
    await bridge.start();
    await waitFor(() => hub.of('hello').length, 3_000, 'hello');
    // Drive the demo deterministically instead of waiting for its timer.
    for (let i = 0; i < 40; i++) (bridge as unknown as { demo: { step(): void } }).demo.step();
    await waitFor(() => hub.events('agent.interaction').length > 0, 3_000, 'demo interaction');
    for (const e of hub.events()) {
      assert.ok(e.type === 'agent.state' || e.type === 'agent.interaction', `demo sent ${String(e.type)}`);
      if (e.type === 'agent.interaction') assert.notEqual(e.from, e.to);
      if (e.at === 'other-agent') assert.ok(e.withAgent && e.withAgent !== e.agent);
    }
    bridge.stop();
    await hub.stop();
  });
});

describe('real sqlite reader', () => {
  it('returns null while the board DB does not exist', () => {
    const r = SqliteKanbanReader.forBoard(tmp(), 'personal');
    assert.equal(r.maxEventId(), null);
    assert.equal(r.snapshot(), null);
  });

  it('runHermesChat reports a missing binary as an error', async () => {
    const r = await runHermesChat({ hermesBin: '/nonexistent/hermes', profile: 'rilo', sessionName: 's', prompt: 'x', timeoutMs: 1_000, cwd: tmp() });
    assert.equal(r.ok, false);
    assert.match(r.error ?? '', /could not start hermes/);
  });
});
