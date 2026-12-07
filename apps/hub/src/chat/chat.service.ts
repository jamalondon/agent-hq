import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  AGENT_IDS,
  AGENT_NAMES,
  BOARDS,
  CHAT_LIMITS,
  type AgentId,
  type ChatAttachment,
  type ChatHistoryResponse,
  type ChatMessage,
  type ChatTopic,
  type ConversationSummary,
} from '@agent-hq/shared';
import { BadRequestException } from '@nestjs/common';
import type { ChatMessage as ChatRow } from '../generated/prisma/client.js';
import { clip } from '../events/event-input.js';
import { EventsService } from '../events/events.service.js';
import { PrismaService } from '../prisma.service.js';
import { BridgeConnection } from '../realtime/bridge-connection.js';
import { OwnerBroadcaster } from '../realtime/owner-broadcaster.js';

const isBoard = (b: string | null): b is (typeof BOARDS)[number] => b !== null && (BOARDS as readonly string[]).includes(b);

function toAttachments(v: unknown): ChatAttachment[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((a: unknown) => {
    const o = a as Partial<ChatAttachment> | null;
    return o && typeof o.id === 'string' && typeof o.name === 'string' && typeof o.size === 'number' ? [{ id: o.id, name: o.name, size: o.size }] : [];
  });
}

export function toChatMessage(m: ChatRow): ChatMessage {
  return {
    id: m.id,
    agent: m.agent as AgentId,
    role: m.role,
    text: m.text,
    status: m.status,
    error: m.error,
    replyToId: m.replyToId,
    topic: m.topicTaskId ? { taskId: m.topicTaskId, board: isBoard(m.topicBoard) ? m.topicBoard : null, title: m.topicTitle } : null,
    attachments: toAttachments(m.attachments),
    createdAt: m.createdAt.toISOString(),
  };
}

@Injectable()
export class ChatService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly owners: OwnerBroadcaster,
    private readonly bridge: BridgeConnection,
  ) {}

  /** Exactly one conversation per agent. */
  async onModuleInit(): Promise<void> {
    await this.prisma.conversation.createMany({ data: AGENT_IDS.map((agent) => ({ agent })), skipDuplicates: true });
  }

  async conversations(): Promise<ConversationSummary[]> {
    return Promise.all(
      AGENT_IDS.map(async (agent) => {
        const last = await this.prisma.chatMessage.findFirst({ where: { agent }, orderBy: { id: 'desc' } });
        return { agent, lastMessage: last ? toChatMessage(last) : null };
      }),
    );
  }

  async history(agent: AgentId, before: number | undefined, limit: number, taskId?: string): Promise<ChatHistoryResponse> {
    const rows = await this.prisma.chatMessage.findMany({
      where: { agent, ...(taskId ? { topicTaskId: taskId } : {}), ...(before !== undefined ? { id: { lt: before } } : {}) },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    return { messages: rows.slice(0, limit).reverse().map(toChatMessage), hasMore };
  }

  /** Owner -> agent: store, announce, then push to the bridge if it is connected. */
  async sendFromOwner(agent: AgentId, text: string, opts: { topic?: ChatTopic | null; fileIds?: string[] } = {}): Promise<ChatMessage> {
    const attachments = await this.resolveAttachments(opts.fileIds ?? []);
    if (!text && attachments.length === 0) throw new BadRequestException('text or at least one file is required');
    const topic = opts.topic ?? null;
    const row = await this.prisma.chatMessage.create({
      data: {
        agent,
        role: 'owner',
        text,
        status: 'pending',
        topicTaskId: topic?.taskId ?? null,
        topicBoard: topic?.board ?? null,
        topicTitle: topic?.title ?? null,
        attachments: attachments as unknown as object[],
      },
    });
    const message = toChatMessage(row);
    this.owners.broadcast({ type: 'chat.message', message });
    await this.recordChatEvent(message);
    return (await this.deliver(row)) ?? message;
  }

  /** Attachments must be files Jamal uploaded (direction `in`); unknown ids are a 400, not silently dropped. */
  private async resolveAttachments(fileIds: string[]): Promise<ChatAttachment[]> {
    const ids = [...new Set(fileIds)];
    if (ids.length === 0) return [];
    const rows = await this.prisma.sharedFile.findMany({ where: { id: { in: ids }, direction: 'in' } });
    if (rows.length !== ids.length) throw new BadRequestException('unknown file id in fileIds');
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => {
      const r = byId.get(id)!;
      return { id: r.id, name: r.name, size: r.size };
    });
  }

  /** Push one owner message to the bridge. Returns the updated message, or null if the bridge is offline. */
  private async deliver(row: ChatRow): Promise<ChatMessage | null> {
    if (!this.bridge.send({ type: 'chat.deliver', message: toChatMessage(row) })) return null;
    if (row.status !== 'pending') return toChatMessage(row);
    return this.updateStatus(row.id, ['pending'], { status: 'sent' });
  }

  /** On bridge (re)connect: resend everything not yet delivered, oldest first. */
  async flushPending(): Promise<number> {
    const rows = await this.prisma.chatMessage.findMany({
      where: { role: 'owner', status: { in: ['pending', 'sent'] } },
      orderBy: { id: 'asc' },
    });
    let n = 0;
    for (const row of rows) if (await this.deliver(row)) n++;
    return n;
  }

  async ack(messageId: number): Promise<void> {
    await this.updateStatus(messageId, ['pending', 'sent'], { status: 'delivered' });
  }

  async fail(messageId: number, error: string): Promise<void> {
    await this.updateStatus(messageId, ['pending', 'sent', 'delivered'], {
      status: 'failed',
      error: clip(error, 500) ?? 'agent error',
    });
  }

  /** Agent -> owner reply arriving from the bridge. */
  async replyFromAgent(agent: AgentId, text: string, replyToId: number | null | undefined): Promise<ChatMessage> {
    let replyTo: number | null = null;
    let topic: Pick<ChatRow, 'topicTaskId' | 'topicBoard' | 'topicTitle'> = { topicTaskId: null, topicBoard: null, topicTitle: null };
    if (replyToId != null) {
      const original = await this.prisma.chatMessage.findUnique({ where: { id: replyToId } });
      if (original && original.agent === agent && original.role === 'owner') {
        replyTo = original.id;
        topic = { topicTaskId: original.topicTaskId, topicBoard: original.topicBoard, topicTitle: original.topicTitle };
        // A reply implies delivery even if the ack got lost.
        await this.updateStatus(original.id, ['pending', 'sent'], { status: 'delivered' });
      }
    }
    const row = await this.prisma.chatMessage.create({
      data: { agent, role: 'agent', text: text.slice(0, CHAT_LIMITS.agentTextMaxChars), status: 'delivered', replyToId: replyTo, ...topic },
    });
    const message = toChatMessage(row);
    this.owners.broadcast({ type: 'chat.message', message });
    await this.recordChatEvent(message);
    return message;
  }

  private async updateStatus(
    id: number,
    from: ChatRow['status'][],
    data: { status: ChatRow['status']; error?: string },
  ): Promise<ChatMessage | null> {
    const { count } = await this.prisma.chatMessage.updateMany({
      where: { id, role: 'owner', status: { in: from } },
      data,
    });
    if (count === 0) return null;
    const message = toChatMessage(await this.prisma.chatMessage.findUniqueOrThrow({ where: { id } }));
    this.owners.broadcast({ type: 'chat.updated', message });
    return message;
  }

  private async recordChatEvent(m: ChatMessage): Promise<void> {
    const name = AGENT_NAMES[m.agent];
    await this.events.record({
      type: 'chat.message',
      agent: m.agent,
      targetAgent: null,
      board: m.topic?.board ?? null,
      taskId: m.topic?.taskId ?? null,
      title: m.topic?.title ?? null,
      summary: m.role === 'owner' ? `Jamal messaged ${name}` : `${name} replied`,
      payload: { messageId: m.id, role: m.role },
      source: 'hub',
    });
  }
}
