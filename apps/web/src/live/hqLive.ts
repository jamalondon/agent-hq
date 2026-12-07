import { WS_CLOSE, WS_PATHS, type HqEvent, type OwnerServerMessage } from '@agent-hq/shared';
import { getEvents } from '../api';
import { applyServerMessage, emptyOfficeModel, type OfficeModel } from './officeModel';

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface LiveEvent {
  event: HqEvent;
  /** False for events fetched while catching up after a reconnect (don't replay one-shot animations). */
  live: boolean;
}

type Listener = () => void;
type EventListener = (e: LiveEvent) => void;
type MessageListener = (m: OwnerServerMessage) => void;

export interface HqLiveOptions {
  /** Build the socket (tests inject a fake). */
  createSocket?: (url: string) => WebSocket;
  /** Fetch missed events after a reconnect. */
  fetchMissed?: (afterId: number) => Promise<HqEvent[]>;
  /** Called once when the hub closes the socket with 4401 (logged out / session expired). */
  onSessionEnded?: () => void;
}

const MAX_BACKOFF_MS = 30_000;
const PING_EVERY_MS = 25_000;

function defaultUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${WS_PATHS.owner}`;
}

async function defaultFetchMissed(afterId: number): Promise<HqEvent[]> {
  const out: HqEvent[] = [];
  // `after` returns newest first; page until we have everything newer than afterId (cap 1000).
  let before: number | undefined;
  for (let i = 0; i < 5; i++) {
    const res = await getEvents({ after: afterId, before, limit: 200 });
    out.push(...res.events);
    if (res.nextBefore === null || res.events.length < 200) break;
    before = res.nextBefore;
  }
  return out.sort((a, b) => a.id - b.id);
}

/**
 * The owner's live connection to the hub (/ws): keeps the office model current, re-connects with
 * backoff, catches up missed events over REST, and fans events out to the feed and the scene.
 * Framework-free so it is easy to test; React reads it through useSyncExternalStore.
 */
export class HqLive {
  private ws: WebSocket | null = null;
  private model: OfficeModel = emptyOfficeModel();
  private conn: ConnectionState = 'connecting';
  private listeners = new Set<Listener>();
  private eventListeners = new Set<EventListener>();
  private messageListeners = new Set<MessageListener>();
  private attempts = 0;
  private everOpened = false;
  private lastEventId: number | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private readonly createSocket: (url: string) => WebSocket;
  private readonly fetchMissed: (afterId: number) => Promise<HqEvent[]>;

  constructor(private readonly opts: HqLiveOptions = {}) {
    this.createSocket = opts.createSocket ?? ((url) => new WebSocket(url));
    this.fetchMissed = opts.fetchMissed ?? defaultFetchMissed;
  }

  getModel = (): OfficeModel => this.model;
  getConnection = (): ConnectionState => this.conn;

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  onEvent(fn: EventListener): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  /** Every raw server message (chat.*, file.*); the chat dock uses this. */
  onMessage(fn: MessageListener): () => void {
    this.messageListeners.add(fn);
    return () => this.messageListeners.delete(fn);
  }

  /** The feed tells us the newest id it loaded over REST, so a reconnect can catch up from there. */
  noteEventId(id: number): void {
    if (this.lastEventId === null || id > this.lastEventId) this.lastEventId = id;
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.retryTimer = null;
    this.pingTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState <= 1) ws.close(1000, 'bye');
    this.setConn('closed');
  }

  private setConn(c: ConnectionState): void {
    if (this.conn === c) return;
    this.conn = c;
    this.emit();
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private open(): void {
    if (this.stopped) return;
    this.setConn(this.everOpened ? 'reconnecting' : 'connecting');
    let ws: WebSocket;
    try {
      ws = this.createSocket(this.opts.createSocket ? WS_PATHS.owner : defaultUrl());
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      const reconnect = this.everOpened;
      this.everOpened = true;
      this.attempts = 0;
      this.setConn('open');
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping' }));
      }, PING_EVERY_MS);
      if (reconnect && this.lastEventId !== null) void this.catchUp(this.lastEventId);
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (this.ws !== ws) return;
      let msg: OwnerServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as OwnerServerMessage;
      } catch {
        return;
      }
      this.handle(msg);
    };
    ws.onclose = (ev: CloseEvent) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (ev.code === WS_CLOSE.sessionEnded) {
        this.stopped = true;
        this.setConn('closed');
        this.opts.onSessionEnded?.();
        return;
      }
      this.scheduleRetry();
    };
    ws.onerror = () => {
      // onclose follows; nothing else to do.
    };
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    this.setConn('reconnecting');
    const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempts);
    this.attempts++;
    const delay = base / 2 + Math.random() * (base / 2);
    this.retryTimer = setTimeout(() => this.open(), delay);
  }

  private async catchUp(afterId: number): Promise<void> {
    try {
      const missed = await this.fetchMissed(afterId);
      for (const event of missed) this.deliverEvent(event, false);
    } catch {
      // Best effort; the snapshot in `hello` already fixed the scene.
    }
  }

  private deliverEvent(event: HqEvent, live: boolean): void {
    this.noteEventId(event.id);
    for (const fn of this.eventListeners) fn({ event, live });
  }

  /** Exposed for tests. */
  handle(msg: OwnerServerMessage): void {
    const next = applyServerMessage(this.model, msg);
    if (next !== this.model) {
      this.model = next;
      this.emit();
    }
    if (msg.type === 'event') this.deliverEvent(msg.event, true);
    for (const fn of this.messageListeners) fn(msg);
  }
}
