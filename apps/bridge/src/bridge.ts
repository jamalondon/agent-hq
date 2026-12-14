import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentId, AgentPresence, HubToBridgeMessage, OfficeState } from '@agent-hq/shared';
import { AGENT_IDS } from '@agent-hq/shared';
import { ChatRunner, hermesChat, type HermesRunResult, type RunAgentOptions } from './chat.js';
import { AGENT_PROFILES, bridgeWsUrl, type BridgeConfig } from './config.js';
import { DemoDriver } from './demo.js';
import { HubRest, InboxSync, OutboxWatcher } from './files.js';
import { HermesActivity, JsonlTailer, pumpHermesEvents, SessionResolver } from './hermes-events.js';
import { HubClient } from './hub-client.js';
import { homeStates, mapKanbanEvent, SqliteKanbanReader, type KanbanReader, type KanbanSnapshot } from './kanban.js';
import { RestKanbanReader } from './kanban-rest.js';
import { OfficeModel, type Timers } from './office.js';
import { errMsg, log, type StateStore } from './state.js';

export const BRIDGE_VERSION = '0.1.0';

export interface BridgeDeps {
  state: StateStore;
  readers?: KanbanReader[];
  runHermes?: (o: RunAgentOptions) => Promise<HermesRunResult>;
  fetchImpl?: typeof fetch;
  /** Is this agent's Hermes profile installed? Default: checks ~/.hermes(/profiles/<p>). */
  profileExists?: (agent: AgentId) => boolean;
  officeTimers?: Timers;
  /** fetch for the loopback Hermes API (session lookups). Default: global fetch. */
  hermesFetch?: typeof fetch;
}

export class Bridge {
  readonly hub: HubClient;
  readonly office: OfficeModel;
  readonly chat: ChatRunner;
  readonly inbox: InboxSync;
  readonly outbox: OutboxWatcher;
  readonly activity: HermesActivity;
  private readonly readers: KanbanReader[];
  private readonly profileExists: (agent: AgentId) => boolean;
  private readonly kanbanHome = new Map<AgentId, OfficeState>();
  private readonly lastPresence = new Map<AgentId, string>();
  private readonly timers: NodeJS.Timeout[] = [];
  private demo: DemoDriver | null = null;
  private polling = false;
  private lastPollError = '';
  private pumping = false;
  private lastPumpError = '';

  constructor(
    private readonly cfg: BridgeConfig,
    private readonly deps: BridgeDeps,
  ) {
    this.readers =
      deps.readers ??
      (cfg.demo
        ? []
        : cfg.boards.map((b) =>
            cfg.kanbanSource === 'rest' && cfg.hermesDashboardToken
              ? new RestKanbanReader(b, cfg.hermesDashboardUrl, cfg.hermesDashboardToken)
              : SqliteKanbanReader.forBoard(cfg.hermesHome, b),
          ));
    this.profileExists =
      deps.profileExists ??
      ((agent) => {
        const p = AGENT_PROFILES[agent];
        return existsSync(p === 'default' ? join(cfg.hermesHome, 'config.yaml') : join(cfg.hermesHome, 'profiles', p));
      });

    this.hub = new HubClient({
      url: bridgeWsUrl(cfg.hubUrl),
      token: cfg.bridgeToken,
      version: BRIDGE_VERSION,
      reconnectMinMs: cfg.reconnectMinMs,
      reconnectMaxMs: cfg.reconnectMaxMs,
      onMessage: (m) => this.onHubMessage(m),
      onConnected: () => this.onConnected(),
    });
    this.office = new OfficeModel((event) => this.hub.send({ type: 'event', event }), deps.officeTimers);
    this.activity = new HermesActivity(() => this.refreshAgents(), deps.officeTimers);
    const rest = new HubRest(cfg.hubUrl, cfg.bridgeToken, deps.fetchImpl);
    this.inbox = new InboxSync({
      rest,
      hqDir: cfg.hqDir,
      saved: (id) => deps.state.data.filesSaved[id],
      markSaved: (id, path) => deps.state.addFile(id, path),
    });
    this.outbox = new OutboxWatcher({ rest, hqDir: cfg.hqDir });
    this.chat = new ChatRunner({
      send: (m) => this.hub.send(m),
      run: deps.runHermes ?? hermesChat(cfg),
      hasDone: (id) => deps.state.hasChat(id),
      markDone: (id) => deps.state.addChat(id),
      onBusyChange: () => this.refreshAgents(),
      hermesBin: cfg.hermesBin,
      cwd: cfg.hqDir,
      timeoutMs: cfg.chatTimeoutMs,
      sessionPrefix: cfg.chatSessionPrefix,
      hqDir: cfg.hqDir,
      // Chat and the file copy race (the upload lands just before the message): pull the inbox now
      // and wait up to ~30 s for the attached file to be on disk before running the agent.
      attachmentPath: async (id) => {
        for (let i = 0; i < 30; i++) {
          const p = deps.state.data.filesSaved[id];
          if (p) return p;
          await this.inbox.sync();
          if (deps.state.data.filesSaved[id]) return deps.state.data.filesSaved[id];
          await new Promise((r) => setTimeout(r, 1000));
        }
        return null;
      },
    });
  }

  async start(): Promise<void> {
    await this.outbox.ensureDirs();
    if (this.cfg.demo) {
      log.info('demo mode: emitting fake office events (kanban boards are not read)');
      this.demo = new DemoDriver(this.office);
      this.demo.start();
    } else {
      void this.pollKanban();
      this.every(this.cfg.kanbanPollMs, () => void this.pollKanban());
      this.startHermesEvents();
    }
    this.every(this.cfg.statusIntervalMs, () => this.sendStatuses());
    this.outbox.start(this.cfg.outboxPollMs, () => this.hub.connected);
    this.hub.start();
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
    this.demo?.stop();
    this.outbox.stop();
    this.office.stop();
    this.activity.stop();
    this.hub.stop();
    for (const r of this.readers) r.close();
  }

  private every(ms: number, fn: () => void): void {
    this.timers.push(setInterval(fn, ms));
  }

  /**
   * Live desk activity from the hq-observer log. Sessions resolve to an agent only through a profile's
   * API key, so with no keys nothing could resolve and the tail is not started.
   */
  private startHermesEvents(): void {
    if (!Object.keys(this.cfg.hermesApiKeys).length) {
      log.info('hermes events: no HERMES_API_KEY set, live activity is off');
      return;
    }
    const tailer = new JsonlTailer(this.cfg.hermesEventsFile);
    const resolver = new SessionResolver(this.cfg.hermesApiUrl, this.cfg.hermesApiKeys, this.deps.hermesFetch);
    tailer.read(); // position at the end now; nothing older is replayed
    this.every(this.cfg.eventsPollMs, () => {
      if (this.pumping) return;
      this.pumping = true;
      pumpHermesEvents(tailer, resolver, this.activity)
        .then(() => (this.lastPumpError = ''))
        .catch((err: unknown) => {
          const msg = `hermes events: ${errMsg(err)}`;
          if (msg !== this.lastPumpError) log.warn(msg);
          this.lastPumpError = msg;
        })
        .finally(() => (this.pumping = false));
    });
  }

  private onConnected(): void {
    this.sendStatuses();
    this.office.resync();
    void this.inbox.sync();
  }

  private onHubMessage(m: HubToBridgeMessage): void {
    switch (m.type) {
      case 'chat.deliver':
        this.chat.deliver(m.message);
        break;
      case 'file.available':
        void this.inbox.sync();
        break;
      default:
        break;
    }
  }

  /** Read new kanban events from every board, send them up, then refresh desk states. */
  async pollKanban(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const snaps: KanbanSnapshot[] = [];
      for (const r of this.readers) {
        try {
          await r.refresh?.(this.deps.state.data.cursors[r.board]);
          this.readBoard(r);
          const s = r.snapshot();
          if (s) snaps.push(s);
        } catch (err) {
          const msg = `kanban ${r.board}: ${errMsg(err)}`;
          if (msg !== this.lastPollError) log.warn(msg);
          this.lastPollError = msg;
        }
      }
      const homes = homeStates(snaps);
      for (const a of AGENT_IDS) this.kanbanHome.set(a, homes.get(a) ?? 'idle');
      this.refreshAgents();
    } finally {
      this.polling = false;
    }
  }

  private readBoard(r: KanbanReader): void {
    let cursor = this.deps.state.data.cursors[r.board];
    if (cursor === undefined) {
      // First run: start from now. History is not replayed into the feed.
      const max = r.maxEventId();
      if (max === null) return;
      this.deps.state.setCursor(r.board, max);
      log.info(`kanban ${r.board}: starting after event ${max}`);
      return;
    }
    for (;;) {
      const rows = r.eventsAfter(cursor, 500);
      if (!rows?.length) return;
      for (const ev of rows) {
        const mapped = mapKanbanEvent(r.board, ev);
        for (const event of mapped.tasks) this.hub.send({ type: 'event', event });
        const occurredAt = new Date(ev.createdAt * 1000).toISOString();
        for (const i of mapped.interactions) this.office.interact(i.from, i.to, i.kind, occurredAt);
        cursor = ev.id;
      }
      this.deps.state.setCursor(r.board, cursor);
      if (rows.length < 500) return;
    }
  }

  /** Desk state = kanban state, or `working` while the agent answers a chat or is busy in Hermes. Presence follows. */
  private refreshAgents(): void {
    if (!this.demo) {
      for (const a of AGENT_IDS) {
        const k = this.kanbanHome.get(a) ?? 'idle';
        this.office.setHome(a, k === 'idle' && (this.chat.isBusy(a) || this.activity.isBusy(a)) ? 'working' : k);
      }
    }
    for (const a of AGENT_IDS) {
      const p = this.presence(a);
      if (this.lastPresence.get(a) !== `${p.presence}|${p.detail}`) this.sendStatus(a);
    }
  }

  presence(agent: AgentId): { presence: AgentPresence; detail: string | null } {
    if (!this.profileExists(agent)) return { presence: 'offline', detail: 'profile not installed' };
    if (this.chat.isBusy(agent)) return { presence: 'busy', detail: 'answering chat' };
    const k = this.kanbanHome.get(agent);
    if (k === 'working') return { presence: 'busy', detail: 'working on a card' };
    if (k === 'reviewing') return { presence: 'busy', detail: 'reviewing a card' };
    if (this.activity.isBusy(agent)) {
      const tool = this.activity.tool(agent);
      return { presence: 'busy', detail: tool ? `using ${tool}` : 'thinking' };
    }
    return { presence: 'online', detail: null };
  }

  private sendStatus(agent: AgentId): void {
    const { presence, detail } = this.presence(agent);
    this.lastPresence.set(agent, `${presence}|${detail}`);
    this.hub.send({ type: 'agent.status', agent, presence, detail });
  }

  sendStatuses(): void {
    for (const a of AGENT_IDS) this.sendStatus(a);
  }
}
