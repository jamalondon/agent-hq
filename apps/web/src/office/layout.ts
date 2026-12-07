import { AGENT_IDS, type AgentId, type OfficeAgent } from '@agent-hq/shared';
import type { SurroundFill } from './viewport';

/**
 * Office floor plan in world pixels, matched to the placeholder map (public/art/office.png,
 * 1024x1024, Hilo's concept art). When the final tile map lands, only this file should change.
 */

/** The map image and its grid. The scene sizes the world from the loaded image itself. */
export interface OfficeMap {
  /** File under public/art/. */
  image: string;
  /** Expected pixel size of `image` (world units). The scene trusts the real image if they differ. */
  width: number;
  height: number;
  /** Tile edge in px; the strip of map repeated past the map edges is one tile wide. */
  tileSize: number;
  /** How the space around the map is filled when the screen's shape differs from the map's. */
  fill: SurroundFill;
}

/**
 * The placeholder art is isometric on a plain blue-grey backdrop, so the surround is that flat colour
 * (sampled from office.png's border, about rgb(122,133,149)) and the map edge disappears into it.
 * Hilo's top-down tile map should switch to `{ kind: 'edge-repeat' }`.
 */
export const OFFICE_MAP: OfficeMap = {
  image: 'office/office_bg.png',
  width: 1024,
  height: 1024,
  tileSize: 32,
  fill: { kind: 'edge-repeat' },
};

export const WORLD = { width: OFFICE_MAP.width, height: OFFICE_MAP.height } as const;

export interface Point {
  x: number;
  y: number;
}

export type Facing = 'front' | 'back' | 'left' | 'right';

export interface Desk {
  /** Where the agent's feet are when working at their desk. */
  seat: Point;
  /** Which way they face while seated. */
  facing: Facing;
  /** Open-floor point in front of the desk; every walk to/from this desk passes through it. */
  aisle: Point;
  /** Where a visiting agent stands (`at: other-agent`). */
  visitor: Point;
  /**
   * Part of the map redrawn ABOVE a seated agent so the desk hides their legs (x, y, w, h).
   * Null when the agent sits in front of the desk.
   */
  cover: [number, number, number, number] | null;
}

export const DESKS: Record<AgentId, Desk> = {
  milo: { seat: { x: 240, y: 380 }, facing: 'back', aisle: { x: 240, y: 316 }, visitor: { x: 240, y: 284 }, cover: [150, 88, 292, 172] },
  rilo: { seat: { x: 848, y: 284 }, facing: 'front', aisle: { x: 848, y: 348 }, visitor: { x: 848, y: 380 }, cover: [758, 224, 62, 74] },
  shilo: { seat: { x: 304, y: 796 }, facing: 'front', aisle: { x: 304, y: 860 }, visitor: { x: 304, y: 892 }, cover: [180, 730, 66, 82] },
  hilo: { seat: { x: 848, y: 924 }, facing: 'left', aisle: { x: 784, y: 924 }, visitor: { x: 752, y: 924 }, cover: [748, 770, 90, 78] },
};

/** Around the round table in the middle; one chair per agent. */
export const MEETING: { center: Point; seats: Record<AgentId, Point> } = {
  center: { x: 523, y: 575 },
  seats: {
    milo: { x: 528, y: 476 },
    shilo: { x: 624, y: 572 },
    rilo: { x: 528, y: 668 },
    hilo: { x: 432, y: 572 },
  },
};

/** Open floor spots for idle strolls (a pure UI effect; the hub never invents motion). */
export const WANDER_POINTS: Point[] = [
  { x: 624, y: 368 },
  { x: 912, y: 112 },
  { x: 304, y: 656 },
  { x: 112, y: 624 },
  { x: 144, y: 592 },
  { x: 528, y: 432 },
  { x: 304, y: 368 },
  { x: 592, y: 304 },
  { x: 688, y: 880 },
  { x: 880, y: 144 },
  { x: 816, y: 144 },
  { x: 496, y: 336 },
  { x: 1008, y: 560 },
  { x: 752, y: 592 },
  { x: 304, y: 1008 },
];

/** Where an agent should be for its office snapshot entry. */
export function targetFor(a: Pick<OfficeAgent, 'agent' | 'at' | 'withAgent'>): { point: Point; facing: Facing; key: string } {
  if (a.at === 'meeting') {
    const p = MEETING.seats[a.agent];
    return { point: p, facing: p.x < MEETING.center.x ? 'right' : 'left', key: 'meeting' };
  }
  if (a.at === 'other-agent' && a.withAgent && a.withAgent !== a.agent) {
    const host = DESKS[a.withAgent];
    // Spread visitors so two agents at the same desk don't overlap.
    const slot = AGENT_IDS.indexOf(a.agent) - 1.5;
    const point = { x: host.visitor.x + slot * 26, y: host.visitor.y + Math.abs(slot) * 6 };
    return { point, facing: host.seat.x > point.x ? 'right' : 'left', key: `visit:${a.withAgent}` };
  }
  const desk = DESKS[a.agent];
  return { point: desk.seat, facing: desk.facing, key: 'desk' };
}

const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Every aisle-ish waypoint on open floor. */
const WALKABLE: number[][] = [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0], [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 0], [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 0, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 0, 0, 1, 0, 0, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1], [1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1], [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1], [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1], [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1], [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 1], [1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]];
const TILE_SIZE = 32;

function getCR(p: Point) {
  return { c: Math.floor(p.x / TILE_SIZE), r: Math.floor(p.y / TILE_SIZE) };
}

export function planPath(from: Point, to: Point): Point[] {
  if (dist(from, to) < 40) return [to];
  const start = getCR(from);
  const end = getCR(to);
  
  if (start.c === end.c && start.r === end.r) return [to];
  
  const queue = [{ c: start.c, r: start.r, path: [] as Point[] }];
  const visited = new Set<string>();
  visited.add(`${start.c},${start.r}`);
  
  const dr = [-1, 1, 0, 0, -1, -1, 1, 1];
  const dc = [0, 0, -1, 1, -1, 1, -1, 1];
  
  // Just a failsafe
  let maxIters = 2000;
  
  while (queue.length > 0 && maxIters-- > 0) {
    const curr = queue.shift()!;
    if (curr.c === end.c && curr.r === end.r) {
      return [...curr.path, to];
    }
    
    for (let i = 0; i < 8; i++) {
      const nr = curr.r + dr[i]!;
      const nc = curr.c + dc[i]!;
      if (nr >= 0 && nr < WALKABLE.length && nc >= 0 && nc < WALKABLE[0]!.length && WALKABLE[nr]![nc] === 1) {
        const key = `${nc},${nr}`;
        if (!visited.has(key)) {
          visited.add(key);
          const nextP = { x: nc * TILE_SIZE + 16, y: nr * TILE_SIZE + 16 };
          queue.push({ c: nc, r: nr, path: [...curr.path, nextP] });
        }
      }
    }
  }
  // Fallback
  return [to];
}

/** Sprite frame for a walking step in direction (dx, dy). */
export function facingFor(dx: number, dy: number): Facing {
  if (Math.abs(dx) > Math.abs(dy) * 0.8) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'back' : 'front';
}
