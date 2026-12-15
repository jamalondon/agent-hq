import { AGENT_IDS, type AgentId, type OfficeAgent } from '@agent-hq/shared';
import type { SurroundFill } from './viewport';
import officeData from '../../public/game/office/office.json';

/**
 * Office floor plan in world pixels, matched to Hilo's final tile map (game/office/office_bg.png, 
 * 1024x1024 top-down).
 */

/** The map image and its grid. The scene sizes the world from the loaded image itself. */
export interface OfficeMap {
  /** File under public/game/office/. */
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
 * Hilo's top-down tile map uses a flat background color to seamlessly fill wide screens.
 */
export const OFFICE_MAP: OfficeMap = {
  image: `office/${officeData.image}`,
  width: officeData.width,
  height: officeData.height,
  tileSize: officeData.tileSize,
  fill: { kind: 'color', color: '#b0c0c2' },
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
  /** Single default visitor slot for tests/scenes */
  visitor: Point;
  /** Walkable slots for visitors */
  visitorSlots: Point[];
  /**
   * Part of the map redrawn ABOVE a seated agent so the desk hides their legs (x, y, w, h).
   * Null when the agent sits in front of the desk.
   */
  cover: [number, number, number, number] | null;
}

export const WALKABLE: number[][] = officeData.walkable;

const TILE_SIZE = officeData.tileSize;

function getCR(p: Point) {
  return { c: Math.floor(p.x / TILE_SIZE), r: Math.floor(p.y / TILE_SIZE) };
}

function findWalkableNeighbors(c: number, r: number, count: number): Point[] {
  const pts: Point[] = [];
  // BFS to find closest walkable tiles
  const queue = [{c, r}];
  const visited = new Set<string>();
  visited.add(`${c},${r}`);
  
  while (queue.length > 0 && pts.length < count) {
    const curr = queue.shift()!;
    if (WALKABLE[curr.r] && WALKABLE[curr.r]![curr.c] === 1) {
      pts.push({ x: curr.c * TILE_SIZE + 16, y: curr.r * TILE_SIZE + 16 });
    }
    const dr = [-1, 1, 0, 0];
    const dc = [0, 0, -1, 1];
    for (let i = 0; i < 4; i++) {
      const nr = curr.r + dr[i]!;
      const nc = curr.c + dc[i]!;
      if (nr >= 0 && nr < WALKABLE.length && nc >= 0 && nc < WALKABLE[0]!.length) {
        const key = `${nc},${nr}`;
        if (!visited.has(key)) {
          visited.add(key);
          queue.push({ c: nc, r: nr });
        }
      }
    }
  }
  return pts;
}

function mapFacing(f: string): Facing {
  if (f === 'up') return 'back';
  if (f === 'down') return 'front';
  if (f === 'left') return 'left';
  if (f === 'right') return 'right';
  return 'front';
}

export const DESKS: Record<AgentId, Desk> = (() => {
  const desks: Partial<Record<AgentId, Desk>> = {};
  for (const [id, d] of Object.entries(officeData.desks)) {
    const seat = { x: d.x, y: d.y };
    const facing = mapFacing(d.facing);
    
    // Aisle is the nearest walkable tile in the direction they are facing
    let dx = 0, dy = 0;
    if (d.facing === 'up') dy = -32;
    else if (d.facing === 'down') dy = 32;
    else if (d.facing === 'left') dx = -32;
    else if (d.facing === 'right') dx = 32;
    
    let aisle = { x: d.x + dx, y: d.y + dy };
    const ac = Math.floor(aisle.x / TILE_SIZE);
    const ar = Math.floor(aisle.y / TILE_SIZE);
    if (ar < 0 || ar >= WALKABLE.length || ac < 0 || ac >= WALKABLE[0]!.length || WALKABLE[ar]![ac] !== 1) {
      // Find nearest walkable
      const n = findWalkableNeighbors(Math.floor(d.x / TILE_SIZE), Math.floor(d.y / TILE_SIZE), 1);
      if (n.length > 0) aisle = n[0]!;
    }

    // One slot per agent so any visitor gets its own spot (slot index = AGENT_IDS position).
    const visitorSlots = findWalkableNeighbors(Math.floor(aisle.x / TILE_SIZE), Math.floor(aisle.y / TILE_SIZE), AGENT_IDS.length);
    
    // Cover
    let cover: [number, number, number, number] | null = null;
    if (facing === 'back' || facing === 'left') {
       cover = [d.screen.x, d.screen.y, d.screen.w, d.screen.h];
    } else if (id === 'rilo') {
       cover = [d.screen.x, d.screen.y, d.screen.w, d.screen.h];
    }
    
    desks[id as AgentId] = { seat, facing, aisle, visitor: visitorSlots[0]!, visitorSlots, cover };
  }
  return desks as Record<AgentId, Desk>;
})();

export const MEETING: { center: Point; seats: Record<AgentId, Point> } = {
  center: { x: officeData.meeting.x, y: officeData.meeting.y },
  seats: {} as Record<AgentId, Point>
};
/** Which way each agent faces in its meeting seat: the slot's own `facing` from office.json. */
export const MEETING_FACING = {} as Record<AgentId, Facing>;
// Map slots: n: milo, e: shilo, s: rilo, w: hilo, x: lilo
const meetingMap: Record<string, AgentId> = { n: 'milo', e: 'shilo', s: 'rilo', w: 'hilo', x: 'lilo' };
for (const slot of officeData.meeting.slots) {
  const id = meetingMap[slot.id];
  if (!id) continue;
  MEETING.seats[id] = { x: slot.x, y: slot.y };
  MEETING_FACING[id] = mapFacing(slot.facing);
}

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
  { x: 976, y: 720 },
  { x: 752, y: 592 },
  { x: 304, y: 1008 },
];

/** Where an agent should be for its office snapshot entry. */
export function targetFor(a: Pick<OfficeAgent, 'agent' | 'at' | 'withAgent'>): { point: Point; facing: Facing; key: string } {
  if (a.at === 'meeting') {
    const p = MEETING.seats[a.agent];
    return { point: p, facing: MEETING_FACING[a.agent], key: 'meeting' };
  }
  if (a.at === 'other-agent' && a.withAgent && a.withAgent !== a.agent) {
    const host = DESKS[a.withAgent];
    const slotIdx = AGENT_IDS.indexOf(a.agent);
    const point = host.visitorSlots[slotIdx % host.visitorSlots.length]!;
    return { point, facing: host.seat.x > point.x ? 'right' : 'left', key: `visit:${a.withAgent}` };
  }
  const desk = DESKS[a.agent];
  return { point: desk.seat, facing: desk.facing, key: 'desk' };
}

const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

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
  let maxIters = 4000; // Increased
  
  while (queue.length > 0 && maxIters-- > 0) {
    const curr = queue.shift()!;
    if (curr.c === end.c && curr.r === end.r) {
      return [...curr.path, to];
    }
    
    for (let i = 0; i < 8; i++) {
      const nr = curr.r + dr[i]!;
      const nc = curr.c + dc[i]!;
      if (nr >= 0 && nr < WALKABLE.length && nc >= 0 && nc < WALKABLE[0]!.length && WALKABLE[nr]![nc] === 1) {
        // Prevent corner cutting for diagonals
        if (i >= 4) {
          if (WALKABLE[curr.r]![nc] === 0 || WALKABLE[nr]![curr.c] === 0) {
            continue;
          }
        }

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
