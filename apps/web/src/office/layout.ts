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
  image: 'office.png',
  width: 1024,
  height: 1024,
  tileSize: 32,
  fill: { kind: 'color', color: '#7a8595' },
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
  // Big curved multi-monitor desk, top-left (labelled "Hilo" on the map). Hilo faces the screens.
  hilo: { seat: { x: 318, y: 440 }, facing: 'back', aisle: { x: 360, y: 540 }, visitor: { x: 430, y: 470 }, cover: null },
  // Top-right desk by the windows.
  shilo: { seat: { x: 722, y: 318 }, facing: 'front', aisle: { x: 640, y: 470 }, visitor: { x: 580, y: 400 }, cover: [552, 292, 226, 130] },
  // Right desk.
  rilo: { seat: { x: 895, y: 425 }, facing: 'front', aisle: { x: 800, y: 590 }, visitor: { x: 745, y: 520 }, cover: [745, 395, 222, 145] },
  // Front desk (the lead's desk).
  milo: { seat: { x: 700, y: 755 }, facing: 'front', aisle: { x: 600, y: 770 }, visitor: { x: 610, y: 820 }, cover: [642, 730, 234, 162] },
};

/** Around the round table in the middle; one chair per agent. */
export const MEETING: { center: Point; seats: Record<AgentId, Point> } = {
  center: { x: 500, y: 600 },
  seats: {
    milo: { x: 430, y: 560 },
    shilo: { x: 575, y: 555 },
    rilo: { x: 585, y: 680 },
    hilo: { x: 420, y: 670 },
  },
};

/** Open floor spots for idle strolls (a pure UI effect; the hub never invents motion). */
export const WANDER_POINTS: Point[] = [
  { x: 250, y: 600 },
  { x: 330, y: 760 },
  { x: 480, y: 820 },
  { x: 700, y: 560 },
  { x: 880, y: 650 },
  { x: 520, y: 450 },
  { x: 160, y: 560 },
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
const WAYPOINTS: Point[] = [...AGENT_IDS.map((id) => DESKS[id].aisle), MEETING.center];

function nearestWaypoint(p: Point): Point {
  let best = WAYPOINTS[0]!;
  for (const w of WAYPOINTS) if (dist(w, p) < dist(best, p)) best = w;
  return best;
}

/**
 * A walk from `from` to `to` that steps out into the aisle first, so agents don't glide through
 * desks. Very short hops go straight.
 */
export function planPath(from: Point, to: Point): Point[] {
  if (dist(from, to) < 90) return [to];
  const path: Point[] = [];
  const out = nearestWaypoint(from);
  const into = nearestWaypoint(to);
  if (dist(out, from) > 20) path.push(out);
  if (into !== out && dist(into, to) > 20) path.push(into);
  path.push(to);
  return path;
}

/** Sprite frame for a walking step in direction (dx, dy). */
export function facingFor(dx: number, dy: number): Facing {
  if (Math.abs(dx) > Math.abs(dy) * 0.8) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'back' : 'front';
}
