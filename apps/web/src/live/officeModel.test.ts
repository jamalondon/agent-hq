import type { OfficeAgent } from '@agent-hq/shared';
import { describe, expect, it } from 'vitest';
import { ev } from '../test/fixtures';
import { applyServerMessage, emptyOfficeModel } from './officeModel';


const snapshot = (over: Partial<OfficeAgent> = {}): OfficeAgent[] =>
  (['milo', 'shilo', 'rilo', 'hilo', 'lilo'] as const).map((agent) => ({ agent, presence: 'online', state: 'idle', at: 'desk', withAgent: null, since: '2026-12-04T11:00:00.000Z', ...over }));

describe('office model', () => {
  it('starts not loaded with every agent offline at their desk', () => {
    const m = emptyOfficeModel();
    expect(m.loaded).toBe(false);
    expect(Object.values(m.agents).map((a) => [a.presence, a.at])).toEqual(Array(5).fill(['offline', 'desk']));
  });

  it('hello replaces the scene', () => {
    const m = applyServerMessage(emptyOfficeModel(), {
      type: 'hello',
      bridgeConnected: true,
      agents: [{ agent: 'rilo', presence: 'busy', detail: 'reviewing', updatedAt: 'x' }],
      office: snapshot(),
    });
    expect(m.loaded).toBe(true);
    expect(m.bridgeConnected).toBe(true);
    expect(m.agents.rilo.presence).toBe('busy');
    expect(m.status.rilo?.detail).toBe('reviewing');
  });

  it('agent.state moves an agent to another desk and back', () => {
    let m = applyServerMessage(emptyOfficeModel(), { type: 'hello', bridgeConnected: true, agents: [], office: snapshot() });
    m = applyServerMessage(m, { type: 'event', event: ev({ type: 'agent.state', agent: 'milo', targetAgent: 'shilo', payload: { state: 'walking', at: 'other-agent' } }) });
    expect(m.agents.milo).toMatchObject({ state: 'walking', at: 'other-agent', withAgent: 'shilo' });
    // at: null = stay put, only the state changes
    m = applyServerMessage(m, { type: 'event', event: ev({ type: 'agent.state', agent: 'milo', payload: { state: 'talking', at: null } }) });
    expect(m.agents.milo).toMatchObject({ state: 'talking', at: 'other-agent', withAgent: 'shilo' });
    m = applyServerMessage(m, { type: 'event', event: ev({ type: 'agent.state', agent: 'milo', payload: { state: 'working', at: 'desk' } }) });
    expect(m.agents.milo).toMatchObject({ state: 'working', at: 'desk', withAgent: null });
  });

  it('ignores bad agent.state payloads and non-office events', () => {
    const base = applyServerMessage(emptyOfficeModel(), { type: 'hello', bridgeConnected: true, agents: [], office: snapshot() });
    expect(applyServerMessage(base, { type: 'event', event: ev({ type: 'agent.state', agent: 'milo', payload: { state: 'dancing' } }) })).toBe(base);
    expect(applyServerMessage(base, { type: 'event', event: ev({ type: 'done', agent: 'milo' }) })).toBe(base);
    const m = applyServerMessage(base, { type: 'event', event: ev({ type: 'agent.state', agent: 'milo', targetAgent: 'milo', payload: { state: 'walking', at: 'other-agent' } }) });
    expect(m.agents.milo.at).toBe('desk');
  });

  it('agent.status dims one agent; bridge down takes everyone offline', () => {
    let m = applyServerMessage(emptyOfficeModel(), { type: 'hello', bridgeConnected: true, agents: [], office: snapshot() });
    m = applyServerMessage(m, { type: 'agent.status', status: { agent: 'hilo', presence: 'offline', detail: null, updatedAt: 'x' } });
    expect(m.agents.hilo.presence).toBe('offline');
    expect(m.agents.milo.presence).toBe('online');
    m = applyServerMessage(m, { type: 'bridge.status', connected: false });
    expect(m.bridgeConnected).toBe(false);
    expect(Object.values(m.agents).every((a) => a.presence === 'offline')).toBe(true);
  });
});
