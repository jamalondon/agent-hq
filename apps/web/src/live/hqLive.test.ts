import type { OwnerServerMessage } from '@agent-hq/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HqLive } from './hqLive';
import { ev } from '../test/fixtures';

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  push(msg: OwnerServerMessage) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

describe('HqLive', () => {
  beforeEach(() => {
    FakeSocket.all = [];
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const make = (extra: Partial<ConstructorParameters<typeof HqLive>[0]> = {}) =>
    new HqLive({ createSocket: (url) => new FakeSocket(url) as unknown as WebSocket, fetchMissed: async () => [], ...extra });

  it('connects to /ws, applies hello and forwards events', () => {
    const live = make();
    const seen: number[] = [];
    live.onEvent(({ event, live: isLive }) => isLive && seen.push(event.id));
    live.start();
    const s = FakeSocket.all[0]!;
    expect(s.url).toBe('/ws');
    expect(live.getConnection()).toBe('connecting');
    s.open();
    expect(live.getConnection()).toBe('open');
    s.push({ type: 'hello', bridgeConnected: true, agents: [], office: [] });
    expect(live.getModel().loaded).toBe(true);
    const e = ev({ type: 'started', agent: 'rilo' });
    s.push({ type: 'event', event: e });
    expect(seen).toEqual([e.id]);
    live.stop();
  });

  it('reconnects with backoff and catches up missed events after the last id', async () => {
    const missed = ev({ type: 'done', agent: 'milo' });
    const fetchMissed = vi.fn(async () => [missed]);
    const live = make({ fetchMissed });
    const caught: Array<[number, boolean]> = [];
    live.onEvent(({ event, live: isLive }) => caught.push([event.id, isLive]));
    live.start();
    FakeSocket.all[0]!.open();
    live.noteEventId(41);
    FakeSocket.all[0]!.drop();
    expect(live.getConnection()).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1100);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1]!.open();
    await vi.runOnlyPendingTimersAsync();
    expect(fetchMissed).toHaveBeenCalledWith(41);
    expect(caught).toContainEqual([missed.id, false]);
    live.stop();
  });

  it('stops and signals sign-out on close 4401', () => {
    const onSessionEnded = vi.fn();
    const live = make({ onSessionEnded });
    live.start();
    FakeSocket.all[0]!.open();
    FakeSocket.all[0]!.drop(4401);
    expect(onSessionEnded).toHaveBeenCalledOnce();
    expect(live.getConnection()).toBe('closed');
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('sends an app-level ping while open', () => {
    const live = make();
    live.start();
    FakeSocket.all[0]!.open();
    vi.advanceTimersByTime(25_000);
    expect(FakeSocket.all[0]!.sent).toContain(JSON.stringify({ type: 'ping' }));
    live.stop();
  });
});
