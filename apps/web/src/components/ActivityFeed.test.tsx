import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HqLive } from '../live/hqLive';
import { HqLiveContext } from '../live/useHq';
import { ev, mockFetch } from '../test/fixtures';
import { ActivityFeed, typesFor } from './ActivityFeed';

afterEach(() => vi.unstubAllGlobals());

function setup(events = [ev({ type: 'started', agent: 'rilo', title: 'Hub review' })]) {
  const { fn, calls } = mockFetch({ 'GET /api/hq/events': () => ({ body: { events, nextBefore: null } }) });
  vi.stubGlobal('fetch', vi.fn(fn));
  const live = new HqLive({ createSocket: () => ({}) as WebSocket });
  render(
    <HqLiveContext.Provider value={live}>
      <ActivityFeed />
    </HqLiveContext.Provider>,
  );
  return { live, calls };
}

describe('ActivityFeed', () => {
  it('loads work activity (no office-motion noise) and renders readable lines', async () => {
    const { calls } = setup();
    expect(await screen.findByText('Rilo started “Hub review”')).toBeInTheDocument();
    const url = new URL(calls[0]!.url, 'http://x');
    const types = url.searchParams.get('type')!.split(',');
    expect(types).toContain('blocked');
    expect(types).not.toContain('agent.state');
    expect(url.searchParams.get('limit')).toBe('50');
  });

  it('highlights blocked and needs_approval items', async () => {
    setup([
      ev({ type: 'blocked', agent: 'hilo', title: 'Sprites', summary: 'Waiting on quota' }),
      ev({ type: 'needs_approval', agent: 'milo', title: 'Deploy' }),
      ev({ type: 'done', agent: 'shilo', title: 'Login' }),
    ]);
    const blocked = (await screen.findByText(/Hilo is blocked on/)).closest('li')!;
    expect(blocked).toHaveClass('alert');
    expect(within(blocked).getByText('Blocked')).toBeInTheDocument();
    expect(within(blocked).getByText('Waiting on quota')).toBeInTheDocument();
    expect(screen.getByText(/Milo needs your approval/).closest('li')).toHaveClass('alert', 'needs_approval');
    expect(screen.getByText(/Shilo finished/).closest('li')).not.toHaveClass('alert');
    expect(screen.getByRole('button', { name: '2 need you' })).toBeInTheDocument();
  });

  it('re-queries the hub when filters change', async () => {
    const { calls } = setup();
    await screen.findByText(/Rilo started/);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Filter by agent'), 'hilo');
    await waitFor(() => expect(calls.at(-1)!.url).toContain('agent=hilo'));
    await user.selectOptions(screen.getByLabelText('Filter by type'), 'alerts');
    await waitFor(() => expect(decodeURIComponent(calls.at(-1)!.url)).toContain('type=blocked,needs_approval'));
  });

  it('prepends live events that match the filter and skips office motion', async () => {
    const { live } = setup();
    await screen.findByText(/Rilo started/);
    act(() => {
      live.handle({ type: 'event', event: ev({ type: 'agent.state', agent: 'milo', payload: { state: 'walking', at: 'desk' } }) });
      live.handle({ type: 'event', event: ev({ type: 'handoff', agent: 'milo', targetAgent: 'shilo', title: 'Web dashboard' }) });
    });
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Milo handed “Web dashboard” to Shilo');
    expect(screen.queryByText(/Milo is walking/)).not.toBeInTheDocument();
  });

  it('never shows Kingdom Brands titles (hub strips them) — falls back to generic text', async () => {
    setup([ev({ type: 'started', agent: 'rilo', board: 'kingdom-brands', title: null })]);
    expect(await screen.findByText('Rilo started a Kingdom Brands card')).toBeInTheDocument();
  });

  it('typesFor maps filters to hub type lists', () => {
    expect(typesFor('all')).toBeUndefined();
    expect(typesFor('done')).toEqual(['done']);
  });
});
