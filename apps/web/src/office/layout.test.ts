import { AGENT_IDS } from '@agent-hq/shared';
import { describe, expect, it } from 'vitest';
import { DESKS, MEETING, WORLD, facingFor, planPath, targetFor, WALKABLE, WANDER_POINTS, type Point } from './layout';

describe('office layout', () => {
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
