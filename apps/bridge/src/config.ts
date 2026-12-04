import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentId, Board } from '@agent-hq/shared';

/** Hermes profile that runs each agent. `milo` is the `default` profile. */
export const AGENT_PROFILES: Record<AgentId, string> = {
  milo: 'default',
  shilo: 'shilo',
  rilo: 'rilo',
  hilo: 'hilo',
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
}

export class ConfigError extends Error {}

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
  };
}

/** http(s)://host -> ws(s)://host/bridge */
export function bridgeWsUrl(hubUrl: string): string {
  return `${hubUrl.replace(/^http/, 'ws')}/bridge`;
}
