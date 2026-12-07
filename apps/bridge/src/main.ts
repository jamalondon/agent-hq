#!/usr/bin/env node
import { Bridge, BRIDGE_VERSION } from './bridge.js';
import { ConfigError, loadConfig } from './config.js';
import { errMsg, log, StateStore } from './state.js';

async function main(): Promise<void> {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      log.error(`config: ${err.message}`);
      process.exit(78); // EX_CONFIG: systemd won't hot-loop on a bad env file
    }
    throw err;
  }
  const bridge = new Bridge(cfg, { state: new StateStore(cfg.stateFile) });
  log.info(`agent-hq bridge ${BRIDGE_VERSION} -> ${cfg.hubUrl} (boards: ${cfg.demo ? 'demo' : cfg.boards.join(', ')})`);
  await bridge.start();

  const shutdown = (sig: string) => {
    log.info(`${sig}: stopping`);
    bridge.stop();
    setTimeout(() => process.exit(0), 1_500).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  log.error(`fatal: ${errMsg(err)}`);
  process.exit(1);
});
