import { AGENT_IDS, type AgentId, type OfficeAgent } from '@agent-hq/shared';
import type { Orientation, SurroundFill } from './viewport';
import landscapeData from '../../public/game/office/office_landscape.json';
import portraitData from '../../public/game/office/office_portrait.json';

/**
 * Office floor plans in world pixels. Two maps (landscape 30x17 tiles, portrait 17x30 tiles) are
 * built from ONE 16x16 tile set by tools/art/sprites32/office.py; each map's JSON carries every
 * gameplay point. All points are sprite foot positions (the sprite origin sits at the feet).
 */

export interface Point {
  x: number;
  y: number;
}

export type Facing = 'front' | 'back' | 'left' | 'right';

/** The map image and its grid. */
export interface OfficeMap {
  /** Texture key, unique per orientation. */
  key: string;
  /** File under public/game/. */
  image: string;
  /** Pixel size of `image` (world units). */
  width: number;
  height: number;
  /** Tile edge in px. */
  tileSize: number;
  /** How the space around the map is filled when the screen's shape differs from the map's. */
  fill: SurroundFill;
}

export interface Desk {
  /** Where the agent's feet are when working at their desk. */
  seat: Point;
  /** Which way they face while seated. */
  facing: Facing;
  /** Open-floor point next to the desk; every walk to/from this desk passes through it. */
  aisle: Point;
  /** Single default visitor slot. */
  visitor: Point;
  /** Walkable slots for visitors. */
  visitorSlots: Point[];
  /**
   * Part of the map redrawn ABOVE a seated agent so the desk front hides their legs (x, y, w, h).
   * Null when nothing needs to cover the agent.
   */
  cover: [number, number, number, number] | null;
}

export interface OfficeLayout {
  orientation: Orientation;
  map: OfficeMap;
  world: { width: number; height: number };
  desks: Record<AgentId, Desk>;
  meeting: { center: Point; seats: Record<AgentId, Point> };
  /** Where a reviewer stands at Rilo's desk. */
  review: Point;
  /** Open floor spots for idle strolls (a pure UI effect; the hub never invents motion). */
  wander: Point[];
  /** walkable[row][col] = 1 when an agent may stand on that tile. */
  walkable: number[][];
}

/** Shape of public/game/office/office_<orientation>.json (only the fields the game reads). */
interface OfficeJson {
  image: string;
  tileSize: number;
  width: number;
  height: number;
  fill: string;
  desks: Record<string, { seat: Point; facing: string; aisle: Point; visitorSlots: Point[]; cover: number[] | null }>;
  meeting: { center: Point; seats: Record<string, Point> };
  review: Point;
  wander: Point[];
  walkable: number[][];
}

function asFacing(f: string): Facing {
  if (f === 'back' || f === 'up') return 'back';
  if (f === 'left' || f === 'right') return f;
  return 'front';
}

function buildLayout(orientation: Orientation, d: OfficeJson): OfficeLayout {
  const desks = {} as Record<AgentId, Desk>;
  const seats = {} as Record<AgentId, Point>;
  for (const id of AGENT_IDS) {
    const desk = d.desks[id];
    const seat = d.meeting.seats[id];
    if (!desk || !seat) throw new Error(`office_${orientation}.json is missing ${id}`);
    const cover = desk.cover && desk.cover.length === 4 ? (desk.cover as [number, number, number, number]) : null;
    desks[id] = {
      seat: desk.seat,
      facing: asFacing(desk.facing),
      aisle: desk.aisle,
      visitor: desk.visitorSlots[0] ?? desk.aisle,
      visitorSlots: desk.visitorSlots,
      cover,
    };
    seats[id] = seat;
  }
  return {
    orientation,
    map: {
      key: `office-${orientation}`,
      image: `office/${d.image}`,
      width: d.width,
      height: d.height,
      tileSize: d.tileSize,
      fill: { kind: 'color', color: d.fill },
    },
    world: { width: d.width, height: d.height },
    desks,
    meeting: { center: d.meeting.center, seats },
    review: d.review,
    wander: d.wander,
    walkable: d.walkable,
  };
}

export const LAYOUTS: Record<Orientation, OfficeLayout> = {
  landscape: buildLayout('landscape', landscapeData as OfficeJson),
  portrait: buildLayout('portrait', portraitData as OfficeJson),
};

/** The map that suits a container of this size. */
export function layoutFor(orientation: Orientation): OfficeLayout {
  return LAYOUTS[orientation];
}

/** Both maps share one surround colour, so the canvas background never changes between them. */
export const OFFICE_FILL: SurroundFill = LAYOUTS.landscape.map.fill;

/** Where an agent should be for its office snapshot entry. */
export function targetFor(
  layout: OfficeLayout,
  a: Pick<OfficeAgent, 'agent' | 'at' | 'withAgent'>,
): { point: Point; facing: Facing; key: string } {
  if (a.at === 'meeting') {
    const p = layout.meeting.seats[a.agent];
    const c = layout.meeting.center;
    const facing: Facing = Math.abs(p.x - c.x) >= Math.abs(p.y - c.y) ? (p.x < c.x ? 'right' : 'left') : p.y < c.y ? 'front' : 'back';
    return { point: p, facing, key: 'meeting' };
  }
  if (a.at === 'other-agent' && a.withAgent && a.withAgent !== a.agent) {
    const host = layout.desks[a.withAgent];
    // Visitors to Rilo use the review spot first (code review happens there).
    const slots =
      a.withAgent === 'rilo'
        ? [layout.review, ...host.visitorSlots.filter((p) => p.x !== layout.review.x || p.y !== layout.review.y)]
        : host.visitorSlots;
    const others = AGENT_IDS.filter((id) => id !== a.withAgent);
    const point = slots[others.indexOf(a.agent) % slots.length]!;
    const facing: Facing = Math.abs(host.seat.x - point.x) > Math.abs(host.seat.y - point.y) ? (host.seat.x > point.x ? 'right' : 'left') : host.seat.y < point.y ? 'back' : 'front';
    return { point, facing, key: `visit:${a.withAgent}` };
  }
  const desk = layout.desks[a.agent];
  return { point: desk.seat, facing: desk.facing, key: 'desk' };
}

/** Walks shorter than this go straight to the target (about 1.25 tiles). */
export function directWalkDistance(layout: OfficeLayout): number {
  return layout.map.tileSize * 1.25;
}

/** Tile under a world point. */
export function tileOf(layout: OfficeLayout, p: Point): { c: number; r: number } {
  const t = layout.map.tileSize;
  return { c: Math.floor(p.x / t), r: Math.floor(p.y / t) };
}

export function isWalkable(layout: OfficeLayout, p: Point): boolean {
  const { c, r } = tileOf(layout, p);
  return layout.walkable[r]?.[c] === 1;
}

/**
 * Tile-centre waypoints from `from` to `to` over walkable tiles (8-way BFS, no corner cutting),
 * ending exactly at `to`. Falls back to a straight line if no route exists.
 */
export function planPath(layout: OfficeLayout, from: Point, to: Point): Point[] {
  if (Math.hypot(from.x - to.x, from.y - to.y) < directWalkDistance(layout)) return [to];
  const grid = layout.walkable;
  const t = layout.map.tileSize;
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const start = tileOf(layout, from);
  const end = tileOf(layout, to);
  if (start.c === end.c && start.r === end.r) return [to];
  const open = (c: number, r: number): boolean => r >= 0 && r < rows && c >= 0 && c < cols && grid[r]![c] === 1;

  const prev = new Map<number, number>();
  const idx = (c: number, r: number): number => r * cols + c;
  const startIdx = idx(start.c, start.r);
  const endIdx = idx(end.c, end.r);
  prev.set(startIdx, -1);
  const queue = [startIdx];
  const dr = [-1, 1, 0, 0, -1, -1, 1, 1];
  const dc = [0, 0, -1, 1, -1, 1, -1, 1];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!;
    if (cur === endIdx) break;
    const r = Math.floor(cur / cols);
    const c = cur % cols;
    for (let i = 0; i < 8; i++) {
      const nr = r + dr[i]!;
      const nc = c + dc[i]!;
      if (!open(nc, nr)) continue;
      if (i >= 4 && (!open(nc, r) || !open(c, nr))) continue; // no corner cutting
      const n = idx(nc, nr);
      if (prev.has(n)) continue;
      prev.set(n, cur);
      queue.push(n);
    }
  }
  if (!prev.has(endIdx)) return [to];
  const tiles: number[] = [];
  for (let at = prev.get(endIdx)!; at !== -1 && at !== startIdx; at = prev.get(at)!) tiles.push(at);
  tiles.reverse();
  return [...tiles.map((n) => ({ x: (n % cols) * t + t / 2, y: Math.floor(n / cols) * t + t / 2 })), to];
}

/** Sprite frame for a walking step in direction (dx, dy). */
export function facingFor(dx: number, dy: number): Facing {
  if (Math.abs(dx) > Math.abs(dy) * 0.8) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'back' : 'front';
}
