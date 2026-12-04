import WebSocket from 'ws';
import { BRIDGE_HEARTBEAT, WS_CLOSE, type BridgeToHubMessage, type HubToBridgeMessage } from '@agent-hq/shared';
import { errMsg, log } from './state.js';

export interface HubClientOptions {
  url: string;
  token: string;
  version: string;
  reconnectMinMs: number;
  reconnectMaxMs: number;
  /** Max messages buffered while offline. Oldest are dropped first. */
  maxQueue?: number;
  onMessage: (msg: HubToBridgeMessage) => void;
  /** Called after every successful (re)connect, once `hello` is sent. */
  onConnected?: () => void;
  onDisconnected?: () => void;
}

/**
 * Outbound-only WebSocket to the hub's /bridge with Bearer auth.
 * Reconnects with exponential backoff + jitter, sends heartbeats, and buffers
 * messages while offline (heartbeats and agent.status are never buffered: status is re-sent on connect).
 */
export class HubClient {
  private ws: WebSocket | null = null;
  private queue: BridgeToHubMessage[] = [];
  private attempt = 0;
  private stopped = true;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private lastSeen = 0;
  private heartbeatIntervalMs: number = BRIDGE_HEARTBEAT.intervalMs;
  private heartbeatTimeoutMs: number = BRIDGE_HEARTBEAT.timeoutMs;
  private readonly maxQueue: number;

  constructor(private readonly opts: HubClientOptions) {
    this.maxQueue = opts.maxQueue ?? 1_000;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  get queued(): number {
    return this.queue.length;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.removeAllListeners();
      ws.on('error', () => undefined);
      ws.close(1000, 'bridge stopping');
      setTimeout(() => ws.terminate(), 1_000).unref();
    }
  }

  /** Send now, or buffer until the next connect. */
  send(msg: BridgeToHubMessage): void {
    if (this.connected) {
      this.raw(msg);
      return;
    }
    if (msg.type === 'heartbeat' || msg.type === 'agent.status') return;
    this.queue.push(msg);
    if (this.queue.length > this.maxQueue) this.queue.splice(0, this.queue.length - this.maxQueue);
  }

  private raw(msg: BridgeToHubMessage): void {
    this.ws?.send(JSON.stringify(msg));
  }

  private connect(): void {
    if (this.stopped) return;
    const ws = new WebSocket(this.opts.url, {
      headers: { Authorization: `Bearer ${this.opts.token}` },
      handshakeTimeout: 15_000,
    });
    this.ws = ws;

    ws.on('open', () => {
      if (this.ws !== ws) return;
      log.info('hub connected');
      this.lastSeen = Date.now();
      this.raw({ type: 'hello', version: this.opts.version });
      const backlog = this.queue.splice(0);
      for (const m of backlog) this.raw(m);
      if (backlog.length) log.info(`flushed ${backlog.length} buffered message(s)`);
      this.startHeartbeat();
      // Only reset the backoff once the connection proved stable.
      this.stableTimer = setTimeout(() => (this.attempt = 0), 30_000);
      this.opts.onConnected?.();
    });

    ws.on('message', (data) => {
      if (this.ws !== ws) return;
      this.lastSeen = Date.now();
      let msg: HubToBridgeMessage;
      try {
        msg = JSON.parse(String(data)) as HubToBridgeMessage;
      } catch {
        log.warn('hub sent invalid JSON');
        return;
      }
      if (msg.type === 'welcome') {
        this.heartbeatIntervalMs = msg.heartbeatIntervalMs || this.heartbeatIntervalMs;
        this.heartbeatTimeoutMs = msg.heartbeatTimeoutMs || this.heartbeatTimeoutMs;
        this.startHeartbeat();
      } else if (msg.type === 'error') {
        log.warn(`hub error: ${msg.message}`);
      }
      try {
        this.opts.onMessage(msg);
      } catch (err) {
        log.error(`message handler failed: ${errMsg(err)}`);
      }
    });

    ws.on('unexpected-response', (_req, res) => {
      log.warn(`hub refused the bridge: HTTP ${res.statusCode}${res.statusCode === 401 ? ' (check BRIDGE_TOKEN)' : ''}`);
      ws.terminate();
    });

    ws.on('error', (err) => {
      if (this.ws === ws) log.warn(`hub socket error: ${errMsg(err)}`);
    });

    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      this.opts.onDisconnected?.();
      if (this.stopped) return;
      if (code === WS_CLOSE.replaced) {
        // Another bridge took over. Don't fight it: wait the max backoff.
        log.warn('replaced by another bridge connection; backing off');
        this.attempt = Math.max(this.attempt, 30);
      }
      this.scheduleReconnect(code);
    });
  }

  private scheduleReconnect(code: number): void {
    const { reconnectMinMs: min, reconnectMaxMs: max } = this.opts;
    const base = Math.min(max, min * 2 ** Math.min(this.attempt, 30));
    const delay = Math.round(base / 2 + Math.random() * (base / 2));
    this.attempt++;
    log.info(`hub disconnected (code ${code}); reconnecting in ${delay} ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastSeen > this.heartbeatTimeoutMs) {
        log.warn('no word from the hub; dropping the connection');
        ws.terminate();
        return;
      }
      this.raw({ type: 'heartbeat', ts: Date.now() });
    }, this.heartbeatIntervalMs);
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.heartbeatTimer = null;
    this.stableTimer = null;
  }
}
