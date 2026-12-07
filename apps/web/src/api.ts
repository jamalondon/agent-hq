import type {
  AgentId,
  ApiError,
  ChatHistoryResponse,
  ChatMessage,
  FileMeta,
  FilesQuery,
  FilesResponse,
  SendChatRequest,
  EventsQuery,
  EventsResponse,
  LoginRequest,
  LoginResponse,
  MeResponse,
  OfficeResponse,
  PublicUser,
} from '@agent-hq/shared';

/** A non-2xx response from the hub. `status` 401 = signed out / bad login, 429 = rate limited. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const err = (await res.json()) as Partial<ApiError>;
      if (err.message) message = Array.isArray(err.message) ? err.message.join(', ') : err.message;
    } catch {
      // non-JSON error body
    }
    throw new HttpError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function login(req: LoginRequest): Promise<PublicUser> {
  return (await request<LoginResponse>('POST', '/api/auth/login', req)).user;
}

export async function logout(): Promise<void> {
  await request<void>('POST', '/api/auth/logout');
}

/** The signed-in user, or null when signed out (401). */
export async function me(): Promise<PublicUser | null> {
  try {
    return (await request<MeResponse>('GET', '/api/auth/me')).user;
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) return null;
    throw err;
  }
}

export function getOffice(): Promise<OfficeResponse> {
  return request<OfficeResponse>('GET', '/api/hq/office');
}

export function getEvents(query: EventsQuery = {}): Promise<EventsResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return request<EventsResponse>('GET', `/api/hq/events${qs ? `?${qs}` : ''}`);
}

// ---------------- v1.1: chat + files ----------------

export function getChatHistory(agent: AgentId, q: { taskId?: string; before?: number; limit?: number } = {}): Promise<ChatHistoryResponse> {
  const params = new URLSearchParams();
  if (q.taskId) params.set('taskId', q.taskId);
  if (q.before) params.set('before', String(q.before));
  if (q.limit) params.set('limit', String(q.limit));
  const qs = params.toString();
  return request<ChatHistoryResponse>('GET', `/api/hq/chat/${agent}/messages${qs ? `?${qs}` : ''}`);
}

export function sendChat(agent: AgentId, req: SendChatRequest): Promise<ChatMessage> {
  return request<ChatMessage>('POST', `/api/hq/chat/${agent}/messages`, req);
}

export function listFiles(q: FilesQuery = {}): Promise<FilesResponse> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  const qs = params.toString();
  return request<FilesResponse>('GET', `/api/hq/files${qs ? `?${qs}` : ''}`);
}

export function fileDownloadUrl(id: string): string {
  return `/api/hq/files/${encodeURIComponent(id)}/download`;
}

/**
 * Upload one file (multipart). XHR rather than fetch so the composer can show progress.
 * `signal` aborts the upload (Jamal removed the chip).
 */
export function uploadFile(
  file: File,
  opts: { agent?: AgentId | null; note?: string; onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<FileMeta> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/hq/files');
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* non-JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as FileMeta);
      const msg = (body as Partial<ApiError> | null)?.message;
      reject(new HttpError(xhr.status, (Array.isArray(msg) ? msg.join(', ') : msg) || (xhr.status === 413 ? 'File is too large (100 MB max)' : `HTTP ${xhr.status}`)));
    };
    xhr.onerror = () => reject(new HttpError(0, 'Upload failed (network)'));
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    opts.signal?.addEventListener('abort', () => xhr.abort());
    const form = new FormData();
    if (opts.agent) form.append('agent', opts.agent);
    if (opts.note) form.append('note', opts.note);
    form.append('file', file, file.name);
    xhr.send(form);
  });
}
