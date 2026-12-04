import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { AGENT_NAMES, type AgentId, type FileDirection, type FileMeta } from '@agent-hq/shared';
import { APP_CONFIG, type AppConfig } from '../config.js';
import type { SharedFile } from '../generated/prisma/client.js';
import { EventsService } from '../events/events.service.js';
import { PrismaService } from '../prisma.service.js';
import { BridgeConnection } from '../realtime/bridge-connection.js';
import { OwnerBroadcaster } from '../realtime/owner-broadcaster.js';
import { sanitizeFileName } from './filename.js';

export function toFileMeta(f: SharedFile): FileMeta {
  return {
    id: f.id,
    direction: f.direction,
    agent: f.agent as AgentId | null,
    name: f.name,
    size: f.size,
    mimeType: f.mimeType,
    sha256: f.sha256,
    note: f.note,
    createdAt: f.createdAt.toISOString(),
    deliveredAt: f.deliveredAt ? f.deliveredAt.toISOString() : null,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export interface StoredUpload {
  /** Temp path written by multer. */
  path: string;
  originalname: string;
  mimetype: string;
  size: number;
}

@Injectable()
export class FilesService implements OnModuleInit {
  readonly root: string;
  readonly tmpDir: string;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly owners: OwnerBroadcaster,
    private readonly bridge: BridgeConnection,
  ) {
    this.root = resolve(config.FILES_DIR);
    this.tmpDir = join(this.root, 'tmp');
  }

  async onModuleInit(): Promise<void> {
    await mkdir(this.tmpDir, { recursive: true });
  }

  /** Files live at FILES_DIR/<uuid>; the user's file name is metadata only (no path traversal). */
  pathFor(id: string): string {
    if (!UUID_RE.test(id)) throw new NotFoundException();
    return join(this.root, id.toLowerCase());
  }

  async store(
    upload: StoredUpload,
    direction: FileDirection,
    agent: AgentId | null,
    note: string | null,
  ): Promise<FileMeta> {
    const id = randomUUID();
    const dest = this.pathFor(id);
    let row: SharedFile;
    try {
      const sha256 = await sha256File(upload.path);
      const { size } = await stat(upload.path);
      await rename(upload.path, dest);
      row = await this.prisma.sharedFile.create({
        data: {
          id,
          direction,
          agent,
          name: sanitizeFileName(upload.originalname),
          size,
          mimeType: (upload.mimetype || 'application/octet-stream').slice(0, 127),
          sha256,
          note,
        },
      });
    } catch (err) {
      await rm(upload.path, { force: true });
      await rm(dest, { force: true });
      throw err;
    }
    const file = toFileMeta(row);
    this.owners.broadcast({ type: 'file.new', file });
    await this.events.record({
      type: 'file.shared',
      agent,
      targetAgent: null,
      board: null,
      taskId: null,
      title: file.name,
      summary: direction === 'in' ? 'Jamal shared a file' : `${agent ? AGENT_NAMES[agent] : 'An agent'} sent a file`,
      payload: { fileId: file.id, direction, size: file.size },
      source: 'hub',
    });
    if (direction === 'in') this.bridge.send({ type: 'file.available', file });
    return file;
  }

  async discardUpload(path: string | undefined): Promise<void> {
    if (path) await rm(path, { force: true });
  }

  async list(q: { direction?: FileDirection; agent?: AgentId; before?: Date; limit: number }): Promise<FileMeta[]> {
    const rows = await this.prisma.sharedFile.findMany({
      where: {
        ...(q.direction ? { direction: q.direction } : {}),
        ...(q.agent ? { agent: q.agent } : {}),
        ...(q.before ? { createdAt: { lt: q.before } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit,
    });
    return rows.map(toFileMeta);
  }

  async get(id: string): Promise<FileMeta> {
    if (!UUID_RE.test(id)) throw new NotFoundException();
    const row = await this.prisma.sharedFile.findUnique({ where: { id } });
    if (!row) throw new NotFoundException();
    return toFileMeta(row);
  }

  async pendingForBridge(): Promise<FileMeta[]> {
    const rows = await this.prisma.sharedFile.findMany({
      where: { direction: 'in', deliveredAt: null },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toFileMeta);
  }

  /** Bridge copied an inbound file to ~/HQ/Inbox. Idempotent. */
  async ack(id: string): Promise<FileMeta> {
    const file = await this.get(id);
    if (file.direction !== 'in') throw new NotFoundException();
    if (file.deliveredAt) return file;
    const row = await this.prisma.sharedFile.update({ where: { id }, data: { deliveredAt: new Date() } });
    const updated = toFileMeta(row);
    this.owners.broadcast({ type: 'file.updated', file: updated });
    return updated;
  }
}
