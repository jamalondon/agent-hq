import { describe, expect, it } from 'vitest';
import { feedOpenByDefault, fitZoom, orientationOf, surroundBands, surroundPlan, uiScaleFor, visibleWorld } from './viewport';
import { LAYOUTS } from './layout';

describe('office map per orientation', () => {
  it('a landscape canvas gets the landscape map, portrait/square gets portrait', () => {
    expect(LAYOUTS[orientationOf(1600, 600)].world).toEqual({ width: 480, height: 272 });
    expect(LAYOUTS[orientationOf(430, 500)].world).toEqual({ width: 272, height: 480 });
    expect(LAYOUTS[orientationOf(500, 500)].orientation).toBe('portrait');
  });

  it('the matching map fills more of the canvas than the other one', () => {
    const cases: [number, number][] = [
      [1200, 640],
      [1600, 700],
      [430, 520],
      [390, 600],
    ];
    for (const [w, h] of cases) {
      const o = orientationOf(w, h);
      const other = o === 'landscape' ? 'portrait' : 'landscape';
      const area = (k: 'landscape' | 'portrait'): number => {
        const z = fitZoom(w, h, LAYOUTS[k].world.width, LAYOUTS[k].world.height);
        return LAYOUTS[k].world.width * LAYOUTS[k].world.height * z * z;
      };
      expect(area(o)).toBeGreaterThan(area(other));
    }
  });

  it('pixel-art zoom snaps to half steps for the 480x272 map', () => {
    expect(fitZoom(1600, 700, 480, 272)).toBe(2.5);
    expect(fitZoom(430, 520, 272, 480)).toBe(1);
  });
});

describe('uiScaleFor', () => {
  it('cancels the camera zoom so tags keep their screen size', () => {
    expect(uiScaleFor(2)).toBe(0.5);
    expect(uiScaleFor(0.5)).toBe(2);
    expect(uiScaleFor(0)).toBe(1);
    expect(uiScaleFor(Number.NaN)).toBe(1);
  });
});

describe('fitZoom', () => {
  it('fits the whole map by its tighter side', () => {
    // 1440x900 landscape canvas, 1024 square map: height limits, 900/1024 < 1 -> exact fit.
    expect(fitZoom(1440, 900, 1024, 1024)).toBeCloseTo(900 / 1024);
    // Portrait phone: width limits.
    expect(fitZoom(370, 600, 1024, 1024)).toBeCloseTo(370 / 1024);
  });

  it('snaps down to half steps at 1x and above so pixels stay crisp', () => {
    expect(fitZoom(1024, 1024, 1024, 1024)).toBe(1);
    expect(fitZoom(1400, 1400, 1024, 1024)).toBe(1); // 1.37 -> 1
    expect(fitZoom(1600, 1600, 1024, 1024)).toBe(1.5); // 1.56 -> 1.5
    expect(fitZoom(4000, 2100, 1024, 1024)).toBe(2); // 2.05 -> 2
  });

  it('works for non-square maps (future wide or tall office)', () => {
    expect(fitZoom(1920, 1080, 2048, 1024)).toBeCloseTo(1920 / 2048);
    expect(fitZoom(390, 700, 512, 1024)).toBeCloseTo(700 / 1024);
  });

  it('never returns 0, NaN or Infinity for an empty/hidden canvas', () => {
    expect(fitZoom(0, 0, 1024, 1024)).toBe(1);
    expect(fitZoom(800, 600, 0, 0)).toBe(1);
    expect(fitZoom(1, 1, 1024, 1024)).toBeGreaterThan(0);
  });
});

describe('orientation helpers', () => {
  it('detects orientation and the default feed state', () => {
    expect(orientationOf(1440, 900)).toBe('landscape');
    expect(orientationOf(390, 844)).toBe('portrait');
    expect(orientationOf(800, 800)).toBe('portrait');
    expect(feedOpenByDefault(1280)).toBe(true);
    expect(feedOpenByDefault(1279)).toBe(false);
  });
});

describe('visibleWorld + surroundBands', () => {
  it('centres the map in the view', () => {
    const v = visibleWorld(2000, 1000, 1000, 1000, 1);
    expect(v).toEqual({ x: -500, y: 0, width: 2000, height: 1000 });
  });

  it('adds no bands when the map exactly fills the view', () => {
    expect(surroundBands(visibleWorld(1024, 1024, 1024, 1024, 1), 1024, 1024, 32)).toEqual([]);
  });

  it('fills left/right in landscape with whole tiles repeated from the map edges', () => {
    const bands = surroundBands(visibleWorld(1440, 900, 1024, 1024, 900 / 1024), 1024, 1024, 32);
    expect(bands.map((b) => b.side).sort()).toEqual(['left', 'right']);
    const left = bands.find((b) => b.side === 'left')!;
    const right = bands.find((b) => b.side === 'right')!;
    // Gap each side = (1440/0.879 - 1024)/2 ≈ 307 world px -> rounded up to 320 (10 tiles).
    expect(left.rect).toEqual({ x: -320, y: 0, width: 320, height: 1024 });
    expect(left.source).toEqual({ x: 0, y: 0, width: 32, height: 1024 });
    expect(right.rect).toEqual({ x: 1024, y: 0, width: 320, height: 1024 });
    expect(right.source).toEqual({ x: 992, y: 0, width: 32, height: 1024 });
  });

  it('fills top/bottom in portrait', () => {
    const z = fitZoom(370, 700, 1024, 1024);
    const bands = surroundBands(visibleWorld(370, 700, 1024, 1024, z), 1024, 1024, 32);
    expect(bands.map((b) => b.side).sort()).toEqual(['bottom', 'top']);
    for (const b of bands) {
      expect(b.rect.width).toBe(1024);
      expect(b.rect.height % 32).toBe(0);
    }
  });

  it('adds corner bands when both axes have slack (zoom snapped down)', () => {
    const bands = surroundBands(visibleWorld(1400, 1200, 1024, 1024, 1), 1024, 1024, 32);
    expect(bands).toHaveLength(8);
  });
});

describe('surroundPlan', () => {
  const view = visibleWorld(1920, 1080, 1024, 1024, 1);

  it('flat colour: camera background only, no tile bands', () => {
    expect(surroundPlan({ kind: 'color', color: '#7a8595' }, view, 1024, 1024, 32)).toEqual({ background: '#7a8595', bands: [] });
  });

  it('edge-repeat: no background override, bands from surroundBands', () => {
    const plan = surroundPlan({ kind: 'edge-repeat' }, view, 1024, 1024, 32);
    expect(plan.background).toBeNull();
    expect(plan.bands).toEqual(surroundBands(view, 1024, 1024, 32));
    expect(plan.bands.length).toBeGreaterThan(0);
  });

  it('both office maps use a flat colour fill (no edge bands)', () => {
    for (const l of Object.values(LAYOUTS)) {
      const plan = surroundPlan(l.map.fill, visibleWorld(1600, 600, l.world.width, l.world.height, 1), l.world.width, l.world.height, l.map.tileSize);
      expect(l.map.fill.kind).toBe('color');
      expect(plan.bands).toEqual([]);
      expect(plan.background).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
