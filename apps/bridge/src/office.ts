import type {
  AgentId,
  BridgeAgentInteractionEvent,
  BridgeAgentStateEvent,
  InteractionKind,
  OfficeSpot,
  OfficeState,
} from '@agent-hq/shared';
import { AGENT_IDS } from '@agent-hq/shared';

export interface Pose {
  state: OfficeState;
  at: OfficeSpot;
  withAgent: AgentId | null;
}

/** One step of a short trip: walk to someone's desk, talk, then come home. */
export interface VisitStep extends Pose {
  durationMs: number;
}

export type OfficeEmit = (event: BridgeAgentStateEvent | BridgeAgentInteractionEvent) => void;

export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export const realTimers: Timers = {
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

const AT_DESK = (state: OfficeState): Pose => ({ state, at: 'desk', withAgent: null });

export const VISIT_TIMING = { walkMs: 4_000, talkMs: 10_000 } as const;

/**
 * The office as the bridge sees it.
 * - `home` pose per agent comes from the kanban snapshot (working / reviewing / blocked / idle at own desk).
 * - A `visit` (walk to another desk, talk, come back) temporarily overrides it after a handoff, review or comment.
 * Emits `agent.state` only when an agent's visible pose actually changes. Guest-safe: enums only.
 */
export class OfficeModel {
  private readonly home = new Map<AgentId, Pose>();
  private readonly visit = new Map<AgentId, { steps: VisitStep[]; timer: unknown }>();
  private readonly shown = new Map<AgentId, Pose>();

  constructor(
    private readonly emit: OfficeEmit,
    private readonly timers: Timers = realTimers,
  ) {
    for (const a of AGENT_IDS) this.home.set(a, AT_DESK('idle'));
  }

  pose(agent: AgentId): Pose {
    return this.visit.get(agent)?.steps[0] ?? this.home.get(agent) ?? AT_DESK('idle');
  }

  /** Update what an agent does at its own desk (from the kanban snapshot). */
  setHome(agent: AgentId, state: OfficeState): void {
    this.home.set(agent, AT_DESK(state));
    this.publish(agent);
  }

  /** One-shot interaction + a short trip by `from` to `to`'s desk. */
  interact(from: AgentId, to: AgentId, kind: InteractionKind, occurredAt?: string): void {
    if (from === to) return;
    this.emit({ type: 'agent.interaction', from, to, kind, ...(occurredAt ? { occurredAt } : {}) });
    this.startVisit(from, [
      { state: 'walking', at: 'other-agent', withAgent: to, durationMs: VISIT_TIMING.walkMs },
      { state: 'talking', at: 'other-agent', withAgent: to, durationMs: VISIT_TIMING.talkMs },
    ]);
  }

  startVisit(agent: AgentId, steps: VisitStep[]): void {
    this.cancelVisit(agent);
    if (!steps.length) return;
    this.visit.set(agent, { steps: [...steps], timer: null });
    this.publish(agent);
    this.armVisit(agent);
  }

  /** Re-send every agent's current pose (after a reconnect, so a restarted hub re-syncs). */
  resync(): void {
    this.shown.clear();
    for (const a of AGENT_IDS) this.publish(a);
  }

  stop(): void {
    for (const a of AGENT_IDS) this.cancelVisit(a);
  }

  private armVisit(agent: AgentId): void {
    const v = this.visit.get(agent);
    const step = v?.steps[0];
    if (!v || !step) return;
    v.timer = this.timers.setTimeout(() => {
      v.steps.shift();
      if (!v.steps.length) this.visit.delete(agent);
      this.publish(agent);
      if (v.steps.length) this.armVisit(agent);
    }, step.durationMs);
  }

  private cancelVisit(agent: AgentId): void {
    const v = this.visit.get(agent);
    if (v?.timer) this.timers.clearTimeout(v.timer);
    this.visit.delete(agent);
  }

  private publish(agent: AgentId): void {
    const p = this.pose(agent);
    const last = this.shown.get(agent);
    if (last && last.state === p.state && last.at === p.at && last.withAgent === p.withAgent) return;
    this.shown.set(agent, { ...p });
    this.emit({
      type: 'agent.state',
      agent,
      state: p.state,
      at: p.at,
      ...(p.withAgent ? { withAgent: p.withAgent } : {}),
    });
  }
}
