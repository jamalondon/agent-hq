import { BadRequestException, Injectable } from '@nestjs/common';
import {
  AGENT_IDS,
  BOARDS,
  EVENT_TYPES,
  type AgentId,
  type Board,
  type EventType,
  type EventsResponse,
  type HqEvent,
} from '@agent-hq/shared';
import { z } from 'zod';
import type { Event, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';
import { OwnerBroadcaster } from '../realtime/owner-broadcaster.js';
import type { EventInput } from './event-input.js';

export function toHqEvent(e: Event): HqEvent {
  return {
    id: e.id,
    type: e.type as EventType,
    agent: e.agent as AgentId | null,
    targetAgent: e.targetAgent as AgentId | null,
    board: e.board as Board | null,
    taskId: e.taskId,
    title: e.title,
    summary: e.summary,
    payload: (e.payload ?? {}) as Record<string, unknown>,
    source: e.source,
    createdAt: e.createdAt.toISOString(),
  };
}

function csvEnum<T extends string>(values: readonly T[]) {
  return z
    .string()
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.enum(values as unknown as [T, ...T[]])).min(1));
}

const querySchema = z.object({
  agent: csvEnum(AGENT_IDS).optional(),
  type: csvEnum(EVENT_TYPES).optional(),
  board: z.enum(BOARDS).optional(),
  taskId: z.string().max(64).optional(),
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly owners: OwnerBroadcaster,
  ) {}

  /** Store an event and push it to the owner's live feed. */
  async record(input: EventInput): Promise<HqEvent> {
    const row = await this.prisma.event.create({
      data: {
        type: input.type,
        agent: input.agent,
        targetAgent: input.targetAgent,
        board: input.board,
        taskId: input.taskId,
        title: input.title,
        summary: input.summary,
        payload: input.payload as Prisma.InputJsonValue,
        source: input.source,
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      },
    });
    const event = toHqEvent(row);
    this.owners.broadcast({ type: 'event', event });
    return event;
  }

  async list(rawQuery: Record<string, unknown>): Promise<EventsResponse> {
    const parsed = querySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    }
    const q = parsed.data;
    const where: Prisma.EventWhereInput = {};
    if (q.agent) where.OR = [{ agent: { in: q.agent } }, { targetAgent: { in: q.agent } }];
    if (q.type) where.type = { in: q.type };
    if (q.board) where.board = q.board;
    if (q.taskId) where.taskId = q.taskId;
    if (q.before !== undefined || q.after !== undefined) {
      where.id = {
        ...(q.before !== undefined ? { lt: q.before } : {}),
        ...(q.after !== undefined ? { gt: q.after } : {}),
      };
    }
    const rows = await this.prisma.event.findMany({ where, orderBy: { id: 'desc' }, take: q.limit + 1 });
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    return { events: page.map(toHqEvent), nextBefore: hasMore ? page[page.length - 1]!.id : null };
  }
}
