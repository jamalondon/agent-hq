import { Injectable } from '@nestjs/common';
import WebSocket from 'ws';
import type { HubToBridgeMessage } from '@agent-hq/shared';

/** The single live bridge socket (or none). Services use this to push work down to the Dell. */
@Injectable()
export class BridgeConnection {
  private socket: WebSocket | null = null;

  get connected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  get current(): WebSocket | null {
    return this.socket;
  }

  set(ws: WebSocket | null): void {
    this.socket = ws;
  }

  /** Returns false when no bridge is connected (caller keeps the work pending). */
  send(msg: HubToBridgeMessage): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(msg));
    return true;
  }
}
