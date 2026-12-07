import type { AgentId, AgentStatus } from './agents.js';
import type { ChatMessage, ChatTopic, ConversationSummary } from './chat.js';
import type { Board, EventType, HqEvent } from './events.js';
import type { FileDirection, FileMeta } from './files.js';

export type UserRole = 'owner' | 'family' | 'friends';

export interface PublicUser {
  id: string;
  username: string;
  role: UserRole;
}

/** Name of the httpOnly session cookie set by POST /api/auth/login. */
export const SESSION_COOKIE = 'hq_session';

/** Every error response: Nest's standard shape. */
export interface ApiError {
  statusCode: number;
  message: string | string[];
  error?: string;
}

// ---------- Auth (public) ----------

/** POST /api/auth/login. All three fields are required. Any failure returns 401 "Invalid credentials". */
export interface LoginRequest {
  username: string;
  password: string;
  /** 6-digit TOTP code from the authenticator app. */
  totp: string;
}
export interface LoginResponse {
  user: PublicUser;
}
/** GET /api/auth/me */
export interface MeResponse {
  user: PublicUser;
}

// ---------- Owner API (/api/hq/*, owner session required) ----------

/** GET /api/hq/agents */
export interface AgentsResponse {
  bridgeConnected: boolean;
  agents: AgentStatus[];
}

/** GET /api/hq/events query. Comma-separated lists allowed for agent and type. */
export interface EventsQuery {
  agent?: AgentId | string;
  type?: EventType | string;
  board?: Board;
  taskId?: string;
  /** Return events with id < before (paging backwards). */
  before?: number;
  /** Return events with id > after (catch-up after a reconnect). */
  after?: number;
  /** Default 50, max 200. */
  limit?: number;
}
export interface EventsResponse {
  /** Newest first. */
  events: HqEvent[];
  /** Pass as `before` to get the next (older) page. Null when there is no more. */
  nextBefore: number | null;
}

/** GET /api/hq/chat */
export interface ConversationsResponse {
  conversations: ConversationSummary[];
}
/** GET /api/hq/chat/:agent/messages?before=&limit=&taskId= (taskId: only messages about that card) */
export interface ChatHistoryResponse {
  /** Oldest first (ready to render). */
  messages: ChatMessage[];
  hasMore: boolean;
}
/** POST /api/hq/chat/:agent/messages -> 201 ChatMessage. `text` may be empty only when files are attached. */
export interface SendChatRequest {
  text: string;
  topic?: ChatTopic | null;
  /** Ids of files Jamal uploaded (direction `in`) to attach. */
  fileIds?: string[];
}

/** GET /api/hq/files?direction=&agent=&before=&limit= */
export interface FilesQuery {
  direction?: FileDirection;
  agent?: AgentId;
  /** ISO time; return files created before it. */
  before?: string;
  limit?: number;
}
export interface FilesResponse {
  /** Newest first. */
  files: FileMeta[];
}
/**
 * POST /api/hq/files, multipart/form-data:
 *   file  (required, <= 100 MB)
 *   agent (optional AgentId the file is meant for)
 *   note  (optional, <= 500 chars)
 * -> 201 FileMeta. 413 when too large.
 */
export interface UploadFileFields {
  agent?: AgentId;
  note?: string;
}

// ---------- Bridge API (/api/bridge/*, Authorization: Bearer BRIDGE_TOKEN) ----------

/** GET /api/bridge/files/pending -> inbound files not yet acked, oldest first. */
export interface PendingFilesResponse {
  files: FileMeta[];
}

/** Route table, for reference and for clients that want constants. */
export const API_ROUTES = {
  health: 'GET /api/health',
  login: 'POST /api/auth/login',
  logout: 'POST /api/auth/logout',
  me: 'GET /api/auth/me',
  agents: 'GET /api/hq/agents',
  office: 'GET /api/hq/office',
  events: 'GET /api/hq/events',
  conversations: 'GET /api/hq/chat',
  chatHistory: 'GET /api/hq/chat/:agent/messages',
  chatSend: 'POST /api/hq/chat/:agent/messages',
  filesList: 'GET /api/hq/files',
  fileUpload: 'POST /api/hq/files',
  fileMeta: 'GET /api/hq/files/:id',
  fileDownload: 'GET /api/hq/files/:id/download',
  bridgePending: 'GET /api/bridge/files/pending',
  bridgeDownload: 'GET /api/bridge/files/:id/download',
  bridgeAck: 'POST /api/bridge/files/:id/ack',
  bridgeUpload: 'POST /api/bridge/files',
} as const;
