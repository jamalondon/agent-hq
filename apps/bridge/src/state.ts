import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Tiny structured logger. Never pass chat text, file contents or tokens to it. */
export const log = {
  info: (msg: string) => void process.stdout.write(`${new Date().toISOString()} info ${msg}\n`),
  warn: (msg: string) => console.warn(`${new Date().toISOString()} warn ${msg}`),
  error: (msg: string) => console.error(`${new Date().toISOString()} error ${msg}`),
};

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface PersistedState {
  /** Last task_events id read per board. */
  cursors: Record<string, number>;
  /** Owner chat message ids already handled (bounded, newest last). */
  chatDone: number[];
  /** Inbound file ids already written to ~/HQ/Inbox -> local path (so a failed ack never re-downloads). */
  filesSaved: Record<string, string>;
}

const MAX_CHAT_IDS = 2_000;
const MAX_FILE_IDS = 2_000;

/** JSON file state with atomic writes. Small and rewritten on change. */
export class StateStore {
  readonly data: PersistedState;

  constructor(private readonly file: string) {
    this.data = { cursors: {}, chatDone: [], filesSaved: {} };
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedState>;
      if (raw.cursors && typeof raw.cursors === 'object') this.data.cursors = raw.cursors;
      if (Array.isArray(raw.chatDone)) this.data.chatDone = raw.chatDone.filter((n) => Number.isInteger(n));
      if (raw.filesSaved && typeof raw.filesSaved === 'object') this.data.filesSaved = raw.filesSaved;
    } catch {
      /* first run or unreadable: start fresh */
    }
  }

  hasChat(id: number): boolean {
    return this.data.chatDone.includes(id);
  }

  addChat(id: number): void {
    if (this.hasChat(id)) return;
    this.data.chatDone.push(id);
    if (this.data.chatDone.length > MAX_CHAT_IDS) this.data.chatDone.splice(0, this.data.chatDone.length - MAX_CHAT_IDS);
    this.save();
  }

  addFile(id: string, path: string): void {
    this.data.filesSaved[id] = path;
    const keys = Object.keys(this.data.filesSaved);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_FILE_IDS))) delete this.data.filesSaved[k];
    this.save();
  }

  setCursor(board: string, id: number): void {
    if (this.data.cursors[board] === id) return;
    this.data.cursors[board] = id;
    this.save();
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
