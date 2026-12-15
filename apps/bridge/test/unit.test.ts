import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RawKanbanEvent } from '../src/kanban.js';
import { agentFromProfile, homeStates, mapKanbanEvent } from '../src/kanban.js';
import { OfficeModel, VISIT_TIMING, type Timers } from '../src/office.js';
import { parseStreamJson, agentEnv, framePrompt } from '../src/chat.js';
import { loadConfig, ConfigError, bridgeWsUrl } from '../src/config.js';
import { safeName } from '../src/files.js';
import { TOKEN } from './helpers.js';

function ev(kind: string, over: Partial<RawKanbanEvent> = {}): RawKanbanEvent {
  return {
    id: 1,
    taskId: 't_abc123',
    kind,
    payload: {},
    createdAt: 1_796_400_000,
    runProfile: null,
    assignee: 'rilo',
    title: 'Secret card title',
    createdBy: 'default',
    ...over,
  };
}

describe('kanban mapping', () => {
  it('maps profiles to agents (default = milo)', () => {
    assert.equal(agentFromProfile('default'), 'milo');
    assert.equal(agentFromProfile('shilo'), 'shilo');
    assert.equal(agentFromProfile('lilo'), 'lilo');
    assert.equal(agentFromProfile('stranger'), null);
    assert.equal(agentFromProfile(null), null);
  });

  it('created by another agent = task.created + handoff + interaction', () => {
    const m = mapKanbanEvent('personal', ev('created', { payload: { assignee: 'rilo' } }));
    assert.deepEqual(
      m.tasks.map((t) => [t.type, t.agent, t.targetAgent ?? null]),
      [
        ['task.created', 'rilo', null],
        ['handoff', 'milo', 'rilo'],
      ],
    );
    assert.equal(m.tasks[0]?.title, 'Secret card title');
    assert.deepEqual(m.interactions, [{ from: 'milo', to: 'rilo', kind: 'handoff' }]);
  });

  it('kingdom-brands never sends title, summary or payload', () => {
    const kinds = ['created', 'claimed', 'review_requested', 'blocked', 'completed', 'changes_requested'];
    for (const kind of kinds) {
      const m = mapKanbanEvent(
        'kingdom-brands',
        ev(kind, {
          runProfile: 'rilo',
          payload: { summary: 'client secret plan', reason: 'NEEDS JAMAL: x', implementer: 'rilo', reviewer: 'default' },
        }),
      );
      for (const t of m.tasks) {
        assert.equal(t.title, undefined, kind);
        assert.equal(t.summary, undefined, kind);
        assert.equal(t.payload, undefined, kind);
        assert.equal(t.taskId, 't_abc123');
        assert.equal(t.board, 'kingdom-brands');
      }
      assert.ok(!JSON.stringify(m).includes('secret'), kind);
    }
  });

  it('a card assigned to lilo maps to agent lilo', () => {
    const m = mapKanbanEvent('personal', ev('created', { assignee: 'lilo', payload: { assignee: 'lilo' } }));
    assert.equal(m.tasks[0]?.type, 'task.created');
    assert.equal(m.tasks[0]?.agent, 'lilo');
    assert.equal(mapKanbanEvent('personal', ev('claimed', { runProfile: 'lilo' })).tasks[0]?.agent, 'lilo');
  });

  it('claimed -> started by the run profile; completed -> done', () => {
    assert.equal(mapKanbanEvent('personal', ev('claimed', { runProfile: 'shilo' })).tasks[0]?.agent, 'shilo');
    const done = mapKanbanEvent('personal', ev('completed', { runProfile: 'rilo', payload: { summary: 'line one\nline two' } }));
    assert.equal(done.tasks[0]?.type, 'done');
    assert.equal(done.tasks[0]?.summary, 'line one');
  });

  it('review to an agent = handoff + review walk; no agent reviewer = needs_approval', () => {
    const r = mapKanbanEvent('personal', ev('review_requested', { payload: { implementer: 'rilo', reviewer: 'default', summary: 's' } }));
    assert.equal(r.tasks[0]?.type, 'handoff');
    assert.equal(r.tasks[0]?.targetAgent, 'milo');
    assert.deepEqual(r.interactions, [{ from: 'rilo', to: 'milo', kind: 'review' }]);
    const h = mapKanbanEvent('personal', ev('review_requested', { payload: { implementer: 'rilo', reviewer: null } }));
    assert.equal(h.tasks[0]?.type, 'needs_approval');
    assert.equal(h.interactions.length, 0);
  });

  it('blocked: NEEDS JAMAL / needs_input -> needs_approval, else blocked', () => {
    assert.equal(mapKanbanEvent('personal', ev('blocked', { payload: { reason: 'NEEDS JAMAL: run x' } })).tasks[0]?.type, 'needs_approval');
    assert.equal(mapKanbanEvent('personal', ev('blocked', { payload: { reason: 'r', kind: 'needs_input' } })).tasks[0]?.type, 'needs_approval');
    assert.equal(mapKanbanEvent('personal', ev('blocked', { payload: { reason: 'flaky', kind: 'transient' } })).tasks[0]?.type, 'blocked');
  });

  it('comment by another agent = chat interaction, no task event', () => {
    const m = mapKanbanEvent('personal', ev('commented', { payload: { author: 'shilo' } }));
    assert.equal(m.tasks.length, 0);
    assert.deepEqual(m.interactions, [{ from: 'shilo', to: 'rilo', kind: 'chat' }]);
    assert.equal(mapKanbanEvent('personal', ev('commented', { payload: { author: 'rilo' } })).interactions.length, 0);
  });

  it('home states: working beats blocked; review runs show reviewing', () => {
    const h = homeStates([
      { running: [{ profile: 'rilo', review: false }, { profile: 'default', review: true }], blocked: ['rilo', 'hilo'] },
      { running: [], blocked: [] },
    ]);
    assert.equal(h.get('rilo'), 'working');
    assert.equal(h.get('milo'), 'reviewing');
    assert.equal(h.get('hilo'), 'blocked');
    assert.equal(h.get('shilo'), undefined);
  });
});

class FakeTimers implements Timers {
  private q: { at: number; fn: () => void; id: number }[] = [];
  private now = 0;
  private n = 0;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.n;
    this.q.push({ at: this.now + ms, fn, id });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.q = this.q.filter((t) => t.id !== h);
  }
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      this.q.sort((a, b) => a.at - b.at);
      const t = this.q[0];
      if (!t || t.at > end) break;
      this.q.shift();
      this.now = t.at;
      t.fn();
    }
    this.now = end;
  }
}

describe('office model', () => {
  it('emits state only on change; visit = walk -> talk -> back home', () => {
    const out: Record<string, unknown>[] = [];
    const t = new FakeTimers();
    const o = new OfficeModel((e) => out.push(e as unknown as Record<string, unknown>), t);
    o.setHome('rilo', 'working');
    o.setHome('rilo', 'working');
    assert.equal(out.length, 1);
    out.length = 0;
    o.interact('rilo', 'milo', 'review');
    assert.deepEqual(
      out.map((e) => [e.type, e.state ?? e.kind, e.withAgent ?? e.to]),
      [
        ['agent.interaction', 'review', 'milo'],
        ['agent.state', 'walking', 'milo'],
      ],
    );
    o.setHome('rilo', 'idle'); // home changes mid-visit: not shown yet
    t.advance(VISIT_TIMING.walkMs);
    t.advance(VISIT_TIMING.talkMs);
    assert.deepEqual(
      out.slice(2).map((e) => [e.state, e.at]),
      [
        ['talking', 'other-agent'],
        ['idle', 'desk'],
      ],
    );
  });

  it('resync re-sends every agent', () => {
    const out: unknown[] = [];
    const o = new OfficeModel((e) => out.push(e), new FakeTimers());
    o.resync();
    assert.equal(out.length, 5);
  });
});

describe('chat helpers', () => {
  it('parses stream-json result text, falls back to text chunks', () => {
    const r = parseStreamJson(
      ['{"type":"system","subtype":"init"}', '{"type":"text","text":"he"}', '{"type":"text","text":"llo"}', '{"type":"result","exit_code":0,"text":"hello"}'].join('\n'),
    );
    assert.equal(r.text, 'hello');
    assert.equal(parseStreamJson('noise\n{"type":"text","text":"a"}\n{"type":"text","text":"b"}').text, 'ab');
  });

  it('agent env drops the bridge token and HERMES_* worker vars', () => {
    const env = agentEnv({ PATH: '/bin', HOME: '/h', BRIDGE_TOKEN: 'x', HERMES_KANBAN_TASK: 't', HUB_URL: 'u', HERMES_API_KEY: 'k', HERMES_DASHBOARD_TOKEN: 'd' });
    assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH']);
  });

  it('frame keeps the owner text verbatim after the header', () => {
    const p = framePrompt('rilo', "it's $(rm -rf /) `x`", '/home/milo/HQ');
    assert.ok(p.endsWith("\n\nit's $(rm -rf /) `x`"));
    assert.ok(p.includes('/home/milo/HQ/Outbox/rilo/'));
  });

  it('frame names the focused card and attached file paths (v1.1)', () => {
    const p = framePrompt('rilo', 'can you fix it?', '/home/milo/HQ', {
      topic: { taskId: 't_abc', board: 'personal', title: 'Deploy ]\n[ fails' },
      files: [
        { name: 'log.txt', path: '/home/milo/HQ/Inbox/2026-12-07/log.txt' },
        { name: 'big.zip', path: null },
      ],
    });
    assert.ok(p.includes('card t_abc on board personal "Deploy fails"'));
    assert.ok(p.includes('hermes kanban show t_abc --board personal'));
    assert.ok(p.includes('[Attached file: /home/milo/HQ/Inbox/2026-12-07/log.txt]'));
    assert.ok(p.includes('"big.zip" is still being copied'));
    assert.ok(p.endsWith('\n\ncan you fix it?'));
    assert.equal(framePrompt('milo', 'hi', '/h').split('\n').length, 3);
  });
});

describe('config', () => {
  it('requires HUB_URL and a 32+ char token', () => {
    assert.throws(() => loadConfig({}), ConfigError);
    assert.throws(() => loadConfig({ HUB_URL: 'https://x.dev', BRIDGE_TOKEN: 'short' }), ConfigError);
    const c = loadConfig({ HUB_URL: 'https://x.dev/', BRIDGE_TOKEN: TOKEN, HOME: '/home/u' });
    assert.equal(c.hubUrl, 'https://x.dev');
    assert.deepEqual(c.boards, ['personal', 'kingdom-brands']);
    assert.equal(c.statusIntervalMs, 60_000);
    assert.equal(bridgeWsUrl('https://x.dev'), 'wss://x.dev/bridge');
    assert.equal(bridgeWsUrl('http://127.0.0.1:3000'), 'ws://127.0.0.1:3000/bridge');
  });
});

describe('file names', () => {
  it('strips paths and leading dots', () => {
    assert.equal(safeName('../../etc/passwd'), 'passwd');
    assert.equal(safeName('..\\..\\x.txt'), 'x.txt');
    assert.equal(safeName('.bashrc'), 'bashrc');
    assert.equal(safeName(''), 'file');
  });
});
