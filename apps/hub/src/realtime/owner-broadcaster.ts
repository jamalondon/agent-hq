import { Injectable, Logger } from '@nestjs/common';
import WebSocket from 'ws';
import type { OwnerServerMessage } from '@agent-hq/shared';
import { WS_CLOSE } from '@agent-hq/shared';

interface OwnerClient {
  ws: WebSocket;
  sessionId: string;
  expiresAt: number;
}

/** Holds the owner's open /ws sockets and fans messages out to them. */
@Injectable()
export class OwnerBroadcaster {
  private readonly logger = new Logger(OwnerBroadcaster.name);
  private readonly clients = new Set<OwnerClient>();

  add(ws: WebSocket, sessionId: string, expiresAt: Date): () => void {
    const client: OwnerClient = { ws, sessionId, expiresAt: expiresAt.getTime() };
    this.clients.add(client);
    return () => this.clients.delete(client);
  }

  get size(): number {
    return this.clients.size;
  }

  send(ws: WebSocket, msg: OwnerServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  broadcast(msg: OwnerServerMessage): void {
    const data = JSON.stringify(msg);
    const now = Date.now();
    for (const c of this.clients) {
      if (c.expiresAt <= now) {
        c.ws.close(WS_CLOSE.sessionEnded, 'session expired');
        this.clients.delete(c);
        continue;
      }
      if (c.ws.readyState === WebSocket.OPEN) c.ws.send(data);
    }
  }

  /** Close every socket opened with this session (logout). */
  closeSession(sessionId: string): void {
    for (const c of this.clients) {
      if (c.sessionId === sessionId) {
        c.ws.close(WS_CLOSE.sessionEnded, 'logged out');
        this.clients.delete(c);
      }
    }
    this.logger.debug(`closed sockets for session`);
  }

  /** Close sockets whose session expired; called periodically. */
  sweepExpired(now = Date.now()): void {
    for (const c of this.clients) {
      if (c.expiresAt <= now) {
        c.ws.close(WS_CLOSE.sessionEnded, 'session expired');
        this.clients.delete(c);
      }
    }
  }

  closeAll(): void {
    for (const c of this.clients) c.ws.terminate();
    this.clients.clear();
  }
}
