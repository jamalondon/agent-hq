import { describe, expect, it } from 'vitest';
import { feedOpenByDefault, fitZoom, orientationOf, surroundBands, surroundPlan, visibleWorld } from './viewport';
import { OFFICE_MAP } from './layout';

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

  it('the tile map uses a flat color fill', () => {
    expect(OFFICE_MAP.fill.kind).toBe('color');
    if (OFFICE_MAP.fill.kind === 'color') {
      expect(OFFICE_MAP.fill.color).toBe('#b0c0c2');
    }
  });
});
