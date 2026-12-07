import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OfficeAgent } from '@agent-hq/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HqLive } from '../live/hqLive';
import { HqLiveContext } from '../live/useHq';
import { ev, mockFetch } from '../test/fixtures';
import { Dashboard } from './Dashboard';

// Phaser needs a real canvas; the scene is exercised in the browser. Here we check the wiring.
const { controller, createOfficeGame } = vi.hoisted(() => {
  const controller = { setModel: vi.fn(), interaction: vi.fn(), destroy: vi.fn() };
  return { controller, createOfficeGame: vi.fn(() => controller) };
});
vi.mock('../office/game', () => ({ createOfficeGame }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const office: OfficeAgent[] = (['milo', 'shilo', 'rilo', 'hilo'] as const).map((agent) => ({
  agent,
  presence: 'online',
  state: 'idle',
  at: 'desk',
  withAgent: null,
  since: '2026-12-04T11:00:00.000Z',
}));

function setup() {
  const { fn } = mockFetch({ 'GET /api/hq/events': () => ({ body: { events: [], nextBefore: null } }) });
  vi.stubGlobal('fetch', vi.fn(fn));
  const live = new HqLive({ createSocket: () => ({}) as WebSocket });
  const onLogout = vi.fn();
  render(
    <HqLiveContext.Provider value={live}>
      <Dashboard user={{ id: 'u1', username: 'jamal', role: 'owner' }} onLogout={onLogout} />
    </HqLiveContext.Provider>,
  );
  return { live, onLogout };
}

describe('Dashboard / office', () => {
  it('boots the lazy office scene and pushes snapshot + state changes into it', async () => {
    const { live } = setup();
    await vi.waitFor(() => expect(createOfficeGame).toHaveBeenCalledOnce());
    act(() => live.handle({ type: 'hello', bridgeConnected: true, agents: [], office }));
    expect(controller.setModel).toHaveBeenLastCalledWith(expect.objectContaining({ loaded: true }));
    act(() => live.handle({ type: 'event', event: ev({ type: 'agent.state', agent: 'hilo', payload: { state: 'blocked', at: 'desk' } }) }));
    const last = controller.setModel.mock.calls.at(-1)![0] as { agents: Record<string, OfficeAgent> };
    expect(last.agents.hilo!.state).toBe('blocked');
    expect(screen.getByText('blocked').closest('li')).toHaveClass('blocked');
  });

  it('plays live agent.interaction events as one-shot animations', async () => {
    const { live } = setup();
    await vi.waitFor(() => expect(createOfficeGame).toHaveBeenCalled());
    act(() => live.handle({ type: 'event', event: ev({ type: 'agent.interaction', agent: 'milo', targetAgent: 'shilo', payload: { kind: 'handoff' } }) }));
    expect(controller.interaction).toHaveBeenCalledWith('milo', 'shilo', 'handoff');
    act(() => live.handle({ type: 'event', event: ev({ type: 'agent.interaction', agent: 'milo', targetAgent: 'shilo', payload: { kind: 'bogus' } }) }));
    expect(controller.interaction).toHaveBeenCalledOnce();
  });

  it('shows connection + bridge status, and presence for each agent', async () => {
    const { live } = setup();
    expect(screen.getByRole('status')).toHaveTextContent('Connecting');
    act(() => {
      (live as unknown as { conn: string }).conn = 'open';
      live.handle({ type: 'hello', bridgeConnected: false, agents: [], office });
    });
    expect(screen.getByRole('status')).toHaveTextContent('Dell offline');
    act(() => live.handle({ type: 'bridge.status', connected: true }));
    expect(screen.getByRole('status')).toHaveTextContent('Live');
    act(() => live.handle({ type: 'agent.status', status: { agent: 'rilo', presence: 'busy', detail: 'Reviewing hub', updatedAt: 'x' } }));
    expect(screen.getByText('Reviewing hub')).toBeInTheDocument();
  });

  it('has chat (one tab per agent) and files stubs, and a sign-out button', async () => {
    const { onLogout } = setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Chat' }));
    const agentTabs = screen.getByRole('tablist', { name: 'Agents' });
    expect(agentTabs.querySelectorAll('[role=tab]')).toHaveLength(4);
    await user.click(screen.getByRole('tab', { name: /Hilo/ }));
    expect(screen.getByRole('heading', { name: 'Chat with Hilo' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Files' }));
    expect(screen.getByRole('heading', { name: 'Files' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onLogout).toHaveBeenCalled();
  });
});
