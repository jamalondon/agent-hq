import Phaser from 'phaser';
import type { AgentId, InteractionKind } from '@agent-hq/shared';
import type { OfficeModel } from '../live/officeModel';
import { OfficeScene } from './OfficeScene';
import { OFFICE_MAP } from './layout';

export interface OfficeController {
  setModel(model: OfficeModel): void;
  interaction(from: AgentId, to: AgentId, kind: InteractionKind): void;
  destroy(): void;
}

/**
 * Boot Phaser inside `parent`. Loaded lazily (own chunk) by OfficeView.
 * The canvas always matches `parent`'s size (Scale.RESIZE); the scene zooms/centres the map to fit.
 */
export function createOfficeGame(parent: HTMLElement, initial: OfficeModel, opts: { debug?: boolean } = {}): OfficeController {
  let scene: OfficeScene | null = null;
  let latest = initial;
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    width: Math.max(1, parent.clientWidth),
    height: Math.max(1, parent.clientHeight),
    // Same colour as a flat map surround, so the first frame before the scene fits doesn't flash dark.
    backgroundColor: OFFICE_MAP.fill.kind === 'color' ? OFFICE_MAP.fill.color : '#11151c',
    pixelArt: true,
    banner: false,
    scale: { mode: Phaser.Scale.RESIZE, resizeInterval: 100 },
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

  // Re-fit whenever the container changes size (window resize, rotation, feed panel toggle, tab
  // shown again). Phaser's own poll is not enough: on rotation its orientationchange handler
  // refreshes with the old size and then quietly stores the new parent size, so the poll never
  // sees a change and the canvas stays stale. So we flag it here and, at the start of the next
  // game tick, re-read the parent bounds and refresh. Doing it inside the tick (not in this
  // callback) means the resize and the redraw land in the same frame: no blank flash.
  let resizePending = false;
  const refresh = (): void => {
    resizePending = true;
  };
  const onPreStep = (): void => {
    if (!resizePending) return;
    resizePending = false;
    game.scale.getParentBounds();
    game.scale.refresh();
  };
  game.events.on(Phaser.Core.Events.PRE_STEP, onPreStep);
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh);
  observer?.observe(parent);
  window.addEventListener('orientationchange', refresh);

  return {
    setModel(model) {
      latest = model;
      scene?.setAgents(model.agents);
    },
    interaction(from, to, kind) {
      scene?.playInteraction(from, to, kind);
    },
    destroy() {
      observer?.disconnect();
      window.removeEventListener('orientationchange', refresh);
      game.events.off(Phaser.Core.Events.PRE_STEP, onPreStep);
      scene?.destroyActors();
      scene = null;
      game.destroy(true);
    },
  };
}
