import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { EventsResponse, HqEvent, OfficeAgent, OfficeResponse } from '@agent-hq/shared';
import { projectForGuest } from '../../src/events/guest-projection.js';
import { freshTotp, login, OWNER, openBridge, openOwner, startHub, type Harness, type TestSocket } from './harness.js';

const SECRET = 'Client payroll SECRET';

describe('office e2e (pixel-art scene driven by bridge events)', () => {
  let h: Harness;
  let cookie: string;
  let owner: TestSocket;
  let bridge: TestSocket;

  before(async () => {
    h = await startHub();
    cookie = await login(h);
    owner = await openOwner(h, cookie);
    const hello = await owner.next<{ office: OfficeAgent[] }>((m) => m.type === 'hello');
    assert.deepEqual(
      hello.office.map((a) => [a.agent, a.state, a.at, a.presence]),
      ['milo', 'shilo', 'rilo', 'hilo', 'lilo'].map((a) => [a, 'idle', 'desk', 'offline']),
    );
    bridge = await openBridge(h);
    await bridge.next((m) => m.type === 'welcome');
  });
  after(async () => {
    await bridge.close();
    await owner.close();
    await h.close();
  });

  const api = (path: string) => fetch(`${h.base}${path}`, { headers: { cookie } });
  const office = async () => ((await (await api('/api/hq/office')).json()) as OfficeResponse).agents;

  it('requires a session', async () => {
    assert.equal((await fetch(`${h.base}/api/hq/office`)).status, 401);
  });

  it('streams agent.state + agent.interaction live, with task details stripped', async () => {
    bridge.send({
      type: 'event',
      event: { type: 'agent.state', agent: 'rilo', state: 'walking', at: 'other-agent', withAgent: 'shilo', board: 'kingdom-brands', title: SECRET },
    });
    const live = await owner.next<{ event: HqEvent }>((m) => m.type === 'event' && (m.event as HqEvent).type === 'agent.state');
    assert.equal(live.event.agent, 'rilo');
    assert.equal(live.event.targetAgent, 'shilo');
    assert.deepEqual(live.event.payload, { state: 'walking', at: 'other-agent' });
    assert.ok(!JSON.stringify(live.event).includes('SECRET'));
    assert.equal(live.event.board, null);

    bridge.send({ type: 'event', event: { type: 'agent.interaction', from: 'rilo', to: 'shilo', kind: 'review', title: SECRET } });
    const talk = await owner.next<{ event: HqEvent }>((m) => m.type === 'event' && (m.event as HqEvent).type === 'agent.interaction');
    assert.equal(talk.event.agent, 'rilo');
    assert.equal(talk.event.targetAgent, 'shilo');
    assert.deepEqual(talk.event.payload, { kind: 'review' });
    assert.equal(talk.event.title, null);
  });

  it('rejects bad office events without touching the scene', async () => {
    bridge.send({ type: 'event', event: { type: 'agent.state', agent: 'milo', state: 'talking', at: 'other-agent' } });
    assert.match((await bridge.next<{ message: string }>((m) => m.type === 'error')).message, /invalid event/);
    bridge.send({ type: 'event', event: { type: 'agent.interaction', from: 'hilo', to: 'hilo', kind: 'chat' } });
    assert.match((await bridge.next<{ message: string }>((m) => m.type === 'error')).message, /invalid event/);
    const milo = (await office()).find((a) => a.agent === 'milo')!;
    assert.equal(milo.state, 'idle');
  });

  it('keeps a snapshot for GET /api/hq/office and the next hello', async () => {
    bridge.send({ type: 'agent.status', agent: 'rilo', presence: 'online' });
    bridge.send({ type: 'event', event: { type: 'agent.state', agent: 'hilo', state: 'working' } });
    await owner.next((m) => m.type === 'event' && (m.event as HqEvent).agent === 'hilo');
    // `at` omitted keeps the current spot, including whose desk.
    bridge.send({ type: 'event', event: { type: 'agent.state', agent: 'rilo', state: 'talking' } });
    await owner.next((m) => m.type === 'event' && (m.event as HqEvent).agent === 'rilo' && (m.event as HqEvent).type === 'agent.state');
    await owner.next((m) => m.type === 'agent.status' && (m.status as { agent: string }).agent === 'rilo');

    const snap = await office();
    const rilo = snap.find((a) => a.agent === 'rilo')!;
    assert.deepEqual([rilo.state, rilo.at, rilo.withAgent, rilo.presence], ['talking', 'other-agent', 'shilo', 'online']);
    const hilo = snap.find((a) => a.agent === 'hilo')!;
    assert.deepEqual([hilo.state, hilo.at, hilo.withAgent], ['working', 'desk', null]);

    const again = await openOwner(h, cookie);
    const hello = await again.next<{ office: OfficeAgent[] }>((m) => m.type === 'hello');
    assert.deepEqual(hello.office, snap);
    await again.close();
  });

  it('guest projection of the real stored office events carries only fixed labels', async () => {
    const { events } = (await (await api('/api/hq/events?type=agent.state,agent.interaction')).json()) as EventsResponse;
    assert.ok(events.length >= 3);
    for (const e of events) {
      const g = projectForGuest(e);
      assert.ok(g, `no guest view for ${e.type}`);
      assert.deepEqual(Object.keys(g).sort(), ['agent', 'at', 'label', 'state', 'toAgent']);
      assert.ok(!JSON.stringify(g).includes('SECRET'));
    }
  });
});

describe('office restore on boot', () => {
  it('rebuilds the scene from the latest stored agent.state per agent', async () => {
    const h = await startHub(
      {},
      {
        before: async (db) => {
          const at = (s: number) => new Date(Date.UTC(2026, 11, 4, 12, 0, s));
          await db.event.createMany({
            data: [
              { type: 'agent.state', agent: 'shilo', payload: { state: 'working', at: 'desk' }, source: 'bridge', createdAt: at(1) },
              { type: 'agent.state', agent: 'shilo', payload: { state: 'talking', at: 'meeting' }, source: 'bridge', createdAt: at(2) },
              { type: 'agent.state', agent: 'milo', targetAgent: 'rilo', payload: { state: 'reviewing', at: 'other-agent' }, source: 'bridge', createdAt: at(3) },
              { type: 'started', agent: 'hilo', payload: {}, source: 'bridge', createdAt: at(4) },
            ],
          });
        },
      },
    );
    try {
      const cookie = await login(h);
      const { agents } = (await (await fetch(`${h.base}/api/hq/office`, { headers: { cookie } })).json()) as OfficeResponse;
      const by = Object.fromEntries(agents.map((a) => [a.agent, [a.state, a.at, a.withAgent]]));
      assert.deepEqual(by, {
        milo: ['reviewing', 'other-agent', 'rilo'],
        shilo: ['talking', 'meeting', null],
        rilo: ['idle', 'desk', null],
        hilo: ['idle', 'desk', null],
        lilo: ['idle', 'desk', null],
      });
      assert.equal(agents.find((a) => a.agent === 'shilo')!.since, '2026-12-04T12:00:02.000Z');
    } finally {
      await h.close();
    }
  });
});

describe('before owner:setup has run', () => {
  let h: Harness;
  before(async () => {
    h = await startHub({}, { owner: false });
  });
  after(() => h.close());

  it('refuses every login (no env owner fallback)', async () => {
    const res = await fetch(`${h.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...OWNER, totp: freshTotp(h) }),
    });
    assert.equal(res.status, 401);
    assert.equal(await h.prisma.user.count(), 0);
  });

  it('still serves health and the page shell', async () => {
    assert.equal((await fetch(`${h.base}/api/health`)).status, 200);
    const page = await fetch(`${h.base}/office`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.equal((await fetch(`${h.base}/api/nope`)).status, 404);
  });
});
