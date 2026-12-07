import { createReadStream } from 'node:fs';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import {
  AGENT_IDS,
  BOARDS,
  CHAT_LIMITS,
  FILE_LIMITS,
  type AgentsResponse,
  type OfficeResponse,
  type ChatHistoryResponse,
  type ChatMessage,
  type ConversationsResponse,
  type EventsResponse,
  type FileMeta,
  type FilesResponse,
  type PendingFilesResponse,
} from '@agent-hq/shared';
import { AgentsService } from './agents/agents.service.js';
import { BridgeGuard, OwnerGuard } from './auth/guards.js';
import { ChatService } from './chat/chat.service.js';
import { parseBody } from './common/validation.js';
import { EventsService } from './events/events.service.js';
import { contentDisposition } from './files/filename.js';
import { FilesService, type StoredUpload } from './files/files.service.js';
import { BridgeConnection } from './realtime/bridge-connection.js';

const agentParam = z.enum(AGENT_IDS);

async function sendFile(files: FilesService, id: string, res: Response): Promise<StreamableFile> {
  const meta = await files.get(id);
  // Always an attachment + octet-stream: an uploaded .html/.svg can never render on the hub's origin.
  res.set({
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': contentDisposition(meta.name),
    'Content-Length': String(meta.size),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  return new StreamableFile(createReadStream(files.pathFor(meta.id)));
}

// ---------------- Owner API ----------------

@Controller('api/hq')
@UseGuards(OwnerGuard)
export class HqController {
  constructor(
    private readonly agents: AgentsService,
    private readonly bridge: BridgeConnection,
    private readonly events: EventsService,
  ) {}

  @Get('agents')
  listAgents(): AgentsResponse {
    return { bridgeConnected: this.bridge.connected, agents: this.agents.list() };
  }

  @Get('office')
  office(): OfficeResponse {
    return { bridgeConnected: this.bridge.connected, agents: this.agents.office() };
  }

  @Get('events')
  listEvents(@Query() query: Record<string, unknown>): Promise<EventsResponse> {
    return this.events.list(query);
  }
}

const historyQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(CHAT_LIMITS.historyMaxLimit).default(CHAT_LIMITS.historyDefaultLimit),
  taskId: z.string().trim().min(1).max(100).optional(),
});
const topicSchema = z.object({
  taskId: z.string().trim().min(1).max(100),
  board: z.enum(BOARDS).nullish().transform((v) => v ?? null),
  title: z.string().trim().max(CHAT_LIMITS.topicTitleMaxChars).nullish().transform((v) => v || null),
})
  // Same rule as events: kingdom-brands card titles never get stored on the hub.
  .transform((t) => (t.board === 'kingdom-brands' ? { ...t, title: null } : t));
const sendSchema = z.object({
  text: z.string().trim().max(CHAT_LIMITS.ownerTextMaxChars),
  topic: topicSchema.nullish().transform((v) => v ?? null),
  fileIds: z.array(z.uuid()).max(CHAT_LIMITS.maxAttachments).optional().default([]),
});

@Controller('api/hq/chat')
@UseGuards(OwnerGuard)
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  async conversations(): Promise<ConversationsResponse> {
    return { conversations: await this.chat.conversations() };
  }

  @Get(':agent/messages')
  history(@Param('agent') agent: string, @Query() query: unknown): Promise<ChatHistoryResponse> {
    const a = parseBody(agentParam, agent);
    const q = parseBody(historyQuery, query);
    return this.chat.history(a, q.before, q.limit, q.taskId);
  }

  @Post(':agent/messages')
  send(@Param('agent') agent: string, @Body() body: unknown): Promise<ChatMessage> {
    const a = parseBody(agentParam, agent);
    const { text, topic, fileIds } = parseBody(sendSchema, body);
    return this.chat.sendFromOwner(a, text, { topic, fileIds });
  }
}

const uploadFields = z.object({
  agent: z.union([z.enum(AGENT_IDS), z.literal('')]).optional().transform((v) => v || null),
  note: z.string().trim().max(FILE_LIMITS.noteMaxChars).optional().transform((v) => v || null),
});
const listFilesQuery = z.object({
  direction: z.enum(['in', 'out']).optional(),
  agent: z.enum(AGENT_IDS).optional(),
  before: z.iso.datetime({ offset: true }).optional().transform((v) => (v ? new Date(v) : undefined)),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

async function withUpload<T>(files: FilesService, file: StoredUpload | undefined, fn: (f: StoredUpload) => Promise<T>): Promise<T> {
  if (!file) throw new BadRequestException('file is required (multipart field "file")');
  try {
    return await fn(file);
  } catch (err) {
    await files.discardUpload(file.path);
    throw err;
  }
}

@Controller('api/hq/files')
@UseGuards(OwnerGuard)
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: StoredUpload | undefined, @Body() body: unknown): Promise<FileMeta> {
    return withUpload(this.files, file, (f) => {
      const fields = parseBody(uploadFields, body);
      return this.files.store(f, 'in', fields.agent, fields.note);
    });
  }

  @Get()
  async list(@Query() query: unknown): Promise<FilesResponse> {
    const q = parseBody(listFilesQuery, query);
    return { files: await this.files.list(q) };
  }

  @Get(':id')
  meta(@Param('id') id: string): Promise<FileMeta> {
    return this.files.get(id);
  }

  @Get(':id/download')
  download(@Param('id') id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return sendFile(this.files, id, res);
  }
}

// ---------------- Bridge API ----------------

const bridgeUploadFields = z.object({
  agent: z.enum(AGENT_IDS),
  note: z.string().trim().max(FILE_LIMITS.noteMaxChars).optional().transform((v) => v || null),
});

@Controller('api/bridge/files')
@UseGuards(BridgeGuard)
export class BridgeFilesController {
  constructor(private readonly files: FilesService) {}

  @Get('pending')
  async pending(): Promise<PendingFilesResponse> {
    return { files: await this.files.pendingForBridge() };
  }

  @Get(':id/download')
  download(@Param('id') id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return sendFile(this.files, id, res);
  }

  @Post(':id/ack')
  ack(@Param('id') id: string): Promise<FileMeta> {
    return this.files.ack(id);
  }

  /** Agent -> Jamal: a file the bridge picked up from ~/HQ/Outbox/<agent>/. */
  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: StoredUpload | undefined, @Body() body: unknown): Promise<FileMeta> {
    return withUpload(this.files, file, (f) => {
      const fields = parseBody(bridgeUploadFields, body);
      return this.files.store(f, 'out', fields.agent, fields.note);
    });
  }
}

@Controller('api')
export class HealthController {
  @Get('health')
  health(): { ok: true } {
    return { ok: true };
  }
}

