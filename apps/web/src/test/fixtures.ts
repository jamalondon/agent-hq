import type { HqEvent } from '@agent-hq/shared';

let nextId = 1;

/** Build an HqEvent with defaults (unique increasing ids). */
export function ev(partial: Partial<HqEvent> & Pick<HqEvent, 'type'>): HqEvent {
  return {
    id: nextId++,
    agent: null,
    targetAgent: null,
    board: null,
    taskId: null,
    title: null,
    summary: null,
    payload: {},
    source: 'bridge',
    createdAt: '2026-12-04T12:00:00.000Z',
    ...partial,
  } as HqEvent;
}

/** Minimal JSON fetch mock: routes are matched by `METHOD path` prefix (query string ignored unless given). */
export function mockFetch(routes: Record<string, (req: { url: string; body: unknown }) => { status?: number; body?: unknown }>) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const key = Object.keys(routes).find((k) => {
      const [m, p] = k.split(' ');
      return m === method && url.startsWith(p!);
    });
    if (!key) return new Response(JSON.stringify({ statusCode: 404, message: 'not mocked' }), { status: 404 });
    const res = routes[key]!({ url, body });
    const status = res.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(res.body ?? {}), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { fn, calls };
}
