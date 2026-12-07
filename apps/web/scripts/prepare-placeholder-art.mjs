#!/usr/bin/env node
// Builds the PLACEHOLDER office art from Hilo's concept sheets (~/HQ/art/game) until real,
// grid-aligned sprite sheets land. The concept sheets are AI-generated (magenta background,
// labels, uneven grid), so we hand-pick four frames per agent: front, back, side, talk.
//
//   ART_DIR=~/HQ/art/game npm run art:placeholders -w @agent-hq/web
//
// Output (committed, so Railway builds don't need ~/HQ): public/art/<agent>.png = a 4-frame
// horizontal strip (front | back | side | talk), each FRAME_W x FRAME_H, transparent background,
// feet aligned to the bottom. public/art/office.png = the office map, 1024x1024 as-is.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const here = dirname(fileURLToPath(import.meta.url));
const ART_DIR = process.env.ART_DIR ?? join(homedir(), 'HQ/art/game');
const OUT_DIR = join(here, '../public/art');
const TARGET_H = 112; // px height of a standing agent (nearest-neighbour downscale)
const FRAME_W = 96;
const FRAME_H = 128;

// [x0, y0, x1, y1] in the 1024x1024 concept sheet. `sideFaces` = which way the side frame looks.
const FRAMES = {
  milo: { sideFaces: 'left', front: [0, 61, 256, 258], back: [512, 300, 768, 500], side: [256, 300, 512, 500], talk: [512, 778, 768, 980] },
  shilo: { sideFaces: 'right', front: [0, 0, 256, 318], back: [768, 355, 1024, 662], side: [256, 355, 512, 662], talk: [740, 700, 1024, 994] },
  rilo: { sideFaces: 'none', front: [100, 58, 300, 275], back: [520, 58, 710, 275], side: [100, 58, 300, 275], talk: [730, 788, 920, 1010] },
  hilo: { sideFaces: 'right', front: [100, 25, 270, 303], back: [560, 25, 700, 303], side: [100, 355, 270, 640], talk: [550, 690, 735, 975] },
};

// Magenta plus its anti-aliased blends with dark outlines / white boxes (purple-pink fringe).
// None of the characters use purple or pink, so this is safe for these four sheets.
const isMagenta = (r, g, b) => r - g > 45 && b - g > 35;
const isPaper = (r, g, b) => r > 205 && g > 165 && b > 190; // white boxes + their pink edges

function crop(src, [x0, y0, x1, y1]) {
  const w = x1 - x0;
  const h = y1 - y0;
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((y0 + y) * src.width + (x0 + x)) * 4;
      px.set(src.data.subarray(s, s + 4), (y * w + x) * 4);
    }
  }
  return { w, h, px };
}

/** Key out magenta everywhere, and white "paper" boxes (Rilo's sheet) that touch the crop border. */
function keyOut({ w, h, px }) {
  for (let i = 0; i < w * h; i++) {
    if (isMagenta(px[i * 4], px[i * 4 + 1], px[i * 4 + 2])) px[i * 4 + 3] = 0;
  }
  const seen = new Uint8Array(w * h);
  const stack = [];
  for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
  while (stack.length) {
    const i = stack.pop();
    if (seen[i]) continue;
    seen[i] = 1;
    const transparent = px[i * 4 + 3] === 0;
    if (!transparent && !isPaper(px[i * 4], px[i * 4 + 1], px[i * 4 + 2])) continue;
    px[i * 4 + 3] = 0;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) stack.push(i - 1);
    if (x < w - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - w);
    if (y < h - 1) stack.push(i + w);
  }
  return { w, h, px };
}

function trim({ w, h, px }) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 0) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
  }
  if (maxX < 0) throw new Error('empty frame');
  return crop({ width: w, data: px }, [minX, minY, maxX + 1, maxY + 1]);
}

function scale({ w, h, px }, f) {
  const nw = Math.max(1, Math.round(w * f));
  const nh = Math.max(1, Math.round(h * f));
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      const sx = Math.min(w - 1, Math.floor((x + 0.5) / f));
      const sy = Math.min(h - 1, Math.floor((y + 0.5) / f));
      out.set(px.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4), (y * nw + x) * 4);
    }
  }
  return { w: nw, h: nh, px: out };
}

function flipX({ w, h, px }) {
  const out = new Uint8ClampedArray(px.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set(px.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (y * w + (w - 1 - x)) * 4);
  return { w, h, px: out };
}

mkdirSync(OUT_DIR, { recursive: true });
for (const [agent, spec] of Object.entries(FRAMES)) {
  const sheet = PNG.sync.read(readFileSync(join(ART_DIR, `${agent}_spritesheet.png`)));
  const strip = new PNG({ width: FRAME_W * 4, height: FRAME_H });
  // Every agent ends up the same height: the front frame is scaled to TARGET_H, the rest follow.
  const f = TARGET_H / trim(keyOut(crop(sheet, spec.front))).h;
  ['front', 'back', 'side', 'talk'].forEach((name, idx) => {
    let frame = scale(trim(keyOut(crop(sheet, spec[name]))), f);
    // Normalise: the side frame always faces RIGHT in the strip (the scene flips it for left).
    if (name === 'side' && spec.sideFaces === 'left') frame = flipX(frame);
    if (frame.w > FRAME_W || frame.h > FRAME_H) {
      frame = scale(frame, Math.min(FRAME_W / frame.w, FRAME_H / frame.h));
    }
    const ox = idx * FRAME_W + Math.floor((FRAME_W - frame.w) / 2);
    const oy = FRAME_H - frame.h; // feet on the bottom edge
    for (let y = 0; y < frame.h; y++) {
      for (let x = 0; x < frame.w; x++) {
        const s = (y * frame.w + x) * 4;
        strip.data.set(frame.px.subarray(s, s + 4), ((oy + y) * strip.width + ox + x) * 4);
      }
    }
  });
  writeFileSync(join(OUT_DIR, `${agent}.png`), PNG.sync.write(strip));
  console.log(`wrote public/art/${agent}.png`);
}
copyFileSync(join(ART_DIR, 'office_map.png'), join(OUT_DIR, 'office.png'));
console.log('wrote public/art/office.png');
