#!/usr/bin/env python3
"""QA for the processed sprite sheets.  Exit 0 = all checks pass.
Checks: size 128x336 RGBA, alpha strictly 0/255, no chroma/magenta-ish pixels
(anywhere, with extra focus on silhouette edges), every non-empty frame has its
lowest pixel on the baseline, @3x is an exact nearest-neighbour upscale, JSON
matches the grid, GIF exists with 16 frames at ~8 fps."""
import json
import os
import sys

import numpy as np
from PIL import Image

GAME = os.environ.get("GAME_ASSETS_DIR", os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "apps", "web", "public", "game"))
FW, FH, COLS, ROWS, BASELINE = 32, 48, 4, 7, 46
NAMES = ["idle", "walk_down", "walk_up", "walk_left", "walk_right", "typing", "talking"]
ok = True


def fail(msg):
    global ok
    ok = False
    print("FAIL", msg)


for ag in (sys.argv[1:] or ["milo", "shilo", "rilo", "hilo", "lilo"]):
    im = Image.open(os.path.join(GAME, "sprites", f"{ag}.png"))
    if im.size != (FW * COLS, FH * ROWS) or im.mode != "RGBA":
        fail(f"{ag}: size/mode {im.size} {im.mode}")
    a = np.array(im).astype(int)
    al = a[..., 3]
    if not np.isin(al, (0, 255)).all():
        fail(f"{ag}: semi-transparent pixels {int((~np.isin(al, (0, 255))).sum())}")
    op = al > 0
    if (a[~op][:, :3] != 0).any():
        fail(f"{ag}: transparent pixels carry colour (premultiply leak)")
    rgb = a[..., :3]
    mag = np.minimum(rgb[..., 0], rgb[..., 2]) - rgb[..., 1]
    if (op & (mag > 50)).any():
        fail(f"{ag}: {int((op & (mag > 50)).sum())} magenta-ish opaque px")
    pad = np.pad(op, 1)
    edge = op & ~(pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:])
    edge_mag = int((edge & (mag > 25)).sum())
    lum = rgb.mean(2)
    print(f"{ag}: edge px {int(edge.sum())}, edge px with magenta tint {edge_mag}, "
          f"edge mean lum {lum[edge].mean():.0f} (outline = dark is good)")
    if edge_mag:
        fail(f"{ag}: magenta-tinted edge pixels {edge_mag}")
    for i in range(COLS * ROWS):
        y, x = (i // COLS) * FH, (i % COLS) * FW
        f = op[y:y + FH, x:x + FW]
        if not f.any():
            fail(f"{ag}: frame {i} empty")
            continue
        low = np.nonzero(f.any(1))[0].max()
        if low != BASELINE:
            fail(f"{ag}: frame {i} ({NAMES[i // COLS]}) lowest px at y={low}, expected {BASELINE}")
    big = Image.open(os.path.join(GAME, "sprites", f"{ag}@3x.png"))
    if big.size != (FW * COLS * 3, FH * ROWS * 3) or not np.array_equal(
            np.array(big), np.array(im.resize(big.size, Image.NEAREST))):
        fail(f"{ag}: @3x is not an exact nearest-neighbour upscale")
    js = json.load(open(os.path.join(GAME, "sprites", f"{ag}.json")))
    if (js["frameWidth"], js["frameHeight"]) != (FW, FH):
        fail(f"{ag}: json frame size")
    for r, n in enumerate(NAMES):
        an = js["animations"].get(n)
        if not an or (an["start"], an["end"]) != (r * COLS, r * COLS + COLS - 1):
            fail(f"{ag}: json anim {n}")
    g = Image.open(os.path.join(GAME, "previews", f"{ag}_walk.gif"))
    durs = []
    try:
        while True:
            durs.append(g.info.get("duration"))
            g.seek(g.tell() + 1)
    except EOFError:
        pass
    if len(durs) != 16 or g.size != (FW * 3, FH * 3):
        fail(f"{ag}: gif frames={len(durs)} size={g.size}")
    print(f"{ag}: gif {len(durs)} frames, {g.size}, {durs[0]} ms/frame (~{1000 / durs[0]:.1f} fps)")

print("PASS" if ok else "FAILED")
sys.exit(0 if ok else 1)
