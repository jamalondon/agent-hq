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
 * The canvas always matches `parent`'s size (sized by us, see below); the scene zooms/centres the map to fit.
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
    // We size the canvas ourselves (below) instead of Scale.RESIZE: Phaser's poll happily shrinks the
    // renderer to 0x0 when the office is hidden and does not reliably grow it back, which left a
    // blank office after visiting another page until a full reload (v1.0 bug).
    scale: { mode: Phaser.Scale.NONE },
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

  // Re-fit whenever the container changes size (window resize, rotation, feed panel toggle, page
  // shown again). Flag it here and apply at the start of the next game tick, so the resize and the
  // redraw land in the same frame (no blank flash). A 0x0 parent (hidden) is ignored: the canvas
  // keeps its last size and is refitted as soon as the parent has a real size again.
  let resizePending = true;
  const refresh = (): void => {
    resizePending = true;
  };
  const onPreStep = (): void => {
    if (!resizePending) return;
    const w = Math.floor(parent.clientWidth);
    const h = Math.floor(parent.clientHeight);
    if (w < 1 || h < 1) return; // still hidden: keep the flag, try again next tick
    resizePending = false;
    if (w !== game.scale.width || h !== game.scale.height) game.scale.resize(w, h);
  };
  game.events.on(Phaser.Core.Events.PRE_STEP, onPreStep);
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh);
  observer?.observe(parent);
  window.addEventListener('orientationchange', refresh);
  window.addEventListener('resize', refresh);
  // Safari can drop the WebGL context of a canvas that sat hidden; Phaser restores it, we refit.
  game.events.once(Phaser.Core.Events.READY, () => game.renderer?.on?.(Phaser.Renderer.Events.RESTORE_WEBGL, refresh));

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
      window.removeEventListener('resize', refresh);
      game.events.off(Phaser.Core.Events.PRE_STEP, onPreStep);
      scene?.destroyActors();
      scene = null;
      game.destroy(true);
    },
  };
}
