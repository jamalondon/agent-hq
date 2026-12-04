import type {
  ApiError,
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
