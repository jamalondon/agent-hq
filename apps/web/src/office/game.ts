import Phaser from 'phaser';
import type { AgentId, InteractionKind } from '@agent-hq/shared';
import type { OfficeModel } from '../live/officeModel';
import { WORLD } from './layout';
import { OfficeScene } from './OfficeScene';

export interface OfficeController {
  setModel(model: OfficeModel): void;
  interaction(from: AgentId, to: AgentId, kind: InteractionKind): void;
  destroy(): void;
}

/** Boot Phaser inside `parent`. Loaded lazily (own chunk) by OfficeView. */
export function createOfficeGame(parent: HTMLElement, initial: OfficeModel, opts: { debug?: boolean } = {}): OfficeController {
  let scene: OfficeScene | null = null;
  let latest = initial;
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    width: WORLD.width,
    height: WORLD.height,
    backgroundColor: '#11151c',
    pixelArt: true,
    banner: false,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    audio: { noAudio: true },
    input: { mouse: false, touch: false, keyboard: false, gamepad: false },
  });
  game.scene.add('office', OfficeScene, true, {
    agents: initial.agents,
    debug: opts.debug,
    onReady: (s: OfficeScene) => {
      scene = s;
      s.setAgents(latest.agents);
    },
  });
  return {
    setModel(model) {
      latest = model;
      scene?.setAgents(model.agents);
    },
    interaction(from, to, kind) {
      scene?.playInteraction(from, to, kind);
    },
    destroy() {
      scene?.destroyActors();
      scene = null;
      game.destroy(true);
    },
  };
}
