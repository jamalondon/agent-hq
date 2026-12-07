import { z } from 'zod';
import {
  AGENT_IDS,
  BOARDS,
  BRIDGE_TASK_EVENT_TYPES,
  EVENT_LIMITS,
  INTERACTION_KINDS,
  OFFICE_SPOTS,
  OFFICE_STATES,
  type AgentId,
  type Board,
  type EventType,
} from '@agent-hq/shared';

/** What the hub writes for one event (after validation and scrubbing). */
export interface EventInput {
  type: EventType;
  agent: AgentId | null;
  targetAgent: AgentId | null;
  board: Board | null;
  taskId: string | null;
  title: string | null;
  summary: string | null;
  payload: Record<string, unknown>;
  source: 'bridge' | 'hub';
  createdAt?: Date;
}

const agent = z.enum(AGENT_IDS);
const occurredAt = z.iso.datetime({ offset: true }).optional();

export const newBridgeEventSchema = z.object({
  type: z.enum(BRIDGE_TASK_EVENT_TYPES),
  agent: agent.nullable(),
  targetAgent: agent.nullish(),
  board: z.enum(BOARDS).nullish(),
  taskId: z.string().max(EVENT_LIMITS.taskIdMaxChars).regex(/^[\w.:-]+$/).nullish(),
  title: z.string().nullish(),
  summary: z.string().nullish(),
  payload: z.record(z.string(), z.unknown()).optional(),
  occurredAt,
});

/** Office events: z.object strips unknown keys, so titles/ids/boards sent by mistake are dropped. */
export const agentStateEventSchema = z
  .object({
    type: z.literal('agent.state'),
    agent,
    state: z.enum(OFFICE_STATES),
    at: z.enum(OFFICE_SPOTS).nullish(),
    withAgent: agent.nullish(),
    occurredAt,
  })
  .refine((e) => (e.at === 'other-agent') === !!e.withAgent, {
    message: 'withAgent is required when at = "other-agent" and only allowed then',
    path: ['withAgent'],
  })
  .refine((e) => e.withAgent !== e.agent, { message: 'an agent cannot visit itself', path: ['withAgent'] });

export const agentInteractionEventSchema = z
  .object({
    type: z.literal('agent.interaction'),
    from: agent,
    to: agent,
    kind: z.enum(INTERACTION_KINDS),
    occurredAt,
  })
  .refine((e) => e.from !== e.to, { message: 'from and to must differ', path: ['to'] });

/** Collapse whitespace/control chars and clip to `max` chars. */
export function clip(value: string | null | undefined, max: number): string | null {
  if (value == null) return null;
  // eslint-disable-next-line no-control-regex
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export class EventRejected extends Error {}

function rejected(error: z.ZodError): EventRejected {
  return new EventRejected(`invalid event: ${error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
}

/** Accept the Dell's timestamp unless it is in the future (clock skew); then use receive time. */
function eventTime(iso: string | undefined, now: Date): Date {
  if (!iso) return now;
  const t = new Date(iso);
  return t.getTime() <= now.getTime() + 60_000 ? t : now;
}

/** Office events are rebuilt from validated enums only: no title, summary, task id, board. */
function normalizeOfficeEvent(raw: { type: string }, now: Date): EventInput {
  const blank = { board: null, taskId: null, title: null, summary: null, source: 'bridge' as const };
  if (raw.type === 'agent.state') {
    const parsed = agentStateEventSchema.safeParse(raw);
    if (!parsed.success) throw rejected(parsed.error);
    const e = parsed.data;
    return {
      ...blank,
      type: 'agent.state',
      agent: e.agent,
      targetAgent: e.withAgent ?? null,
      payload: { state: e.state, at: e.at ?? null },
      createdAt: eventTime(e.occurredAt, now),
    };
  }
  const parsed = agentInteractionEventSchema.safeParse(raw);
  if (!parsed.success) throw rejected(parsed.error);
  const e = parsed.data;
  return {
    ...blank,
    type: 'agent.interaction',
    agent: e.from,
    targetAgent: e.to,
    payload: { kind: e.kind },
    createdAt: eventTime(e.occurredAt, now),
  };
}

/**
 * Validate + scrub a bridge event. kingdom-brands events keep only type/agent/board/card id:
 * title, summary and payload are dropped so no KB detail is ever stored on the hub.
 * Office events (agent.state / agent.interaction) never carry task details at all.
 */
export function normalizeBridgeEvent(raw: unknown, now = new Date()): EventInput {
  const type = (raw as { type?: unknown } | null)?.type;
  if (type === 'agent.state' || type === 'agent.interaction') return normalizeOfficeEvent(raw as { type: string }, now);

  const parsed = newBridgeEventSchema.safeParse(raw);
  if (!parsed.success) throw rejected(parsed.error);
  const e = parsed.data;
  const board = e.board ?? null;
  const kb = board === 'kingdom-brands';
  const payload = kb ? {} : (e.payload ?? {});
  if (Buffer.byteLength(JSON.stringify(payload)) > EVENT_LIMITS.payloadMaxBytes) {
    throw new EventRejected(`payload over ${EVENT_LIMITS.payloadMaxBytes} bytes`);
  }
  const createdAt = eventTime(e.occurredAt, now);
  return {
    type: e.type,
    agent: e.agent,
    targetAgent: e.targetAgent ?? null,
    board,
    taskId: e.taskId ?? null,
    title: kb ? null : clip(e.title, EVENT_LIMITS.titleMaxChars),
    summary: kb ? null : clip(e.summary, EVENT_LIMITS.summaryMaxChars),
    payload,
    source: 'bridge',
    createdAt,
  };
}
