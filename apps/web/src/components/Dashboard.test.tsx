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

const office: OfficeAgent[] = (['milo', 'shilo', 'rilo', 'hilo', 'lilo'] as const).map((agent) => ({
  agent,
  presence: 'online',
  state: 'idle',
  at: 'desk',
  withAgent: null,
  since: '2026-12-04T11:00:00.000Z',
}));

function setup(events: ReturnType<typeof ev>[] = []) {
  const { fn } = mockFetch({
    'GET /api/hq/events': () => ({ body: { events, nextBefore: null } }),
    'GET /api/hq/chat/': () => ({ body: { messages: [], hasMore: false } }),
    'GET /api/hq/files': () => ({ body: { files: [] } }),
  });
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
  });

  it('v1.1: one screen; no page tabs, no agent strip; chat dock under the office; sign out', async () => {
    const { onLogout } = setup();
    const user = userEvent.setup();
    expect(screen.queryByRole('tablist', { name: 'Sections' })).toBeNull();
    expect(screen.getByTestId('office-canvas')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Chat' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Message Milo…');
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeInTheDocument();
    expect(document.querySelector('.agent-strip')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onLogout).toHaveBeenCalled();
  });

  it('clicking a blocked card in activity focuses the chat on it with that agent', async () => {
    setup([ev({ type: 'blocked', agent: 'hilo', board: 'personal', taskId: 't_x1', title: 'Sprites', summary: 'NEEDS JAMAL: pick a palette' })]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Hilo is blocked on/ }));
    const bar = screen.getByRole('note', { name: 'Focused card' });
    expect(bar).toHaveTextContent('Sprites');
    expect(bar).toHaveTextContent('NEEDS JAMAL: pick a palette');
    expect(screen.getByRole('radio', { name: /Hilo/ })).toHaveAttribute('aria-checked', 'true');
    const box = screen.getByRole('textbox', { name: 'Message' });
    expect(box).toHaveAttribute('placeholder', 'Message Hilo about “Sprites”…');
    expect(box).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Stop focusing this card' }));
    expect(screen.queryByRole('note', { name: 'Focused card' })).toBeNull();
  });

  it('the office is never hidden, so the scene is created once and kept', async () => {
    setup();
    await vi.waitFor(() => expect(createOfficeGame).toHaveBeenCalledOnce());
    expect(screen.getByTestId('office-canvas').closest('[hidden]')).toBeNull();
  });
});
