#!/usr/bin/env python3
"""Agent HQ sprite post-processor (deterministic, no image generation).

raw/<agent>_sheet_raw.png  (1024x1024, magenta chroma, AI-generated, loose 4x4 layout)
  -> sprites/<agent>.png      native 128x336 sheet, 4 cols x 7 rows of 32x48, true alpha
  -> sprites/<agent>@3x.png   384x1008, nearest-neighbour upscale of the native sheet
  -> sprites/<agent>.json     frame size + named animation ranges (Phaser 3)
  -> previews/<agent>_walk.gif 3x, ~8 fps, walk down/up/left/right
  -> tools/debug/<agent>_frames.png  4x contact sheet of the extracted source frames

Pipeline per agent
  1. Key out the chroma background by "magenta-ness" (min(R,B)-G relative to the
     border colour) -> catches the flat key, AI noise, purple drop shadows and
     anti-aliased fringe.  Grid lines and baked-in text labels are erased.
  2. Find character blobs (connected components), order them in reading order.
  3. Downsample each blob to a fixed 44 px body height with a block-majority alpha
     and block-median colour (crisp, no blended fringe), anchor feet on baseline
     y=46 and head centre on x=16 of the 32x48 cell.
  4. Map every agent onto ONE shared palette so all four read as one style; any
     leftover magenta-ish colour is snapped to the nearest non-magenta entry.
  5. Build the 7 animation rows from the curated FRAME MAP below.  The raw art has
     no real walk cycles / back views for some agents, so walk rows use
     deterministic leg-lift ops, mirroring and (where flagged) recolour-synthesised
     back views.  Every synthesised or substituted row is listed in ISSUES.md.

Re-run:  python3 tools/process_sprites.py            (all agents)
         python3 tools/process_sprites.py milo rilo  (subset)
Requires Python 3 + Pillow + numpy only.
"""
import json
import os
import sys
from collections import deque

import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_GAME = os.path.join(os.path.dirname(os.path.dirname(HERE)), "apps", "web", "public", "game")
GAME = os.environ.get("GAME_ASSETS_DIR", REPO_GAME)
_default_raw = os.path.join(GAME, "raw")
if not os.path.isdir(_default_raw):
    _default_raw = os.path.expanduser("~/HQ/art/game/raw")
RAW = os.environ.get("RAW_ART_DIR", _default_raw)
OUT = os.path.join(GAME, "sprites")
PREV = os.path.join(GAME, "previews")
DBG = os.path.join(HERE, "debug")

FW, FH = 32, 48          # frame size
COLS, ROWS = 4, 7
BASELINE = 46            # y of the lowest foot pixel in every frame
ANCHOR_X = 16            # head centre column
BODY_H = 44              # standing body height in px (top of head .. sole)
SCALE = 3                # @3x export / preview scale
FPS = 8
ROW_NAMES = ["idle", "walk_down", "walk_up", "walk_left", "walk_right", "typing", "talking"]
PALETTE_SIZE = 48

# ---------------------------------------------------------------------------
# Per-agent config.  Frame indices = reading order of character blobs in the raw
# sheet (see tools/debug/<agent>_frames.png).  Ops per cell:
#   (src, ops...) where ops are strings:
#     "flip"   mirror horizontally
#     "legA"   lift left-side leg 1px     "legB"  lift right-side leg 1px
#     "breath" upper body down 1px (feet stay on baseline)
#     "back"   synthesize back view via the agent's BACK recolour rules
#     "hands"  shift the lowest arm/hand rows 1px (typing jitter)
# src may be an int (blob index) or "typN" (upper body cropped from desk blob N).
# ---------------------------------------------------------------------------
CONFIG = {
    "milo": {
        "text": "black",
        "bands": [(262, 294), (466, 500), (735, 770)],
        "grid": False,
        "desk": [13],
    },
    "shilo": {
        "text": "black",
        "bands": [(238, 268), (490, 520), (740, 770), (993, 1020)],
        "grid": True,
        "desk": [8, 9, 10],
    },
    "rilo": {
        "text": "white",
        "bands": [(278, 309), (518, 549), (751, 781)],
        "grid": False,
        "desk": [8, 9],
    },
    "hilo": {
        "text": "white",
        "bands": [(207, 234), (410, 436)],
        "grid": False,
        "desk": [12, 13, 14],
    },
    "lilo": {
        "text": "white",
        "bands": [],
        "grid": False,
        "desk": [8, 12],
        "purple_safe": True,
    },
}

def _walk(base, *pre):
    """4-frame walk from one pose: lift one leg, neutral, lift the other, neutral."""
    p = list(pre)
    return [(base, *p, "legA"), (base, *p), (base, *p, "legB"), (base, *p)]


def _idle(base):
    return [(base,), (base,), (base, "breath"), (base, "breath")]


def _typing(desk, base):
    """desk = list of desk-blob indices (1..3 available)."""
    d = (desk * 4)[:4]
    return [(f"typ{d[0]}", f"on{base}"), (f"typ{d[1]}", "hands1", f"on{base}"),
            (f"typ{d[2]}", f"on{base}"), (f"typ{d[3]}", "hands-1", f"on{base}")]


# Curated from tools/debug/<agent>_frames.png.  See ISSUES.md for every
# substitution / synthesis and the raw frames that were rejected.
FRAME_MAP = {
    "milo": {
        "idle": _idle(2),
        "walk_down": _walk(3),
        "walk_up": _walk(2, "back"),
        "walk_left": _walk(2),
        "walk_right": _walk(2, "flip"),
        "typing": _typing([13], 1),
        "talking": [(14,), (1,), (15,), (1,)],
    },
    "shilo": {
        "idle": _idle(0),
        "walk_down": _walk(0),
        "walk_up": _walk(0, "back"),
        "walk_left": [(1,), (2,), (3,), (2,)],
        "walk_right": [(1, "flip"), (2, "flip"), (3, "flip"), (2, "flip")],
        "typing": _typing([8, 9, 10], 0),
        "talking": [(13,), (12,), (15,), (12,)],
    },
    "rilo": {
        "idle": _idle(12),
        "walk_down": _walk(10),
        "walk_up": _walk(5),
        "walk_left": _walk(2),
        "walk_right": _walk(2, "flip"),
        "typing": _typing([8, 9], 0),
        "talking": [(15,), (12,), (15,), (12,)],
    },
    "hilo": {
        "idle": _idle(1),
        "walk_down": _walk(1),
        "walk_up": _walk(9),
        "walk_left": _walk(4),
        "walk_right": _walk(4, "flip"),
        "typing": [(5,), (6,), (7,), (6,)],
        "talking": [(15,), (16,), (19,), (16,)],
    },
    "lilo": {
        "idle": _idle(1),
        "walk_down": _walk(0),
        "walk_up": _walk(0, "back"),
        "walk_left": [(1,), (2,), (3,), (5,)],
        "walk_right": [(1, "flip"), (2, "flip"), (3, "flip"), (5, "flip")],
        "typing": _typing([8, 12], 0),
        "talking": [(14,), (0,), (15,), (0,)],
    },
}

# Back-view synthesis for agents with no back-facing raw frame: recolour the face
# (below the hairline/cap) to scalp/hair and the shirt front to jacket colour.
# (row range as fraction of body height, column range relative to ANCHOR_X or None,
#  predicate(r,g,b,lum,sat) -> bool mask, fill colour).  Outline pixels (lum<=45) stay.
def _lum_sat(r, g, b):
    return (r + g + b) / 3, np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)


BACK_RULES = {
    "milo": [
        # face skin, eyes, mouth -> scalp brown; keep grey headset + dark cornrows/beard
        ((0.10, 0.36), (-10, 3), lambda r, g, b, l, s: ~((s < 25) & (l > 70) & (l < 190)), (136, 55, 52), "interior"),
        # zipper / crown pin down the chest -> jacket navy
        ((0.36, 0.60), (-5, 3), lambda r, g, b, l, s: ((s < 40) & (l > 60)) | ((r > 180) & (g > 100)), (20, 43, 104)),
    ],
    "shilo": [
        # everything under the cap that is not blue -> hair
        ((0.0, 0.42), None, lambda r, g, b, l, s: (l > 45) & ~(b > r + 40), (140, 75, 51)),
        # white tee, gold chain, neck -> jacket green
        ((0.36, 0.66), (-5, 5), lambda r, g, b, l, s: (l > 140) | ((r > 140) & (g > 90) & (b < 140)), (70, 124, 100)),
    ],
    "lilo": [
        # face skin, eyes, mouth -> dark brown hair; keep teal earbud (g > r + 25)
        ((0.12, 0.36), (-8, 5), lambda r, g, b, l, s: ~(g > r + 25), (96, 58, 42), "interior"),
        # dark tee + teal lanyard + silver badge on chest -> jacket purple
        ((0.36, 0.68), (-5, 5), lambda r, g, b, l, s: (l > 45), (108, 68, 162)),
    ],
}
TYPING_CUT = {"milo": 0.56, "shilo": 0.52, "rilo": 0.47, "hilo": 0.5, "lilo": 0.58}   # desk-top height as fraction of desk blob
LEG_LIFT = 2


# ---------------------------------------------------------------- extraction
def magenta_bg(a, purple_safe=False):
    im = a.astype(int)
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    m = np.minimum(r, b) - g
    border = np.concatenate([m[:8].ravel(), m[-8:].ravel(), m[:, :8].ravel(), m[:, -8:].ravel()])
    bmed = np.median(border)
    if not purple_safe:
        return m > 0.35 * bmed
    # Bright pink-magenta chroma key (e.g. ~223,20,173) without eating darker purple clothing
    bg = (m > 0.50 * bmed) & (r > 185) & (g < 75) & (b > 130)
    # Remove 1-px anti-aliased fringe touching the chroma key
    pad = np.pad(bg, 1, constant_values=True)
    adj = pad[:-2, 1:-1] | pad[2:, 1:-1] | pad[1:-1, :-2] | pad[1:-1, 2:]
    bg = bg | (adj & (m > 0.35 * bmed) & (r > 140))
    return bg


def shift_purple_safe(rgba):
    """Shift magenta-leaning purple clothing into indigo-violet (min(R,B)-G <= 44)
    so it stays unmistakably purple while never tripping chroma-fringe checks."""
    out = rgba.copy()
    op = out[..., 3] > 0
    rgb = out[..., :3].astype(int)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    m = np.minimum(r, b) - g
    hit = op & (m > 44)
    if hit.any():
        # Preserve luminance/shading while shifting hue from magenta-purple to violet-purple
        g_new = np.clip(g[hit] + (m[hit] - 38) // 2, 0, 255)
        r_new = np.clip(np.minimum(r[hit], g_new + 42), 0, 255)
        b_new = np.clip(b[hit] + 24, 0, 255)
        out[hit, 0] = r_new
        out[hit, 1] = g_new
        out[hit, 2] = b_new
    return out


def text_mask(a, kind):
    im = a.astype(int)
    lum = im.mean(2)
    sat = im.max(2) - im.min(2)
    if kind == "black":
        return (lum < 20) & (sat < 20)
    return (lum > 215) & (sat < 35)


def components(mask):
    H, W = mask.shape
    lab = np.zeros((H, W), np.int32)
    comps = []
    n = 0
    ys, xs = np.nonzero(mask)
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if lab[y0, x0]:
            continue
        n += 1
        q = deque([(y0, x0)])
        lab[y0, x0] = n
        cnt = 0
        y1 = y2 = y0
        x1 = x2 = x0
        while q:
            y, x = q.popleft()
            cnt += 1
            if y < y1: y1 = y
            if y > y2: y2 = y
            if x < x1: x1 = x
            if x > x2: x2 = x
            for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= yy < H and 0 <= xx < W and mask[yy, xx] and not lab[yy, xx]:
                    lab[yy, xx] = n
                    q.append((yy, xx))
        comps.append(dict(id=n, area=cnt, bbox=(x1, y1, x2 + 1, y2 + 1)))
    return lab, comps


def extract_blobs(agent):
    cfg = CONFIG[agent]
    a = np.array(Image.open(os.path.join(RAW, f"{agent}_sheet_raw.png")).convert("RGB"))
    H, W, _ = a.shape
    fg = ~magenta_bg(a, purple_safe=bool(cfg.get("purple_safe")))
    if cfg["grid"]:
        im = a.astype(int)
        dark = (im.mean(2) < 70) & ((im.max(2) - im.min(2)) < 40)
        for y in np.nonzero(dark.sum(1) > 0.6 * W)[0]:
            fg[max(0, y - 2):y + 3][dark[max(0, y - 2):y + 3]] = False
        for x in np.nonzero(dark.sum(0) > 0.6 * H)[0]:
            sl = (slice(None), slice(max(0, x - 2), x + 3))
            fg[sl][dark[sl]] = False
    tm = text_mask(a, cfg["text"])
    for y1, y2 in cfg["bands"]:
        fg[y1:y2][tm[y1:y2]] = False
    lab, comps = components(fg)
    big = [c for c in comps if c["area"] > 4000]
    small = [c for c in comps if c["area"] <= 4000]
    # reading order: cluster rows by vertical centre
    big.sort(key=lambda c: (c["bbox"][1] + c["bbox"][3]) / 2)
    rows, cur = [], []
    for c in big:
        cy = (c["bbox"][1] + c["bbox"][3]) / 2
        if cur and cy - (cur[0]["bbox"][1] + cur[0]["bbox"][3]) / 2 > 90:
            rows.append(cur)
            cur = []
        cur.append(c)
    rows.append(cur)
    ordered = [c for r in rows for c in sorted(r, key=lambda c: c["bbox"][0])]
    blobs = []
    for c in ordered:
        x1, y1, x2, y2 = c["bbox"]
        keep = lab == c["id"]
        # attach small detached bits (steam, sparkles, phone glints) inside the bbox
        for s in small:
            sx1, sy1, sx2, sy2 = s["bbox"]
            cx, cy = (sx1 + sx2) / 2, (sy1 + sy2) / 2
            if x1 - 2 <= cx <= x2 + 2 and y1 - 2 <= cy <= y2 + 2 and s["area"] >= 6:
                keep |= lab == s["id"]
        ys, xs = np.nonzero(keep)
        bx1, by1, bx2, by2 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
        rgba = np.zeros((by2 - by1, bx2 - bx1, 4), np.uint8)
        rgba[..., :3] = a[by1:by2, bx1:bx2]
        rgba[..., 3] = keep[by1:by2, bx1:bx2] * 255
        if cfg.get("purple_safe"):
            rgba = shift_purple_safe(rgba)
        blobs.append(rgba)
    return blobs


# -------------------------------------------------------------- downsampling
def downsample(rgba, s):
    """Block-majority alpha + block-median colour.  s = raw px per output px."""
    h, w = rgba.shape[:2]
    oh, ow = max(1, round(h / s)), max(1, round(w / s))
    out = np.zeros((oh, ow, 4), np.uint8)
    ys = np.linspace(0, h, oh + 1)
    xs = np.linspace(0, w, ow + 1)
    for j in range(oh):
        for i in range(ow):
            blk = rgba[int(ys[j]):max(int(ys[j]) + 1, int(ys[j + 1])),
                       int(xs[i]):max(int(xs[i]) + 1, int(xs[i + 1]))].reshape(-1, 4)
            on = blk[:, 3] > 0
            if on.mean() >= 0.5:
                out[j, i, :3] = np.median(blk[on, :3], axis=0)
                out[j, i, 3] = 255
    return out


def place(small, clip_log, tag):
    """Put a downsampled sprite in a 32x48 cell: sole on BASELINE, head centre on ANCHOR_X."""
    cell = np.zeros((FH, FW, 4), np.uint8)
    op = small[..., 3] > 0
    ys, xs = np.nonzero(op)
    bottom = ys.max()
    top = ys.min()
    head_rows = op[top:top + max(3, (bottom - top) // 5)]
    hx = np.nonzero(head_rows.any(0))[0]
    hcx = (hx.min() + hx.max()) / 2
    dy = BASELINE - bottom
    dx = int(round(ANCHOR_X - 0.5 - hcx))
    clipped = 0
    for y, x in zip(ys, xs):
        ty, tx = y + dy, x + dx
        if 0 <= ty < FH and 0 <= tx < FW:
            cell[ty, tx] = small[y, x]
        else:
            clipped += 1
    if clipped:
        clip_log.append(f"{tag}: {clipped} px outside the 32x48 cell were cropped")
    return cell


# ------------------------------------------------------------------ palette
def magentaness(c):
    c = np.asarray(c, int)
    return np.minimum(c[..., 0], c[..., 2]) - c[..., 1]


def build_palette(cells_by_agent):
    px = np.concatenate([c[c[..., 3] > 0][:, :3] for cells in cells_by_agent.values() for c in cells])
    img = Image.fromarray(px.reshape(1, -1, 3))
    q = img.quantize(colors=PALETTE_SIZE, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    pal = np.array(q.getpalette()[:PALETTE_SIZE * 3]).reshape(-1, 3)
    used = np.unique(np.array(q))
    pal = pal[used]
    pal = pal[magentaness(pal) < 50]   # never ship chroma-coloured entries
    # Guarantee 3 violet-purple shades (dark/mid/light, all mag <= 42) so Lilo's jacket never snaps to grey
    purple_ramp = np.array([[72, 46, 118], [108, 68, 162], [142, 100, 196]], dtype=pal.dtype)
    pal = np.vstack([pal, purple_ramp])
    return pal


OUTLINE_MAX_LUM = 70   # silhouette pixels brighter than this get darkened -> uniform outline weight


def outline_pass(cell, pal):
    """Style normalisation: every silhouette-edge pixel becomes a dark shade of its own
    colour (snapped to the shared palette), so all four agents share the same crisp
    dark outline and no light/fringe pixel ever touches transparency."""
    out = cell.copy()
    op = cell[..., 3] > 0
    pad = np.pad(op, 1)
    edge = op & ~(pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:])
    rgb = out[..., :3].astype(int)
    hit = edge & (rgb.mean(2) > OUTLINE_MAX_LUM)
    for y, x in zip(*np.nonzero(hit)):
        out[y, x, :3] = nearest(pal, rgb[y, x] * 0.35)
    return out


def apply_palette(cell, pal):
    out = cell.copy()
    op = out[..., 3] > 0
    px = out[op][:, :3].astype(int)
    d = ((px[:, None, :] - pal[None, :, :]) ** 2).sum(2)
    out[op, :3] = pal[d.argmin(1)]
    out[~op] = 0
    return out


# ---------------------------------------------------------------------- ops
def leg_split(cell):
    op = cell[..., 3] > 0
    ys = np.nonzero(op.any(1))[0]
    top, bot = ys.min(), ys.max()
    hip = bot - int(round((bot - top) * 0.28))
    legs = op[hip:bot + 1]
    cols = np.nonzero(legs.any(0))[0]
    lo, hi = cols.min(), cols.max()
    mid = (lo + hi) / 2
    # prefer the emptiest column near the middle (gap between the legs)
    cand = [x for x in range(lo + 1, hi) if abs(x - mid) <= 3]
    split = min(cand, key=lambda x: (legs[:, x].sum(), abs(x - mid))) if cand else int(mid)
    return hip, bot, split


def op_leg(cell, side, lift=None):
    """Lift the leg on one side of the leg gap by LEG_LIFT px (the other foot stays
    on the baseline, so the sprite never bobs)."""
    L = LEG_LIFT if lift is None else lift
    hip, bot, split = leg_split(cell)
    out = cell.copy()
    xs = range(0, split) if side == "A" else range(split + 1, FW)
    for x in xs:
        col = cell[hip:bot + 1, x].copy()
        out[hip:bot + 1, x] = 0
        dst = out[hip - L:bot + 1 - L, x]
        out[hip - L:bot + 1 - L, x] = np.where(col[..., 3:4] > 0, col, dst)
    return out


def op_breath(cell):
    hip, bot, _ = leg_split(cell)
    out = cell.copy()
    upper = cell[:hip].copy()
    out[:hip + 1] = 0
    out[1:hip + 1] = upper
    out[hip + 1:] = cell[hip + 1:]
    # keep the hip row filled where the shifted body left a gap
    gap = (out[hip, :, 3] == 0) & (cell[hip, :, 3] > 0)
    out[hip, gap] = cell[hip, gap]
    return out


def op_hands(cell, shift):
    out = cell.copy()
    op = cell[..., 3] > 0
    ys = np.nonzero(op.any(1))[0]
    bot = ys.max()
    band = slice(bot - 3, bot + 1)
    seg = cell[band].copy()
    out[band] = 0
    out[band] = np.roll(seg, shift, axis=1)
    return out


def op_back(cell, rules):
    out = cell.copy()
    op = cell[..., 3] > 0
    ys = np.nonzero(op.any(1))[0]
    top, bot = ys.min(), ys.max()
    h = bot - top
    for (r0, r1), cols, pred, dst, *flags in rules:
        y0, y1 = top + int(h * r0), top + int(h * r1)
        x0, x1 = (0, FW) if cols is None else (ANCHOR_X + cols[0], ANCHOR_X + cols[1])
        sub = out[y0:y1, x0:x1]
        px = sub[..., :3].astype(int)
        r, g, b = px[..., 0], px[..., 1], px[..., 2]
        lum, sat = _lum_sat(r, g, b)
        if "interior" in flags:   # also repaint dark pixels, but never the silhouette outline
            pad = np.pad(op, 1)
            inner = pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:]
            keep = inner[y0:y1, x0:x1]
        else:
            keep = lum > 45
        hit = pred(r, g, b, lum, sat) & (sub[..., 3] > 0) & keep
        sub[hit, :3] = dst
    return out


def nearest(pal, rgb):
    return tuple(int(v) for v in pal[((pal - np.array(rgb)) ** 2).sum(1).argmin()])


# ------------------------------------------------------------------- typing
def typing_crop(rgba, frac):
    """Upper body of a character behind a desk: cut at the desk top (curated
    fraction of the desk blob height), keep the component containing the head."""
    cut = int(round(rgba.shape[0] * frac))
    up = rgba[:cut].copy()
    lab, comps = components(up[..., 3] > 0)
    main = max(comps, key=lambda c: c["area"])
    up[..., 3] = np.where(lab == main["id"], up[..., 3], 0)
    ys, xs = np.nonzero(up[..., 3])
    return up[ys.min():ys.max() + 1, xs.min():xs.max() + 1]


# ------------------------------------------------------------------ outputs
def contact(cells, cols, scale=4, labels=None):
    rows = (len(cells) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * FW * scale, rows * (FH * scale + 12)), (60, 60, 70, 255))
    d = ImageDraw.Draw(sheet)
    for i, c in enumerate(cells):
        x, y = (i % cols) * FW * scale, (i // cols) * (FH * scale + 12)
        im = Image.fromarray(c).resize((FW * scale, FH * scale), Image.NEAREST)
        bg = Image.new("RGBA", im.size, (120, 120, 130, 255))
        bg.alpha_composite(im)
        sheet.paste(bg, (x, y + 12))
        d.line([(x, y + 12 + BASELINE * scale + scale), (x + FW * scale, y + 12 + BASELINE * scale + scale)], fill=(255, 0, 0, 255))
        d.text((x + 2, y), labels[i] if labels else str(i), fill=(255, 255, 255, 255))
    return sheet


def write_gif(frames, path):
    big = [Image.fromarray(f).resize((FW * SCALE, FH * SCALE), Image.NEAREST) for f in frames]
    # neutral background (GIF alpha is 1-bit; a flat grey avoids ragged edges)
    out = []
    for im in big:
        bg = Image.new("RGBA", im.size, (200, 200, 205, 255))
        bg.alpha_composite(im)
        out.append(bg.convert("RGB").quantize(colors=64, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE))
    out[0].save(path, save_all=True, append_images=out[1:], duration=int(1000 / FPS), loop=0, disposal=2)


def phaser_json(agent):
    anims = {}
    for r, name in enumerate(ROW_NAMES):
        anims[name] = {
            "start": r * COLS,
            "end": r * COLS + COLS - 1,
            "frameRate": FPS if name.startswith("walk") else (4 if name in ("idle", "talking") else 6),
            "repeat": -1,
        }
    return {
        "key": agent,
        "image": f"{agent}.png",
        "image@3x": f"{agent}@3x.png",
        "frameWidth": FW,
        "frameHeight": FH,
        "frameWidth@3x": FW * SCALE,
        "frameHeight@3x": FH * SCALE,
        "columns": COLS,
        "rows": ROWS,
        "frameCount": COLS * ROWS,
        "origin": {"x": 0.5, "y": BASELINE / FH + 1 / FH},
        "baselineY": BASELINE,
        "animations": anims,
        "usage": (
            "this.load.spritesheet(key, image, {frameWidth, frameHeight}); "
            "for (const [name,a] of Object.entries(json.animations)) this.anims.create({key: `${key}_${name}`, "
            "frames: this.anims.generateFrameNumbers(key, {start: a.start, end: a.end}), frameRate: a.frameRate, repeat: a.repeat});"
        ),
    }


def place_top(small):
    """Typing upper body: head top at the standing head-top row, head centred."""
    cell = np.zeros((FH, FW, 4), np.uint8)
    op = small[..., 3] > 0
    ys, xs = np.nonzero(op)
    top = ys.min()
    hx = np.nonzero(op[top:top + 6].any(0))[0]
    hcx = (hx.min() + hx.max()) / 2
    dy = (BASELINE - BODY_H + 1) - top
    dx = int(round(ANCHOR_X - 0.5 - hcx))
    for y, x in zip(ys, xs):
        ty, tx = y + dy, x + dx
        if 0 <= ty < FH and 0 <= tx < FW:
            cell[ty, tx] = small[y, x]
    return cell


TYPING_HALF_WIDTH = {"milo": 10, "shilo": 10, "rilo": 7, "hilo": 10, "lilo": 8}   # body column band kept (drops chair/monitor bits)


def composite_typing(up, base, half):
    """Upper body from a desk frame on top of the standing legs of `base`, so the
    sprite is character-only (desks are part of office_bg) and stays on the baseline."""
    up = up.copy()
    up[:, :max(0, ANCHOR_X - half)] = 0
    up[:, ANCHOR_X + half:] = 0
    rows = np.nonzero((up[..., 3] > 0).any(1))[0]
    cut = rows.max() + 1
    out = base.copy()
    out[:cut] = 0
    m = up[..., 3] > 0
    out[m] = up[m]
    return out


def source_cells(agent, clip_log):
    blobs = extract_blobs(agent)
    desk = set(CONFIG[agent]["desk"])
    scales = [b.shape[0] / BODY_H for i, b in enumerate(blobs) if i not in desk]
    s_med = float(np.median(scales))
    cells, typ = [], {}
    for i, b in enumerate(blobs):
        s = s_med if i in desk else b.shape[0] / BODY_H
        cells.append(place(downsample(b, s), clip_log, f"{agent} src#{i}"))
        if i in desk:
            typ[i] = place_top(downsample(typing_crop(b, TYPING_CUT[agent]), s_med))
    return cells, typ, len(blobs)


def main(agents):
    for d in (OUT, PREV, DBG):
        os.makedirs(d, exist_ok=True)
    clip_log = []
    src, typ = {}, {}
    for ag in CONFIG:   # palette is shared, so always load all four
        src[ag], typ[ag], n = source_cells(ag, clip_log)
        print(f"{ag}: {n} source blobs")
    pal = build_palette({ag: src[ag] + list(typ[ag].values()) for ag in CONFIG})
    print(f"shared palette: {len(pal)} colours")
    for ag in CONFIG:
        src[ag] = [apply_palette(c, pal) for c in src[ag]]
        typ[ag] = {k: apply_palette(c, pal) for k, c in typ[ag].items()}
        labels = [str(i) for i in range(len(src[ag]))] + [f"typ{k}" for k in typ[ag]]
        contact(src[ag] + list(typ[ag].values()), 4, labels=labels).save(os.path.join(DBG, f"{ag}_frames.png"))
    if "--extract-only" in sys.argv:
        return
    for ag in agents:
        rules = [(reg, cols, pred, nearest(pal, dst), *fl) for reg, cols, pred, dst, *fl in BACK_RULES.get(ag, [])]
        sheet_cells = []
        for r, name in enumerate(ROW_NAMES):
            for spec in FRAME_MAP[ag][name]:
                s, *ops = spec
                if isinstance(s, str):          # typing: desk upper body over a base body
                    up = typ[ag][int(s[3:])]
                    base = None
                    for o in ops:
                        if o.startswith("hands"):
                            up = op_hands(up, int(o[5:]))
                        elif o.startswith("on"):
                            base = src[ag][int(o[2:])]
                    cell = composite_typing(up, base, TYPING_HALF_WIDTH[ag])
                    ops = [o for o in ops if not (o.startswith("hands") or o.startswith("on"))]
                else:
                    cell = src[ag][s]
                for o in ops:
                    if o == "flip":
                        cell = cell[:, ::-1].copy()
                    elif o == "legA":
                        cell = op_leg(cell, "A")
                    elif o == "legB":
                        cell = op_leg(cell, "B")
                    elif o == "breath":
                        cell = op_breath(cell)
                    elif o == "back":
                        cell = op_back(cell, rules)
                    elif o.startswith("hands"):
                        cell = op_hands(cell, int(o[5:] or 1))
                    else:
                        raise ValueError(o)
                cell = cell.copy()
                cell[cell[..., 3] == 0] = 0
                cell = outline_pass(cell, pal)
                # hard guarantee: lowest opaque pixel sits on BASELINE in every frame
                low = np.nonzero((cell[..., 3] > 0).any(1))[0].max()
                if low != BASELINE:
                    d = BASELINE - low
                    shifted = np.zeros_like(cell)
                    if d > 0:
                        shifted[d:] = cell[:-d]
                    else:
                        shifted[:d] = cell[-d:]
                    cell = shifted
                sheet_cells.append(cell)
        assert len(sheet_cells) == COLS * ROWS
        sheet = np.zeros((FH * ROWS, FW * COLS, 4), np.uint8)
        for i, c in enumerate(sheet_cells):
            y, x = (i // COLS) * FH, (i % COLS) * FW
            sheet[y:y + FH, x:x + FW] = c
        im = Image.fromarray(sheet, "RGBA")
        im.save(os.path.join(OUT, f"{ag}.png"))
        im.resize((im.width * SCALE, im.height * SCALE), Image.NEAREST).save(os.path.join(OUT, f"{ag}@3x.png"))
        with open(os.path.join(OUT, f"{ag}.json"), "w") as f:
            json.dump(phaser_json(ag), f, indent=2)
        walk = [sheet_cells[r * COLS + c] for r in (1, 2, 3, 4) for c in range(COLS)]
        write_gif(walk, os.path.join(PREV, f"{ag}_walk.gif"))
        contact(sheet_cells, 4, labels=[f"{ROW_NAMES[i // 4]}{i % 4}" for i in range(28)]).save(os.path.join(DBG, f"{ag}_sheet_4x.png"))
        print(f"{ag}: wrote sheet, @3x, json, walk gif")
    # side-by-side style/baseline check: first frame of every row for every agent
    if set(agents) == set(CONFIG):
        lineup = []
        for ag in CONFIG:
            sh = np.array(Image.open(os.path.join(OUT, f"{ag}.png")))
            lineup += [sh[r * FH:(r + 1) * FH, 0:FW] for r in range(ROWS)]
        contact(lineup, ROWS, labels=[f"{ag[:2]} {n[:6]}" for ag in CONFIG for n in ROW_NAMES]).save(
            os.path.join(DBG, "lineup_4x.png"))
    for line in clip_log:
        print("note:", line)


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    main(args or list(CONFIG))
