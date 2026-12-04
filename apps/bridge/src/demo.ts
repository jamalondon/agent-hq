import type { AgentId, InteractionKind, OfficeState } from '@agent-hq/shared';
import { AGENT_IDS } from '@agent-hq/shared';
import type { OfficeModel } from './office.js';

type Rng = () => number;

function pick<T>(xs: readonly T[], rng: Rng): T {
  return xs[Math.floor(rng() * xs.length)] as T;
}

/**
 * BRIDGE_DEMO=1: realistic fake office traffic so the scene can be tested before real kanban activity.
 * Office events only (agent.state / agent.interaction): nothing fake lands in the activity feed.
 */
export class DemoDriver {
  private timer: NodeJS.Timeout | null = null;
  constructor(
    private readonly office: OfficeModel,
    private readonly rng: Rng = Math.random,
    private readonly minGapMs = 5_000,
    private readonly maxGapMs = 12_000,
  ) {}

  start(): void {
    const loop = () => {
      this.step();
      this.timer = setTimeout(loop, this.minGapMs + this.rng() * (this.maxGapMs - this.minGapMs));
    };
    this.timer = setTimeout(loop, 1_000);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One scripted beat, chosen from what real cards do. */
  step(): void {
    const a = pick(AGENT_IDS, this.rng);
    const others = AGENT_IDS.filter((x) => x !== a);
    const b = pick(others, this.rng);
    const roll = this.rng();
    const set = (agent: AgentId, s: OfficeState) => this.office.setHome(agent, s);
    const meet = (from: AgentId, to: AgentId, kind: InteractionKind) => this.office.interact(from, to, kind);

    if (roll < 0.3) set(a, 'working'); // picked up a card
    else if (roll < 0.45) {
      meet(a, b, 'handoff'); // created a card for b
      set(b, 'working');
    } else if (roll < 0.6) {
      meet(a, b, 'review'); // asked b for review
      set(a, 'idle');
      set(b, 'reviewing');
    } else if (roll < 0.7) set(a, 'blocked');
    else if (roll < 0.85) set(a, 'idle'); // finished
    else meet(a, b, 'chat'); // left a comment on b's card
  }
}
