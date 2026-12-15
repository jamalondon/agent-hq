import { AGENT_IDS } from '@agent-hq/shared';
import { describe, expect, it } from 'vitest';
import { DESKS, MEETING, WORLD, facingFor, planPath, targetFor, WALKABLE, WANDER_POINTS, type Point } from './layout';
import officeData from '../../public/game/office/office.json';

const tileOf = (p: Point) => ({ c: Math.floor(p.x / 32), r: Math.floor(p.y / 32) });

/** Plain 4-way BFS over WALKABLE: every tile reachable from `from`. */
function reachableFrom(from: Point): Set<string> {
  const s = tileOf(from);
  const seen = new Set([`${s.c},${s.r}`]);
  const queue = [s];
  while (queue.length) {
    const { c, r } = queue.shift()!;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nc = c + dc;
      const nr = r + dr;
      const key = `${nc},${nr}`;
      if (WALKABLE[nr]?.[nc] === 1 && !seen.has(key)) {
        seen.add(key);
        queue.push({ c: nc, r: nr });
      }
    }
  }
  return seen;
}

describe('office layout', () => {
  it('has a desk and a meeting seat for all five agents, lilo included', () => {
    expect(AGENT_IDS).toHaveLength(5);
    for (const id of AGENT_IDS) {
      expect(DESKS[id], id).toBeDefined();
      expect(MEETING.seats[id], id).toBeDefined();
    }
    expect(DESKS.lilo.seat).toEqual({ x: officeData.desks.lilo.x, y: officeData.desks.lilo.y });
    const x = officeData.meeting.slots.find((s) => s.id === 'x')!;
    expect(MEETING.seats.lilo).toEqual({ x: x.x, y: x.y });
    expect(new Set(Object.values(MEETING.seats).map((p) => `${p.x},${p.y}`)).size).toBe(5);
  });

  it('faces each meeting seat the way its office.json slot says', () => {
    const want = { n: 'front', e: 'left', s: 'back', w: 'right', x: 'back' } as const;
    const who = { n: 'milo', e: 'shilo', s: 'rilo', w: 'hilo', x: 'lilo' } as const;
    for (const slot of officeData.meeting.slots) {
      const id = slot.id as keyof typeof who;
      expect(targetFor({ agent: who[id], at: 'meeting', withAgent: null }).facing, slot.id).toBe(want[id]);
    }
  });

  it('reaches every desk and meeting slot from the spawn tile', () => {
    const spawn = { x: officeData.spawn.x, y: officeData.spawn.y };
    const reach = reachableFrom(spawn);
    const pts = [...AGENT_IDS.flatMap((id) => [DESKS[id].seat, DESKS[id].aisle]), ...Object.values(MEETING.seats)];
    for (const p of pts) {
      const { c, r } = tileOf(p);
      expect(reach.has(`${c},${r}`), `${p.x},${p.y}`).toBe(true);
      const path = planPath(spawn, p);
      expect(path.at(-1)).toEqual(p);
      expect(path.length).toBeGreaterThan(1);
    }
  });

  it('gives visitors at lilo\'s desk distinct walkable slots', () => {
    const slots = DESKS.lilo.visitorSlots;
    expect(slots.length).toBe(5);
    for (const p of slots) expect(WALKABLE[tileOf(p).r]?.[tileOf(p).c]).toBe(1);
    const a = targetFor({ agent: 'milo', at: 'other-agent', withAgent: 'lilo' });
    const b = targetFor({ agent: 'hilo', at: 'other-agent', withAgent: 'lilo' });
    expect(a.key).toBe('visit:lilo');
    expect(a.point).not.toEqual(b.point);
    // Milo (index 0) and Lilo (index 4) visiting the same desk must not stack.
    expect(targetFor({ agent: 'lilo', at: 'other-agent', withAgent: 'shilo' }).point).not.toEqual(
      targetFor({ agent: 'milo', at: 'other-agent', withAgent: 'shilo' }).point,
    );
  });

  it('puts every wander point on a walkable tile', () => {
    for (const p of WANDER_POINTS) expect(WALKABLE[tileOf(p).r]?.[tileOf(p).c], `${p.x},${p.y}`).toBe(1);
  });

  it('keeps every spot inside the map', () => {
    const pts = [...AGENT_IDS.flatMap((id) => [DESKS[id].seat, DESKS[id].aisle, ...DESKS[id].visitorSlots]), ...Object.values(MEETING.seats)];
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThan(WORLD.width);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThan(WORLD.height);
    }
  });

  it('targets desk, meeting seat or a spot beside the other agent', () => {
    expect(targetFor({ agent: 'rilo', at: 'desk', withAgent: null }).point).toEqual(DESKS.rilo.seat);
    expect(targetFor({ agent: 'rilo', at: 'meeting', withAgent: null }).point).toEqual(MEETING.seats.rilo);
    const a = targetFor({ agent: 'milo', at: 'other-agent', withAgent: 'shilo' });
    const b = targetFor({ agent: 'hilo', at: 'other-agent', withAgent: 'shilo' });
    expect(a.key).toBe('visit:shilo');
    expect(a.point).not.toEqual(b.point); // two visitors don't stack
    // A broken other-agent entry falls back to the agent's own desk.
    expect(targetFor({ agent: 'milo', at: 'other-agent', withAgent: null }).key).toBe('desk');
  });

  it('routes long walks through the aisles and ends at the destination', () => {
    const path = planPath(DESKS.milo.seat, DESKS.hilo.seat);
    expect(path.at(-1)).toEqual(DESKS.hilo.seat);
    expect(path.length).toBeGreaterThan(1);
    expect(planPath({ x: 100, y: 100 }, { x: 120, y: 110 })).toEqual([{ x: 120, y: 110 }]);
  });

  it('picks a facing from the walk direction', () => {
    expect(facingFor(-10, 1)).toBe('left');
    expect(facingFor(10, 1)).toBe('right');
    expect(facingFor(0, -10)).toBe('back');
    expect(facingFor(1, 10)).toBe('front');
  });

  it('all points are walkable and routing stays on walkable tiles for all pairs', () => {
    const pts: Point[] = [
      ...AGENT_IDS.flatMap((id) => [DESKS[id].seat, DESKS[id].aisle, ...DESKS[id].visitorSlots]),
      ...Object.values(MEETING.seats),
      ...WANDER_POINTS
    ];

    // Ensure all target points are walkable
    for (const p of pts) {
      const c = Math.floor(p.x / 32);
      const r = Math.floor(p.y / 32);
      expect(WALKABLE[r]?.[c]).toBe(1);
    }

    // Test all pairs
    for (let i = 0; i < pts.length; i++) {
      for (let j = 0; j < pts.length; j++) {
        if (i === j) continue;
        const p1 = pts[i]!;
        const p2 = pts[j]!;
        const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
        const path = planPath(p1, p2);
        
        if (dist >= 40) {
          // Should not fallback to a direct line
          expect(path.length).toBeGreaterThan(1);
          
          // Verify intermediate waypoints are walkable
          for (let k = 0; k < path.length - 1; k++) {
            const wp = path[k]!;
            const c = Math.floor(wp.x / 32);
            const r = Math.floor(wp.y / 32);
            expect(WALKABLE[r]?.[c]).toBe(1);
          }
        }
      }
    }
  });
});
