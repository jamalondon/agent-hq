import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EVENT_TYPES, type HqEvent } from '@agent-hq/shared';
import { projectForGuest } from '../../src/events/guest-projection.js';

const SECRET_TITLE = 'Fix SECRET-TITLE payroll export';
const SECRET_SUMMARY = 'secret-summary: rotate the key in vault note XYZ';

function event(overrides: Partial<HqEvent>): HqEvent {
  return {
    id: 42,
    type: 'started',
    agent: 'rilo',
    targetAgent: null,
    board: 'kingdom-brands',
    taskId: 't_deadbeef',
    title: SECRET_TITLE,
    summary: SECRET_SUMMARY,
    payload: {
      fileName: 'payroll-2026.xlsx',
      kb: 'confidential-kb',
      presence: 'busy',
      text: 'chat body',
      state: 'working',
      at: 'other-agent',
      kind: 'chat',
    },
    source: 'bridge',
    createdAt: '2026-12-04T12:00:00.000Z',
    ...overrides,
  };
}

const FORBIDDEN = [SECRET_TITLE, SECRET_SUMMARY, 'payroll', 'confidential-kb', 'chat body', 't_deadbeef', 'kingdom-brands', 'SECRET'];

describe('projectForGuest', () => {
  for (const type of EVENT_TYPES) {
    it(`strips every detail from a ${type} event`, () => {
      const out = projectForGuest(event({ type, targetAgent: 'milo' }));
      assert.ok(out, `expected a projection for ${type}`);
      const json = JSON.stringify(out);
      for (const needle of FORBIDDEN) assert.ok(!json.includes(needle), `${type} leaked "${needle}": ${json}`);
      assert.deepEqual(Object.keys(out).sort(), ['agent', 'at', 'label', 'state', 'toAgent']);
      assert.equal(out.agent, 'rilo');
      assert.equal(out.at, '2026-12-04T12:00:00.000Z');
    });
  }

  it('maps handoff to the target desk only', () => {
    const out = projectForGuest(event({ type: 'handoff', targetAgent: 'shilo' }));
    assert.deepEqual(out, { agent: 'rilo', state: 'handoff', label: 'handing off a task', toAgent: 'shilo', at: '2026-12-04T12:00:00.000Z' });
  });

  it('never sets toAgent for non-handoff events', () => {
    assert.equal(projectForGuest(event({ type: 'done', targetAgent: 'shilo' }))?.toAgent, null);
  });

  it('maps agent.state to a fixed label, visiting desk only when at=other-agent', () => {
    assert.deepEqual(projectForGuest(event({ type: 'agent.state', targetAgent: 'hilo', payload: { state: 'walking', at: 'other-agent' } })), {
      agent: 'rilo',
      state: 'walking',
      label: 'walking around',
      toAgent: 'hilo',
      at: '2026-12-04T12:00:00.000Z',
    });
    assert.equal(projectForGuest(event({ type: 'agent.state', targetAgent: 'hilo', payload: { state: 'working', at: 'desk' } }))?.toAgent, null);
    assert.equal(projectForGuest(event({ type: 'agent.state', payload: { state: 'blocked' } }))?.label, 'stuck on something');
    assert.equal(projectForGuest(event({ type: 'agent.state', payload: { state: 'hacking the planet' } })), null);
    assert.equal(projectForGuest(event({ type: 'agent.state', payload: { state: 'toString' } })), null);
  });

  it('maps agent.interaction kinds and requires a known partner', () => {
    assert.deepEqual(projectForGuest(event({ type: 'agent.interaction', targetAgent: 'milo', payload: { kind: 'review' } })), {
      agent: 'rilo',
      state: 'reviewing',
      label: "reviewing a teammate's work",
      toAgent: 'milo',
      at: '2026-12-04T12:00:00.000Z',
    });
    assert.equal(projectForGuest(event({ type: 'agent.interaction', targetAgent: 'milo', payload: { kind: 'handoff' } }))?.state, 'handoff');
    assert.equal(projectForGuest(event({ type: 'agent.interaction', targetAgent: null, payload: { kind: 'chat' } })), null);
    assert.equal(projectForGuest(event({ type: 'agent.interaction', targetAgent: 'milo', payload: { kind: 'gossip' } })), null);
  });

  it('maps agent.status presence to a generic state', () => {
    assert.equal(projectForGuest(event({ type: 'agent.status', payload: { presence: 'offline' } }))?.state, 'offline');
    assert.equal(projectForGuest(event({ type: 'agent.status', payload: { presence: 'online' } }))?.state, 'idle');
    assert.equal(projectForGuest(event({ type: 'agent.status', payload: { presence: 'weird' } })), null);
  });

  it('returns null for events without a known agent', () => {
    assert.equal(projectForGuest(event({ agent: null })), null);
    assert.equal(projectForGuest(event({ agent: 'mallory' as never })), null);
  });

  it('does not pass through attacker-controlled strings in agent fields', () => {
    const out = projectForGuest(event({ type: 'handoff', targetAgent: '<script>' as never }));
    assert.equal(out?.toAgent, null);
  });
});
