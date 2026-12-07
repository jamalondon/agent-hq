import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  AGENT_IDS,
  AGENT_NAMES,
  isAgentId,
  type AgentId,
  type AgentPresence,
  type AgentStatus,
  type HqEvent,
  type OfficeAgent,
  type OfficeSpot,
  type OfficeState,
} from '@agent-hq/shared';
import { clip } from '../events/event-input.js';
import { EventsService } from '../events/events.service.js';
import { PrismaService } from '../prisma.service.js';
import { OwnerBroadcaster } from '../realtime/owner-broadcaster.js';

type Spot = Pick<OfficeAgent, 'state' | 'at' | 'withAgent' | 'since'>;

/**
 * Live presence per agent. In memory on purpose: when the hub restarts the bridge has to
 * reconnect anyway, so everyone starts offline until the bridge reports in.
 *
 * Office scene state (what each agent is doing / where) comes from `agent.state` events and is
 * restored from the latest stored one per agent on boot, so the scene survives a redeploy.
 */
@Injectable()
export class AgentsService implements OnModuleInit {
  private readonly statuses = new Map<AgentId, AgentStatus>();
  private readonly spots = new Map<AgentId, Spot>();

  constructor(
    private readonly events: EventsService,
    private readonly owners: OwnerBroadcaster,
    private readonly prisma: PrismaService,
  ) {
    const now = new Date().toISOString();
    for (const agent of AGENT_IDS) {
      this.statuses.set(agent, { agent, presence: 'offline', detail: null, updatedAt: now });
      this.spots.set(agent, { state: 'idle', at: 'desk', withAgent: null, since: now });
    }
  }

  async onModuleInit(): Promise<void> {
    const latest = await this.prisma.event.findMany({
      where: { type: 'agent.state', agent: { in: [...AGENT_IDS] } },
      distinct: ['agent'],
      orderBy: { id: 'desc' },
    });
    for (const e of latest) {
      if (!isAgentId(e.agent)) continue;
      this.applySpot(e.agent, e.payload as Record<string, unknown>, e.targetAgent, e.createdAt.toISOString());
    }
  }

  list(): AgentStatus[] {
    return AGENT_IDS.map((a) => this.statuses.get(a)!);
  }

  office(): OfficeAgent[] {
    return AGENT_IDS.map((agent) => ({ agent, presence: this.statuses.get(agent)!.presence, ...this.spots.get(agent)! }));
  }

  /** Keep the office snapshot in step with recorded events (only `agent.state` moves anyone). */
  applyEvent(event: HqEvent): void {
    if (event.type !== 'agent.state' || !isAgentId(event.agent)) return;
    this.applySpot(event.agent, event.payload, event.targetAgent, event.createdAt);
  }

  private applySpot(agent: AgentId, payload: Record<string, unknown>, target: string | null, since: string): void {
    const state = payload.state as OfficeState;
    const prev = this.spots.get(agent)!;
    const at = payload.at as OfficeSpot | null;
    if (!at) {
      // `at` omitted = state change in place: keep where they are (and whose desk).
      this.spots.set(agent, { state, at: prev.at, withAgent: prev.withAgent, since });
      return;
    }
    this.spots.set(agent, { state, at, withAgent: at === 'other-agent' && isAgentId(target) ? target : null, since });
  }

  /** Update presence; records an agent.status event only when presence actually changes. */
  async set(agent: AgentId, presence: AgentPresence, detail?: string | null): Promise<AgentStatus> {
    const prev = this.statuses.get(agent)!;
    const next: AgentStatus = { agent, presence, detail: clip(detail, 140), updatedAt: new Date().toISOString() };
    if (prev.presence === next.presence && prev.detail === next.detail) return prev;
    this.statuses.set(agent, next);
    this.owners.broadcast({ type: 'agent.status', status: next });
    if (prev.presence !== presence) {
      await this.events.record({
        type: 'agent.status',
        agent,
        targetAgent: null,
        board: null,
        taskId: null,
        title: null,
        summary: `${AGENT_NAMES[agent]} is ${presence}`,
        payload: { presence },
        source: 'hub',
      });
    }
    return next;
  }

  async markAllOffline(detail = 'bridge disconnected'): Promise<void> {
    for (const agent of AGENT_IDS) await this.set(agent, 'offline', detail);
  }
}
