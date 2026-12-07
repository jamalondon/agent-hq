import type { AgentId } from './agents.js';

/**
 * in  = Jamal -> Dell (uploaded in the dashboard; the bridge copies it to ~/HQ/Inbox/<date>/).
 * out = agent -> Jamal (dropped in ~/HQ/Outbox/<agent>/ on the Dell; downloadable in the dashboard).
 */
export type FileDirection = 'in' | 'out';

export const FILE_LIMITS = {
  /** 100 MB upload cap. Larger uploads get HTTP 413. */
  maxBytes: 100 * 1024 * 1024,
  nameMaxChars: 255,
  noteMaxChars: 500,
} as const;

export interface FileMeta {
  /** UUID. */
  id: string;
  direction: FileDirection;
  /** in: optional agent the file is meant for. out: the agent that sent it. */
  agent: AgentId | null;
  /** Sanitized original file name (no path parts). */
  name: string;
  size: number;
  /** As reported at upload. Downloads are always served as application/octet-stream attachments. */
  mimeType: string;
  sha256: string;
  note: string | null;
  /** ISO 8601. */
  createdAt: string;
  /** in: when the bridge acked the copy to ~/HQ/Inbox. out: always null. */
  deliveredAt: string | null;
}
