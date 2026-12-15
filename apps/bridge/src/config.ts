import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentId, Board } from '@agent-hq/shared';

/** Hermes profile that runs each agent. `milo` is the `default` profile. */
export const AGENT_PROFILES: Record<AgentId, string> = {
  milo: 'default',
  shilo: 'shilo',
  rilo: 'rilo',
  hilo: 'hilo',
  lilo: 'lilo',
};

export interface BridgeConfig {
  /** Hub base URL, e.g. https://hq-production-938d678a.up.railway.app */
  hubUrl: string;
  bridgeToken: string;
  /** ~/HQ (Inbox/ and Outbox/<agent>/ live here). */
  hqDir: string;
  /** Hermes home (~/.hermes): profiles/ and kanban/boards/<board>/kanban.db. */
  hermesHome: string;
  hermesBin: string;
  boards: Board[];
  /** Where cursors and seen chat ids are kept between restarts. */
  stateFile: string;
  demo: boolean;
  kanbanPollMs: number;
  outboxPollMs: number;
  statusIntervalMs: number;
  chatTimeoutMs: number;
  /** Hermes session name per agent conversation: `<prefix>-<agent>`. */
  chatSessionPrefix: string;
  reconnectMinMs: number;
  reconnectMaxMs: number;
  /** Hermes gateway API server (loopback only), e.g. http://127.0.0.1:8642. */
  hermesApiUrl: string;
  /**
   * API_SERVER_KEY per agent. An agent with a key chats over the API server; one without
   * keeps the `hermes -p <profile> chat` spawn. milo = HERMES_API_KEY, others = HERMES_API_KEY_<AGENT>.
   */
  hermesApiKeys: Partial<Record<AgentId, string>>;
  /** `sqlite` (default): read kanban.db read-only. `rest`: a running `hermes serve` (opt-in). */
  kanbanSource: 'sqlite' | 'rest';
  /** `hermes serve` base URL + session token (loopback only). Only used when KANBAN_SOURCE=rest. */
  hermesDashboardUrl: string;
  hermesDashboardToken: string | null;
  /** hq-observer plugin output (one JSON line per Hermes hook). */
  hermesEventsFile: string;
  eventsPollMs: number;
}

export class ConfigError extends Error {}

/** Only loopback Hermes URLs: the Hermes backends have write routes and must never leave the Dell. */
function loopbackUrl(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
  const raw = (env[key] ?? '').trim().replace(/\/+$/, '') || fallback;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ConfigError(`${key} must be a URL`);
  }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
    throw new ConfigError(`${key} must be http://127.0.0.1:<port> (loopback only)`);
  }
  return raw;
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new ConfigError(`${key} must be an integer >= ${min}`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const demo = env.BRIDGE_DEMO === '1' || env.BRIDGE_DEMO === 'true';
  const hubUrl = (env.HUB_URL ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(hubUrl)) throw new ConfigError('HUB_URL must be set (https://<hub host>)');
  const bridgeToken = (env.BRIDGE_TOKEN ?? '').trim();
  if (bridgeToken.length < 32) throw new ConfigError('BRIDGE_TOKEN must be set (>= 32 chars, same value as on the hub)');
  const home = homedir();
  const boards = (env.BRIDGE_BOARDS ?? 'personal,kingdom-brands')
    .split(',')
    .map((b) => b.trim())
    .filter(Boolean);
  for (const b of boards) {
    if (b !== 'personal' && b !== 'kingdom-brands') throw new ConfigError(`BRIDGE_BOARDS: unknown board "${b}"`);
  }
  const hermesApiKeys: Partial<Record<AgentId, string>> = {};
  for (const agent of Object.keys(AGENT_PROFILES) as AgentId[]) {
    const key = (env[agent === 'milo' ? 'HERMES_API_KEY' : `HERMES_API_KEY_${agent.toUpperCase()}`] ?? '').trim();
    if (key) hermesApiKeys[agent] = key;
  }
  const kanbanSource = env.KANBAN_SOURCE || 'sqlite';
  if (kanbanSource !== 'sqlite' && kanbanSource !== 'rest') throw new ConfigError('KANBAN_SOURCE must be sqlite or rest');
  const hermesDashboardToken = (env.HERMES_DASHBOARD_TOKEN ?? '').trim() || null;
  if (kanbanSource === 'rest' && !hermesDashboardToken) {
    throw new ConfigError('KANBAN_SOURCE=rest needs HERMES_DASHBOARD_TOKEN (the `hermes serve` session token)');
  }
  return {
    hubUrl,
    bridgeToken,
    hqDir: env.HQ_DIR || join(home, 'HQ'),
    hermesHome: env.HERMES_HOME_DIR || join(home, '.hermes'),
    hermesBin: env.HERMES_BIN || 'hermes',
    boards: boards as Board[],
    stateFile: env.BRIDGE_STATE_FILE || join(home, '.local', 'state', 'agent-hq-bridge', 'state.json'),
    demo,
    kanbanPollMs: int(env, 'KANBAN_POLL_MS', 3_000, 250),
    outboxPollMs: int(env, 'OUTBOX_POLL_MS', 5_000, 100),
    statusIntervalMs: int(env, 'STATUS_INTERVAL_MS', 60_000, 1_000),
    chatTimeoutMs: int(env, 'CHAT_TIMEOUT_MS', 15 * 60_000, 1_000),
    chatSessionPrefix: env.CHAT_SESSION_PREFIX || 'agent-hq',
    reconnectMinMs: int(env, 'RECONNECT_MIN_MS', 1_000, 10),
    reconnectMaxMs: int(env, 'RECONNECT_MAX_MS', 60_000, 10),
    hermesApiUrl: loopbackUrl(env, 'HERMES_API_URL', 'http://127.0.0.1:8642'),
    hermesApiKeys,
    kanbanSource,
    hermesDashboardUrl: loopbackUrl(env, 'HERMES_DASHBOARD_URL', 'http://127.0.0.1:9119'),
    hermesDashboardToken,
    hermesEventsFile: env.HERMES_EVENTS_FILE || join(home, '.local', 'state', 'agent-hq-bridge', 'hermes-events.jsonl'),
    eventsPollMs: int(env, 'HERMES_EVENTS_POLL_MS', 500, 50),
  };
}

/** http(s)://host -> ws(s)://host/bridge */
export function bridgeWsUrl(hubUrl: string): string {
  return `${hubUrl.replace(/^http/, 'ws')}/bridge`;
}
