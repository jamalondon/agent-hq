#!/usr/bin/env python3
"""Build office.json + tools/office_debug.png from office_bg.png.

Walkable grid = automatic floor detection per 32px tile (floor colour match)
plus hand overrides below (seat tiles, meeting ring, top edge).
Re-run after editing overrides:  python3 tools/build_office.py && python3 tools/verify_office.py
"""
import json, os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_OFFICE = os.path.join(os.path.dirname(os.path.dirname(HERE)), "apps", "web", "public", "game", "office")
GAME = os.environ.get("GAME_ASSETS_DIR", REPO_OFFICE)
BG = os.path.join(GAME, "office_bg.png")
OUT_JSON = os.path.join(GAME, "office.json")
OUT_DEBUG = os.path.join(HERE, "debug", "office_debug.png")
T = 32
BLOCK_FRACTION = 0.30  # tile blocked if >=30% of pixels are not plain floor


def is_floor(r, g, b):
    return (abs(r - 180) < 22 and abs(g - 190) < 20 and abs(b - 196) < 20
            and max(r, g, b) - min(r, g, b) < 28)


def auto_grid(im):
    px = im.load()
    w, h = im.size
    cols, rows = w // T, h // T
    grid = []
    for r in range(rows):
        row = []
        for c in range(cols):
            n = tot = 0
            for y in range(r * T, r * T + T, 2):
                for x in range(c * T, c * T + T, 2):
                    tot += 1
                    n += is_floor(*px[x, y])
            row.append(1 if (1 - n / tot) < BLOCK_FRACTION else 0)
        grid.append(row)
    return grid


def foot(col, row, dx=16, dy=28):
    """Foot-anchor pixel for a tile (bottom-centre-ish)."""
    return {"x": col * T + dx, "y": row * T + dy}


# (col, row) -> walkable override
FORCE_WALK = [
    # Milo: in front of the screen-wall desk keyboard
    (7, 11),
    # Rilo: chair behind the top-right white desk (steps onto open floor at (28,7) -> (29,8..12) -> (24..28,12..13))
    (26, 7), (27, 7),
    # Lilo: chair in front of the mid-right maintenance desk (steps onto open floor at (23,19))
    (25, 19), (24, 19),
    # Shilo: chair behind the bottom-left white desk (approach from right, (10,24))
    (9, 24), (10, 24),
    # Hilo: front chair at the round night-shift table (+ approach from below)
    (26, 28), (26, 29),
    # Meeting: north gap, south gap, side pockets, and new south stool slot 'x'
    (16, 12), (16, 13), (16, 14),
    (16, 20), (16, 21), (16, 22), (16, 23), (16, 24), (16, 25),
    (13, 17), (13, 18), (13, 19), (14, 19), (15, 19), (15, 20),
    (19, 17), (19, 18), (19, 19), (18, 19), (17, 19), (17, 20),
]
FORCE_BLOCK = [(c, 0) for c in range(32)] + [(3, 24)]  # top edge: a 48px sprite's head would leave the image

DESKS = {
    "milo":  {"tile": (7, 11),  "facing": "up",   "screen": {"x": 150, "y": 88, "w": 292, "h": 172},
              "note": "corner desk with the curved wall of screens + purple lamp (top-left)"},
    "rilo":  {"tile": (26, 7),  "facing": "down", "screen": {"x": 760, "y": 192, "w": 68, "h": 76},
              "note": "white design desk top-right, chair behind desk"},
    "shilo": {"tile": (9, 24),  "facing": "down", "screen": {"x": 184, "y": 728, "w": 68, "h": 80},
              "note": "white builder desk bottom-left, back chair"},
    "hilo":  {"tile": (26, 28), "facing": "left", "screen": {"x": 750, "y": 770, "w": 90, "h": 78},
              "note": "round wooden night-shift table bottom-right, laptop, front chair"},
    "lilo":  {"tile": (25, 19), "facing": "up",   "screen": {"x": 864, "y": 477, "w": 66, "h": 74},
              "note": "maintenance corner mid-right: dark desk with monitor, server rack, purple-teal lamp"},
}
MEETING_CENTER = {"x": 524, "y": 576}  # round table centre
MEETING_SLOTS = [
    {"id": "n", "tile": (16, 14), "facing": "down"},
    {"id": "e", "tile": (19, 17), "facing": "left"},
    {"id": "s", "tile": (15, 20), "facing": "up"},
    {"id": "w", "tile": (13, 17), "facing": "right"},
    # 5th seat beside 's' (96px apart): a slot straight below 's' put Lilo's tag over Rilo's sprite
    {"id": "x", "tile": (18, 20), "facing": "up"},
]
SPAWN_TILE = (16, 29)


def main():
    im = Image.open(BG).convert("RGB")
    w, h = im.size
    grid = auto_grid(im)
    for c, r in FORCE_WALK:
        grid[r][c] = 1
    for c, r in FORCE_BLOCK:
        grid[r][c] = 0
    # prune walkable islands not connected to the spawn (so random wander targets are always reachable)
    from collections import deque
    seen = {SPAWN_TILE}; q = deque([SPAWN_TILE])
    while q:
        c, r = q.popleft()
        for dc, dr in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            n = (c + dc, r + dr)
            if 0 <= n[0] < len(grid[0]) and 0 <= n[1] < len(grid) and n not in seen and grid[n[1]][n[0]]:
                seen.add(n); q.append(n)
    pruned = 0
    for r, row in enumerate(grid):
        for c, v in enumerate(row):
            if v and (c, r) not in seen:
                row[c] = 0; pruned += 1
    print("pruned isolated walkable tiles:", pruned)

    desks = {}
    for k, d in DESKS.items():
        c, r = d["tile"]
        desks[k] = {**foot(c, r), "col": c, "row": r, "facing": d["facing"],
                    "screen": d["screen"], "note": d["note"]}
    slots = []
    for s in MEETING_SLOTS:
        c, r = s["tile"]
        slots.append({"id": s["id"], **foot(c, r), "col": c, "row": r, "facing": s["facing"]})

    data = {
        "image": "office_bg.png",
        "width": w,
        "height": h,
        "tileSize": T,
        "cols": w // T,
        "rows": h // T,
        "anchor": "x,y are foot positions in px (sprite origin 0.5,1 for 32x48 frames); col,row = tile index",
        "desks": desks,
        "meeting": {"x": MEETING_CENTER["x"], "y": MEETING_CENTER["y"], "slots": slots},
        "spawn": {**foot(*SPAWN_TILE), "col": SPAWN_TILE[0], "row": SPAWN_TILE[1]},
        "walkable": grid,
    }
    with open(OUT_JSON, "w") as f:
        # compact rows for readability
        txt = json.dumps(data, indent=2)
        f.write(txt)
    # re-write walkable rows on one line each
    with open(OUT_JSON) as f:
        obj = json.load(f)
    head = json.dumps({k: v for k, v in obj.items() if k != "walkable"}, indent=2)[:-2]
    rows_txt = ",\n".join("    " + json.dumps(r, separators=(",", ":")) for r in obj["walkable"])
    with open(OUT_JSON, "w") as f:
        f.write(head + ',\n  "walkable": [\n' + rows_txt + "\n  ]\n}\n")
    json.load(open(OUT_JSON))  # sanity

    # debug overlay
    ov = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    for r, row in enumerate(grid):
        for c, v in enumerate(row):
            box = [c * T, r * T, c * T + T - 1, r * T + T - 1]
            if v:
                d.rectangle(box, fill=(0, 255, 0, 45), outline=(0, 160, 0, 90))
            else:
                d.rectangle(box, fill=(255, 0, 0, 80), outline=(160, 0, 0, 110))
    colors = {"milo": (255, 215, 0), "shilo": (0, 200, 90), "rilo": (80, 140, 255), "hilo": (200, 80, 255), "lilo": (20, 184, 166)}
    for k, p in desks.items():
        col = colors[k] + (255,)
        s = p["screen"]
        d.rectangle([s["x"], s["y"], s["x"] + s["w"], s["y"] + s["h"]], outline=col, width=3)
        d.rectangle([p["x"] - 16, p["y"] - 48, p["x"] + 16, p["y"]], outline=col, width=2)  # 32x48 frame
        d.ellipse([p["x"] - 6, p["y"] - 6, p["x"] + 6, p["y"] + 6], fill=col, outline=(0, 0, 0, 255))
        d.text((p["x"] - 14, p["y"] - 46), f"{k} {p['facing'][0]}", fill=(0, 0, 0, 255))
    m = data["meeting"]
    d.ellipse([m["x"] - 8, m["y"] - 8, m["x"] + 8, m["y"] + 8], outline=(255, 255, 255, 255), width=3)
    for s in slots:
        d.ellipse([s["x"] - 6, s["y"] - 6, s["x"] + 6, s["y"] + 6], fill=(255, 140, 0, 255), outline=(0, 0, 0, 255))
        d.line([s["x"], s["y"], m["x"], m["y"]], fill=(255, 140, 0, 160), width=1)
        d.text((s["x"] + 7, s["y"] - 12), s["id"], fill=(0, 0, 0, 255))
    sp = data["spawn"]
    d.rectangle([sp["x"] - 7, sp["y"] - 7, sp["x"] + 7, sp["y"] + 7], fill=(0, 255, 255, 255), outline=(0, 0, 0, 255))
    d.text((sp["x"] + 9, sp["y"] - 8), "spawn", fill=(0, 0, 0, 255))
    os.makedirs(os.path.dirname(OUT_DEBUG), exist_ok=True)
    out = Image.alpha_composite(im.convert("RGBA"), ov)
    out.save(OUT_DEBUG)
    print("wrote", OUT_JSON, "and", OUT_DEBUG)


if __name__ == "__main__":
    main()
