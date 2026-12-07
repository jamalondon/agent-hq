/**
 * Pure viewport maths for the office camera (no Phaser import, so it is unit-testable).
 *
 * The canvas always fills its container (game.ts sizes it; Phaser Scale.NONE + ResizeObserver).
 * The scene picks the landscape or portrait map with `orientationOf`, zooms so the whole map fits
 * and centres it; whatever is left over beside/above/below the map is filled per the map's
 * `SurroundFill` (see `surroundPlan`). Both 32x32 maps use a flat colour.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Orientation = 'landscape' | 'portrait';

/** Screen width from which the activity side panel starts open in landscape. */
export const FEED_OPEN_MIN_WIDTH = 1280;

/** Smallest zoom we ever return, so a 0x0 (hidden) container can't produce 0 or NaN. */
const MIN_ZOOM = 1 / 64;

/**
 * Largest camera zoom that shows the whole `worldW` x `worldH` map inside a `viewW` x `viewH`
 * canvas. At 1x and above it snaps down to a half step (1, 1.5, 2, …) so pixel art stays crisp;
 * below 1x it is the exact fit (the map is shrinking anyway, and a coarser step would waste space).
 */
export function fitZoom(viewW: number, viewH: number, worldW: number, worldH: number): number {
  if (!(viewW > 0 && viewH > 0 && worldW > 0 && worldH > 0)) return 1;
  const raw = Math.min(viewW / worldW, viewH / worldH);
  if (raw >= 1) return Math.floor(raw * 2) / 2;
  return Math.max(MIN_ZOOM, raw);
}

/** Which office map suits a canvas of this size (square counts as portrait). */
export function orientationOf(width: number, height: number): Orientation {
  return width > height ? 'landscape' : 'portrait';
}

/**
 * Scale for screen-sized UI (name tags, icons, bubbles) placed in the zoomed world, so it keeps
 * the same on-screen size at every camera zoom.
 */
export function uiScaleFor(zoom: number): number {
  return zoom > 0 && Number.isFinite(zoom) ? 1 / zoom : 1;
}

/** Default state of the landscape activity panel for a given screen width. */
export function feedOpenByDefault(screenWidth: number): boolean {
  return screenWidth >= FEED_OPEN_MIN_WIDTH;
}

/**
 * The world-space rectangle a camera of `viewW` x `viewH` screen px at `zoom` shows when it is
 * centred on the middle of the map.
 */
export function visibleWorld(viewW: number, viewH: number, worldW: number, worldH: number, zoom: number): Rect {
  const width = viewW / zoom;
  const height = viewH / zoom;
  return { x: (worldW - width) / 2, y: (worldH - height) / 2, width, height };
}

export type BandSide = 'left' | 'right' | 'top' | 'bottom' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface Band {
  side: BandSide;
  /** World rect the band covers (outside the map). Sizes are whole multiples of `tile`. */
  rect: Rect;
  /** The part of the map texture that is repeated to fill it (x, y, w, h in map px). */
  source: Rect;
}

/**
 * Fill bands around the map so the canvas never shows bare letterbox bars. Each band repeats the
 * strip of map tiles along that edge (a corner repeats its corner tile). Band sizes are rounded up
 * to whole tiles and anchored on the map edge, so the repeat lines up with the map's own tiles.
 * Bands that would be empty are omitted.
 */
export function surroundBands(view: Rect, worldW: number, worldH: number, tile: number): Band[] {
  const t = Math.max(1, Math.min(tile, worldW, worldH));
  const snap = (n: number): number => (n > 0.5 ? Math.ceil(n / t) * t : 0);
  const left = snap(-view.x);
  const right = snap(view.x + view.width - worldW);
  const top = snap(-view.y);
  const bottom = snap(view.y + view.height - worldH);
  const bands: Band[] = [];
  const add = (side: BandSide, rect: Rect, source: Rect): void => {
    if (rect.width > 0 && rect.height > 0) bands.push({ side, rect, source });
  };
  add('left', { x: -left, y: 0, width: left, height: worldH }, { x: 0, y: 0, width: t, height: worldH });
  add('right', { x: worldW, y: 0, width: right, height: worldH }, { x: worldW - t, y: 0, width: t, height: worldH });
  add('top', { x: 0, y: -top, width: worldW, height: top }, { x: 0, y: 0, width: worldW, height: t });
  add('bottom', { x: 0, y: worldH, width: worldW, height: bottom }, { x: 0, y: worldH - t, width: worldW, height: t });
  add('top-left', { x: -left, y: -top, width: left, height: top }, { x: 0, y: 0, width: t, height: t });
  add('top-right', { x: worldW, y: -top, width: right, height: top }, { x: worldW - t, y: 0, width: t, height: t });
  add('bottom-left', { x: -left, y: worldH, width: left, height: bottom }, { x: 0, y: worldH - t, width: t, height: t });
  add('bottom-right', { x: worldW, y: worldH, width: right, height: bottom }, { x: worldW - t, y: worldH - t, width: t, height: t });
  return bands;
}

/**
 * How the space around the map is filled.
 * - `color`: one flat colour (camera background). Use for maps whose border is a plain backdrop,
 *   e.g. the isometric placeholder, where repeating the edge would smear furniture into streaks.
 * - `edge-repeat`: repeat the outermost tile row/column (see `surroundBands`). Use for top-down tile
 *   maps whose edge tiles are clean wall/floor tiles.
 */
export type SurroundFill = { kind: 'color'; color: string } | { kind: 'edge-repeat' };

export interface SurroundPlan {
  /** Camera background colour, or null to keep the game default. */
  background: string | null;
  /** Edge-repeat bands to draw (empty for a flat fill). */
  bands: Band[];
}

/** What to draw around the map for a given fill strategy and visible world rect. */
export function surroundPlan(fill: SurroundFill, view: Rect, worldW: number, worldH: number, tile: number): SurroundPlan {
  if (fill.kind === 'color') return { background: fill.color, bands: [] };
  return { background: null, bands: surroundBands(view, worldW, worldH, tile) };
}
