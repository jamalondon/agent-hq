import { AGENT_IDS } from '@agent-hq/shared';
import { describe, expect, it } from 'vitest';
import { LAYOUTS, OFFICE_FILL, directWalkDistance, facingFor, isWalkable, layoutFor, planPath, targetFor, tileOf, type OfficeLayout, type Point } from './layout';

const ALL = Object.values(LAYOUTS);

function gameplayPoints(l: OfficeLayout): Point[] {
  return [
    ...AGENT_IDS.flatMap((id) => [l.desks[id].seat, l.desks[id].aisle, ...l.desks[id].visitorSlots]),
    ...Object.values(l.meeting.seats),
    l.review,
    ...l.wander,
  ];
}

describe('office maps (32x32 spec)', () => {
  it('has a 30x17 landscape and a 17x30 portrait map on 16px tiles', () => {
    const { landscape, portrait } = LAYOUTS;
    expect([landscape.map.tileSize, portrait.map.tileSize]).toEqual([16, 16]);
    expect(landscape.world).toEqual({ width: 480, height: 272 });
    expect(portrait.world).toEqual({ width: 272, height: 480 });
    expect(landscape.walkable.length).toBe(17);
    expect(landscape.walkable.every((row) => row.length === 30)).toBe(true);
    expect(portrait.walkable.length).toBe(30);
    expect(portrait.walkable.every((row) => row.length === 17)).toBe(true);
    expect(landscape.map.image).toBe('office/office_landscape.png');
    expect(portrait.map.image).toBe('office/office_portrait.png');
    expect(landscape.map.key).not.toBe(portrait.map.key);
  });

  it('picks the map by orientation', () => {
    expect(layoutFor('landscape')).toBe(LAYOUTS.landscape);
    expect(layoutFor('portrait')).toBe(LAYOUTS.portrait);
  });

  it('both maps share one flat surround colour', () => {
    expect(OFFICE_FILL.kind).toBe('color');
    expect(LAYOUTS.portrait.map.fill).toEqual(LAYOUTS.landscape.map.fill);
  });
});

for (const L of ALL) describe(`${L.orientation} layout`, () => {
  it('keeps every spot inside the map', () => {
    for (const p of gameplayPoints(L)) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThan(L.world.width);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThan(L.world.height);
    }
  });

  it('has 4 desks with 4 visitor slots, 4 meeting seats and wander points', () => {
    for (const id of AGENT_IDS) expect(L.desks[id].visitorSlots).toHaveLength(4);
    expect(Object.keys(L.meeting.seats).sort()).toEqual([...AGENT_IDS].sort());
    expect(L.wander.length).toBeGreaterThanOrEqual(4);
  });

  it('puts the review spot next to Rilo’s desk', () => {
    const rilo = L.desks.rilo.seat;
    expect(Math.hypot(L.review.x - rilo.x, L.review.y - rilo.y)).toBeLessThan(4 * L.map.tileSize);
  });

  it('targets desk, meeting seat or a spot beside the other agent', () => {
    expect(targetFor(L, { agent: 'rilo', at: 'desk', withAgent: null }).point).toEqual(L.desks.rilo.seat);
    expect(targetFor(L, { agent: 'rilo', at: 'meeting', withAgent: null }).point).toEqual(L.meeting.seats.rilo);
    const a = targetFor(L, { agent: 'milo', at: 'other-agent', withAgent: 'shilo' });
    const b = targetFor(L, { agent: 'hilo', at: 'other-agent', withAgent: 'shilo' });
    expect(a.key).toBe('visit:shilo');
    expect(a.point).not.toEqual(b.point); // two visitors don't stack
    // The first visitor to Rilo stands on the review spot.
    expect(targetFor(L, { agent: 'milo', at: 'other-agent', withAgent: 'rilo' }).point).toEqual(L.review);
    // A broken other-agent entry falls back to the agent's own desk.
    expect(targetFor(L, { agent: 'milo', at: 'other-agent', withAgent: null }).key).toBe('desk');
  });

  it('every visitor to every host gets a distinct spot', () => {
    for (const host of AGENT_IDS) {
      const spots = AGENT_IDS.filter((id) => id !== host).map((id) => JSON.stringify(targetFor(L, { agent: id, at: 'other-agent', withAgent: host }).point));
      expect(new Set(spots).size).toBe(spots.length);
    }
  });

  it('routes long walks over tiles and ends at the destination', () => {
    const path = planPath(L, L.desks.milo.seat, L.desks.hilo.seat);
    expect(path.at(-1)).toEqual(L.desks.hilo.seat);
    expect(path.length).toBeGreaterThan(1);
    const near = { x: L.wander[0]!.x + 4, y: L.wander[0]!.y + 2 };
    expect(planPath(L, L.wander[0]!, near)).toEqual([near]);
    // Waypoints are tile centres.
    const t = L.map.tileSize;
    for (const wp of path.slice(0, -1)) {
      expect(wp.x % t).toBe(t / 2);
      expect(wp.y % t).toBe(t / 2);
    }
  });

  it('all points are walkable and routing stays on walkable tiles for all pairs', () => {
    const pts = gameplayPoints(L);
    for (const p of pts) expect(isWalkable(L, p), `${p.x},${p.y}`).toBe(true);
    for (const p1 of pts) {
      for (const p2 of pts) {
        if (p1 === p2) continue;
        const path = planPath(L, p1, p2);
        expect(path.at(-1)).toEqual(p2);
        const a = tileOf(L, p1);
        const b = tileOf(L, p2);
        const tilesApart = Math.max(Math.abs(a.c - b.c), Math.abs(a.r - b.r));
        if (Math.hypot(p1.x - p2.x, p1.y - p2.y) >= directWalkDistance(L) && tilesApart > 1) {
          expect(path.length).toBeGreaterThan(1); // a real route, not the straight-line fallback
        }
        let prev = p1;
        for (const wp of path) {
          expect(isWalkable(L, wp)).toBe(true);
          // Each step moves at most one tile in each axis (no jumps through walls).
          const s = tileOf(L, prev);
          const e = tileOf(L, wp);
          expect(Math.abs(s.c - e.c)).toBeLessThanOrEqual(1);
          expect(Math.abs(s.r - e.r)).toBeLessThanOrEqual(1);
          prev = wp;
        }
      }
    }
  });
});

describe('facingFor', () => {
  it('picks a facing from the walk direction', () => {
    expect(facingFor(-10, 1)).toBe('left');
    expect(facingFor(10, 1)).toBe('right');
    expect(facingFor(0, -10)).toBe('back');
    expect(facingFor(1, 10)).toBe('front');
  });
});
