import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import WebSocket, { WebSocketServer } from 'ws';
import { z } from 'zod';
import {
  AGENT_IDS,
  AGENT_PRESENCES,
  BRIDGE_HEARTBEAT,
  WS_CLOSE,
  WS_PATHS,
  type HubToBridgeMessage,
} from '@agent-hq/shared';
import { AgentsService } from '../agents/agents.service.js';
import { AuthService } from '../auth/auth.service.js';
import { bearerMatches, originAllowed, readSessionToken } from '../auth/http-auth.js';
import { ChatService } from '../chat/chat.service.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { EventRejected, normalizeBridgeEvent } from '../events/event-input.js';
import { EventsService } from '../events/events.service.js';
import { BridgeConnection } from './bridge-connection.js';
import { OwnerBroadcaster } from './owner-broadcaster.js';

const MAX_OWNER_FRAME = 4 * 1024;
const MAX_BRIDGE_FRAME = 256 * 1024;

const bridgeMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), version: z.string().max(64) }),
  z.object({ type: z.literal('heartbeat'), ts: z.number() }),
  z.object({ type: z.literal('event'), event: z.unknown() }),
  z.object({
    type: z.literal('agent.status'),
    agent: z.enum(AGENT_IDS),
    presence: z.enum(AGENT_PRESENCES),
    detail: z.string().nullish(),
  }),
  z.object({ type: z.literal('chat.ack'), messageId: z.number().int().positive() }),
  z.object({
    type: z.literal('chat.reply'),
    agent: z.enum(AGENT_IDS),
    text: z.string().min(1),
    replyToId: z.number().int().positive().nullish(),
  }),
  z.object({ type: z.literal('chat.error'), messageId: z.number().int().positive(), error: z.string() }),
]);

function reject(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/**
 * Raw `ws` upgrade handling for both sockets (no socket.io):
 *  - /ws      owner live feed, auth = hq_session cookie (+ Origin check against CSWSH)
 *  - /bridge  Dell bridge, auth = Authorization: Bearer <BRIDGE_TOKEN>, one at a time
 */
@Injectable()
export class RealtimeGateway implements OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeGateway.name);
  private readonly ownerWss = new WebSocketServer({ noServer: true, maxPayload: MAX_OWNER_FRAME });
  private readonly bridgeWss = new WebSocketServer({ noServer: true, maxPayload: MAX_BRIDGE_FRAME });
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  private lastBridgeBeat = 0;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly auth: AuthService,
    private readonly owners: OwnerBroadcaster,
    private readonly bridge: BridgeConnection,
    private readonly agents: AgentsService,
    private readonly chat: ChatService,
    private readonly events: EventsService,
  ) {}

  attach(server: Server): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on('error', () => socket.destroy());
      const path = new URL(req.url ?? '/', 'http://hub').pathname;
      if (path === WS_PATHS.owner) void this.upgradeOwner(req, socket, head);
      else if (path === WS_PATHS.bridge) this.upgradeBridge(req, socket, head);
      else reject(socket, 404, 'Not Found');
    });
    this.sweepTimer = setInterval(() => this.owners.sweepExpired(), 60_000);
    this.sweepTimer.unref();
  }

  // ---------------- owner ----------------

  private async upgradeOwner(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (!originAllowed(req, this.config.ALLOWED_ORIGINS)) return reject(socket, 403, 'Forbidden');
    const session = await this.auth.validateSession(readSessionToken(req)).catch(() => null);
    if (!session || session.user.role !== 'owner') return reject(socket, 401, 'Unauthorized');
    this.ownerWss.handleUpgrade(req, socket, head, (ws) => {
      const remove = this.owners.add(ws, session.sessionId, session.expiresAt);
      ws.on('close', remove);
      ws.on('error', () => ws.terminate());
      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(String(data)) as { type?: unknown };
          if (msg.type === 'ping') this.owners.send(ws, { type: 'pong' });
        } catch {
          /* ignore junk from the browser */
        }
      });
      this.owners.send(ws, {
        type: 'hello',
        bridgeConnected: this.bridge.connected,
        agents: this.agents.list(),
        office: this.agents.office(),
      });
    });
  }

  // ---------------- bridge ----------------

  private upgradeBridge(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (!bearerMatches(req, this.config.BRIDGE_TOKEN)) return reject(socket, 401, 'Unauthorized');
    this.bridgeWss.handleUpgrade(req, socket, head, (ws) => this.onBridge(ws));
  }

  private onBridge(ws: WebSocket): void {
    const previous = this.bridge.current;
    this.bridge.set(ws);
    if (previous) previous.close(WS_CLOSE.replaced, 'replaced by a newer bridge');
    this.logger.log('Bridge connected');
    this.lastBridgeBeat = Date.now();
    this.startHeartbeatWatch();

    const send = (m: HubToBridgeMessage) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
    send({ type: 'welcome', heartbeatIntervalMs: BRIDGE_HEARTBEAT.intervalMs, heartbeatTimeoutMs: this.config.BRIDGE_HEARTBEAT_TIMEOUT_MS });
    this.owners.broadcast({ type: 'bridge.status', connected: true });

    // Serialize handling so a reply is never processed before its ack.
    let queue = Promise.resolve();
    ws.on('message', (data) => {
      if (this.bridge.current === ws) this.lastBridgeBeat = Date.now();
      queue = queue.then(() => this.handleBridgeMessage(ws, String(data), send)).catch((err: unknown) => {
        this.logger.error(`bridge message failed: ${err instanceof Error ? err.message : String(err)}`);
        send({ type: 'error', message: 'internal error' });
      });
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => void this.onBridgeClosed(ws));

    queue = queue.then(async () => {
      const n = await this.chat.flushPending();
      if (n) this.logger.log(`Flushed ${n} pending chat message(s) to the bridge`);
    });
  }

  private async onBridgeClosed(ws: WebSocket): Promise<void> {
    if (this.bridge.current !== ws) return; // replaced; the new one owns state
    this.bridge.set(null);
    this.stopHeartbeatWatch();
    this.logger.warn('Bridge disconnected');
    this.owners.broadcast({ type: 'bridge.status', connected: false });
    await this.agents.markAllOffline().catch((err: unknown) => this.logger.error(String(err)));
  }

  private async handleBridgeMessage(ws: WebSocket, raw: string, send: (m: HubToBridgeMessage) => unknown): Promise<void> {
    if (this.bridge.current !== ws) return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      send({ type: 'error', message: 'invalid JSON' });
      return;
    }
    const parsed = bridgeMessage.safeParse(json);
    if (!parsed.success) {
      send({ type: 'error', message: `invalid message: ${parsed.error.issues[0]?.message ?? 'unknown'}` });
      return;
    }
    const msg = parsed.data;
    switch (msg.type) {
      case 'hello':
        this.logger.log(`Bridge hello (version ${msg.version})`);
        return;
      case 'heartbeat':
        send({ type: 'heartbeat.ack', ts: msg.ts });
        return;
      case 'event':
        try {
          this.agents.applyEvent(await this.events.record(normalizeBridgeEvent(msg.event)));
        } catch (err) {
          if (err instanceof EventRejected) send({ type: 'error', message: err.message });
          else throw err;
        }
        return;
      case 'agent.status':
        await this.agents.set(msg.agent, msg.presence, msg.detail);
        return;
      case 'chat.ack':
        await this.chat.ack(msg.messageId);
        return;
      case 'chat.reply':
        await this.chat.replyFromAgent(msg.agent, msg.text, msg.replyToId);
        return;
      case 'chat.error':
        await this.chat.fail(msg.messageId, msg.error);
        return;
    }
  }

  private startHeartbeatWatch(): void {
    this.stopHeartbeatWatch();
    const timeout = this.config.BRIDGE_HEARTBEAT_TIMEOUT_MS;
    this.heartbeatTimer = setInterval(() => {
      const ws = this.bridge.current;
      if (ws && Date.now() - this.lastBridgeBeat > timeout) {
        this.logger.warn('Bridge heartbeat timeout');
        ws.close(WS_CLOSE.heartbeatTimeout, 'heartbeat timeout');
        // Don't wait for the close handshake of a dead peer.
        setTimeout(() => ws.terminate(), 1_000).unref();
        void this.onBridgeClosed(ws);
      }
    }, Math.min(5_000, Math.max(100, Math.floor(timeout / 3))));
    this.heartbeatTimer.unref();
  }

  private stopHeartbeatWatch(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  onApplicationShutdown(): void {
    this.stopHeartbeatWatch();
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.bridge.current?.terminate();
    this.bridge.set(null);
    this.owners.closeAll();
    this.ownerWss.close();
    this.bridgeWss.close();
  }
}
