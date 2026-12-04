import { createHash } from 'node:crypto';
import { constants as fsc, createWriteStream, existsSync, type Stats } from 'node:fs';
import { lstat, mkdir, open, readdir, readlink, realpath, rename, rm } from 'node:fs/promises';
import { basename, extname, join, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { AgentId, FileMeta, PendingFilesResponse } from '@agent-hq/shared';
import { AGENT_IDS, FILE_LIMITS } from '@agent-hq/shared';
import { errMsg, log } from './state.js';

/** Bridge REST calls (same bearer token as the WebSocket). */
export class HubRest {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.token}` };
  }

  private async ok(res: Response, what: string): Promise<Response> {
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`${what}: HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    return res;
  }

  async pending(): Promise<FileMeta[]> {
    const res = await this.ok(await this.fetchImpl(`${this.baseUrl}/api/bridge/files/pending`, { headers: this.headers() }), 'pending');
    return ((await res.json()) as PendingFilesResponse).files;
  }

  async download(id: string): Promise<Response> {
    return this.ok(
      await this.fetchImpl(`${this.baseUrl}/api/bridge/files/${encodeURIComponent(id)}/download`, { headers: this.headers() }),
      'download',
    );
  }

  async ack(id: string): Promise<FileMeta> {
    const res = await this.ok(
      await this.fetchImpl(`${this.baseUrl}/api/bridge/files/${encodeURIComponent(id)}/ack`, { method: 'POST', headers: this.headers() }),
      'ack',
    );
    return (await res.json()) as FileMeta;
  }

  async upload(agent: AgentId, data: Blob, name: string): Promise<FileMeta> {
    const form = new FormData();
    form.set('agent', agent);
    form.set('file', data, name);
    const res = await this.ok(
      await this.fetchImpl(`${this.baseUrl}/api/bridge/files`, { method: 'POST', headers: this.headers(), body: form }),
      'upload',
    );
    return (await res.json()) as FileMeta;
  }
}

/** A safe local file name: no path parts, no leading dots, no control chars. */
export function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let n = basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f/]/g, '_').trim();
  n = n.replace(/^\.+/, '');
  if (!n) n = 'file';
  return n.slice(0, FILE_LIMITS.nameMaxChars);
}

/** Local calendar date (the Dell's time zone) as YYYY-MM-DD. */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function uniquePath(dir: string, name: string): Promise<string> {
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 0; ; i++) {
    const p = join(dir, i === 0 ? name : `${stem} (${i})${ext}`);
    if (!existsSync(p)) return p;
  }
}

export interface InboxDeps {
  rest: HubRest;
  hqDir: string;
  saved: (id: string) => string | undefined;
  markSaved: (id: string, path: string) => void;
}

/**
 * Jamal -> Dell. Downloads each pending upload to ~/HQ/Inbox/<YYYY-MM-DD>/<name>
 * (temp file, sha256 check, then rename), then acks. Safe to call repeatedly.
 */
export class InboxSync {
  private running: Promise<void> | null = null;
  private again = false;

  constructor(private readonly d: InboxDeps) {}

  /** Sync now; coalesces overlapping calls. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.syncOnce();
      } while (this.again);
    })().finally(() => (this.running = null));
    return this.running;
  }

  private async syncOnce(): Promise<void> {
    let files: FileMeta[];
    try {
      files = await this.d.rest.pending();
    } catch (err) {
      log.warn(`inbox: could not list pending files: ${errMsg(err)}`);
      return;
    }
    for (const f of files) {
      try {
        await this.deliver(f);
      } catch (err) {
        log.warn(`inbox: file ${f.id} failed: ${errMsg(err)}`);
      }
    }
  }

  private async deliver(f: FileMeta): Promise<void> {
    if (!this.d.saved(f.id)) {
      const dir = join(this.d.hqDir, 'Inbox', localDate(new Date(f.createdAt)));
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `.${f.id}.part`);
      const res = await this.d.rest.download(f.id);
      if (!res.body) throw new Error('empty download body');
      const hash = createHash('sha256');
      let size = 0;
      const tap = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          size += chunk.length;
          cb(null, chunk);
        },
      });
      try {
        await pipeline(Readable.fromWeb(res.body as WebReadableStream<Uint8Array>), tap, createWriteStream(tmp, { mode: 0o600 }));
        const sha = hash.digest('hex');
        if (size !== f.size || (f.sha256 && sha !== f.sha256)) throw new Error('size/sha256 mismatch');
        const dest = await uniquePath(dir, safeName(f.name));
        await rename(tmp, dest);
        this.d.markSaved(f.id, dest);
        log.info(`inbox: saved file ${f.id} (${size} bytes)`);
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
    }
    await this.d.rest.ack(f.id);
  }
}

export interface OutboxDeps {
  rest: Pick<HubRest, 'upload'>;
  hqDir: string;
  agents?: readonly AgentId[];
  /** Failed uploads per file version before giving up on it. Default 5. */
  maxFailures?: number;
}

/** Why an Outbox entry is refused (never uploaded), or null if it is a plain regular file. */
export function outboxRefusal(st: Stats): string | null {
  if (st.isSymbolicLink()) return 'is a symlink';
  if (!st.isFile()) return 'is not a regular file';
  if (st.nlink !== 1) return 'is a hard link (copy the file instead)';
  return null;
}

/** p is root itself or inside it (both already resolved). */
function within(root: string, p: string): boolean {
  return p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Read an Outbox file without following symlinks: O_NOFOLLOW open, then the open fd must still be
 * the same single-link regular file the scan saw, and (Linux) its real path must sit inside dirReal.
 */
async function readOutboxFile(path: string, dirReal: string, seen: Stats): Promise<Blob> {
  const fh = await open(path, fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK);
  try {
    const st = await fh.stat();
    const why = outboxRefusal(st);
    if (why) throw new Error(`refused: ${why}`);
    if (st.dev !== seen.dev || st.ino !== seen.ino) throw new Error('refused: file was replaced during upload');
    if (st.size > FILE_LIMITS.maxBytes) throw new Error('refused: over 100 MB');
    const real = await readlink(`/proc/self/fd/${fh.fd}`).catch(() => null);
    if (real === null || !within(dirReal, real)) throw new Error('refused: file resolves outside its Outbox folder');
    return new Blob([await fh.readFile()]);
  } finally {
    await fh.close();
  }
}

/**
 * Agent -> Jamal. Polls ~/HQ/Outbox/<agent>/ for regular files. A file is uploaded once its
 * size and mtime are unchanged between two scans (so half-written files are skipped), then moved
 * to ~/HQ/Outbox/<agent>/.sent/<YYYY-MM-DD>/. Dotfiles and subfolders are ignored. Symlinks, hard
 * links and anything resolving outside Outbox/<agent>/ are refused. After maxFailures failed
 * uploads a file is parked until its size or mtime changes (or the bridge restarts).
 */
export class OutboxWatcher {
  private readonly seen = new Map<string, string>();
  /** Failed uploads per path, keyed to the size:mtime version that failed. */
  private readonly failures = new Map<string, { sig: string; n: number }>();
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;

  constructor(private readonly d: OutboxDeps) {}

  async ensureDirs(): Promise<void> {
    for (const a of this.d.agents ?? AGENT_IDS) await mkdir(join(this.d.hqDir, 'Outbox', a), { recursive: true });
    await mkdir(join(this.d.hqDir, 'Inbox'), { recursive: true });
  }

  start(intervalMs: number, canUpload: () => boolean): void {
    this.timer = setInterval(() => {
      if (canUpload()) void this.scan();
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One scan. Returns the number of files uploaded. */
  async scan(): Promise<number> {
    if (this.scanning) return 0;
    this.scanning = true;
    let uploaded = 0;
    try {
      const root = await realpath(join(this.d.hqDir, 'Outbox')).catch(() => null);
      if (!root) return 0;
      for (const agent of this.d.agents ?? AGENT_IDS) {
        const dir = join(this.d.hqDir, 'Outbox', agent);
        // The agent folder itself must be a real folder at Outbox/<agent>, not a symlink elsewhere.
        const dirReal = await realpath(dir).catch(() => null);
        if (!dirReal) continue;
        if (dirReal !== join(root, agent)) {
          this.warnOnce(dir, 'refused', `outbox: ${agent}/ resolves outside the Outbox folder; skipped`);
          continue;
        }
        let names: string[];
        try {
          names = await readdir(dir);
        } catch {
          continue;
        }
        for (const name of names) {
          if (name.startsWith('.') || name.endsWith('.part') || name.endsWith('.tmp') || name.endsWith('.crdownload')) continue;
          const path = join(dir, name);
          const st = await lstat(path).catch(() => null);
          if (!st || st.isDirectory()) continue; // subfolders are ignored silently
          const why = outboxRefusal(st);
          if (why) {
            this.warnOnce(path, `refused:${st.ino}`, `outbox: ${agent}/${name} ${why}; skipped`);
            continue;
          }
          if (st.size > FILE_LIMITS.maxBytes) {
            if (this.seen.get(path) !== 'too-big') log.warn(`outbox: ${agent}/${name} is over 100 MB; skipped`);
            this.seen.set(path, 'too-big');
            continue;
          }
          const sig = `${st.size}:${st.mtimeMs}`;
          if (this.seen.get(path) !== sig) {
            this.seen.set(path, sig); // first sighting or still changing: wait one more scan
            continue;
          }
          const f = this.failures.get(path);
          if (f && f.sig !== sig) this.failures.delete(path); // file changed since it failed: fresh tries
          else if (f && f.n >= this.maxFailures) continue;
          if (await this.upload(agent, path, name, dirReal, st, sig)) uploaded++;
        }
      }
    } finally {
      this.scanning = false;
    }
    return uploaded;
  }

  private get maxFailures(): number {
    return this.d.maxFailures ?? 5;
  }

  private warnOnce(key: string, marker: string, msg: string): void {
    if (this.seen.get(key) !== marker) log.warn(msg);
    this.seen.set(key, marker);
  }

  private async upload(agent: AgentId, path: string, name: string, dirReal: string, st: Stats, sig: string): Promise<boolean> {
    try {
      const data = await readOutboxFile(path, dirReal, st);
      const meta = await this.d.rest.upload(agent, data, name);
      const sentDir = join(this.d.hqDir, 'Outbox', agent, '.sent', localDate(new Date()));
      await mkdir(sentDir, { recursive: true });
      await rename(path, await uniquePath(sentDir, name));
      this.seen.delete(path);
      this.failures.delete(path);
      log.info(`outbox: uploaded ${agent} file ${meta.id} (${meta.size} bytes)`);
      return true;
    } catch (err) {
      const n = (this.failures.get(path)?.n ?? 0) + 1;
      this.failures.set(path, { sig, n });
      log.warn(`outbox: upload of a ${agent} file failed (${n}/${this.maxFailures}): ${errMsg(err)}`);
      return false;
    }
  }
}
