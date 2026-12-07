#!/usr/bin/env python3
"""Checker for the 32x32 Agent HQ art (sprites + office maps). Exit 1 on any failure.

Sprites (apps/web/public/game/sprites/<agent>.png + .json):
  - sheet is 4x7 frames of exactly 32x32, RGBA; frame count per row matches the spec
  - <= 16 colours per sheet (transparent not counted); alpha is only 0 or 255 (no anti-aliasing)
  - outline continuity: every opaque pixel touching transparency is the outline colour,
    and every frame's silhouette is one connected piece
  - nothing clipped: no opaque pixel on a frame's outer edge; unused cells are empty
  - walk_right == walk_left mirrored, pixel for pixel
  - walk_up is a back view: no eye-white pixels (the face's glint colour) in it
  - type frames: the keyboard row and skin-coloured hands on/above it are present
  - JSON: frameWidth/Height 32, origin, all 7 animations with the right start/end
Office (apps/web/public/game/office/office_{landscape,portrait}.json + .png):
  - 16px tiles; landscape 30x17 (480x272), portrait 17x30 (272x480)
  - JSON fields present; walkable grid shape; every gameplay point on a walkable tile
  - the PNG equals its tile grid rebuilt from the shared office_tiles.png

Usage: python3 tools/art/sprites32/check.py [game_dir]   (default apps/web/public/game)
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

REPO = Path(__file__).resolve().parents[3]
AGENTS = ["milo", "shilo", "rilo", "hilo"]
F = 32
ROWS = [("idle", 2), ("walk_down", 4), ("walk_up", 4), ("walk_left", 4), ("walk_right", 4), ("type", 2), ("talk", 2)]
MAPS = {"landscape": (30, 17), "portrait": (17, 30)}

failures: list[str] = []


def check(ok: bool, msg: str) -> bool:
    if not ok:
        failures.append(msg)
    return ok


def hexrgba(h: str) -> tuple[int, int, int, int]:
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 255)


def pixels(im: Image.Image) -> list[list[tuple[int, int, int, int]]]:
    """RGBA image -> rows of (r, g, b, a) tuples."""
    b, w = im.convert("RGBA").tobytes(), im.width
    flat = [tuple(b[i:i + 4]) for i in range(0, len(b), 4)]
    return [flat[y * w:(y + 1) * w] for y in range(im.height)]  # type: ignore[misc]


def frame_px(grid: list[list[tuple]], idx: int) -> list[list[tuple]]:
    ox, oy = (idx % 4) * F, (idx // 4) * F
    return [grid[oy + y][ox:ox + F] for y in range(F)]


def opaque(p) -> bool:
    return p[3] == 255


def check_sprite(game: Path, agent: str) -> str:
    png, js = game / "sprites" / f"{agent}.png", game / "sprites" / f"{agent}.json"
    if not check(png.exists() and js.exists(), f"{agent}: missing {png.name} or {js.name}"):
        return f"{agent}: MISSING"
    meta = json.loads(js.read_text())
    sheet = Image.open(png).convert("RGBA")
    grid = pixels(sheet)
    check(sheet.size == (4 * F, 7 * F), f"{agent}: sheet is {sheet.size}, want 128x224")
    for k in ("frameWidth", "frameHeight", "origin", "animations", "outline", "skin", "eyeWhite"):
        check(k in meta, f"{agent}.json: missing field {k}")
    check(meta.get("frameWidth") == F and meta.get("frameHeight") == F, f"{agent}.json: frame size not 32x32")
    anims = meta.get("animations", {})

    alphas = {p[3] for row in grid for p in row}
    check(alphas <= {0, 255}, f"{agent}: semi-transparent pixels {sorted(alphas - {0, 255})[:5]}")
    colours = {p for row in grid for p in row if p[3] == 255}
    check(len(colours) <= 16, f"{agent}: {len(colours)} colours > 16")
    outline = hexrgba(meta.get("outline", "#000000"))

    counts = []
    for r, (name, n) in enumerate(ROWS):
        a = anims.get(name)
        if check(a is not None, f"{agent}.json: animation {name} missing"):
            check(a["start"] == r * 4 and a["end"] == r * 4 + n - 1, f"{agent}.json: {name} frames {a['start']}-{a['end']}")
            check("frameRate" in a and "repeat" in a, f"{agent}.json: {name} lacks frameRate/repeat")
        used = 0
        for c in range(4):
            px = frame_px(grid, r * 4 + c)
            filled = [(x, y) for y in range(F) for x in range(F) if opaque(px[y][x])]
            if c >= n:
                check(not filled, f"{agent}: {name} cell {c} should be empty")
                continue
            if not check(bool(filled), f"{agent}: {name}[{c}] is empty"):
                continue
            used += 1
            tag = f"{agent}: {name}[{c}]"
            # nothing clipped at the frame edge
            edge = [(x, y) for x, y in filled if x in (0, F - 1) or y in (0, F - 1)]
            check(not edge, f"{tag} touches the frame edge at {edge[:3]}")
            # outline continuity: border pixels are outline colour
            bad = []
            for x, y in filled:
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = x + dx, y + dy
                    if not (0 <= nx < F and 0 <= ny < F) or not opaque(px[ny][nx]):
                        if px[y][x] != outline:
                            bad.append((x, y))
                        break
            check(not bad, f"{tag}: {len(bad)} silhouette-edge pixels are not outline, e.g. {bad[:3]}")
            # one connected silhouette (8-connectivity)
            seen, stack, fs = {filled[0]}, [filled[0]], set(filled)
            while stack:
                x, y = stack.pop()
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        q = (x + dx, y + dy)
                        if q in fs and q not in seen:
                            seen.add(q); stack.append(q)
            check(len(seen) == len(fs), f"{tag}: {len(fs) - len(seen)} detached pixels")
            if name == "walk_up":  # back view: no eye whites anywhere in the head (rows above the neck)
                ew = hexrgba(meta.get("eyeWhite", "#f4f4f4"))
                check(not any(px[y][x] == ew for x, y in filled if y < 16), f"{tag}: eye pixels in back view")
            if name == "type":
                kt = meta.get("keyboardTopRow", 27)
                row = [px[kt][x] for x in range(F)]
                check(sum(opaque(p) for p in row) >= 16, f"{tag}: keyboard row {kt} not drawn")
        counts.append(f"{name}={used}")
        if name == "walk_right":
            for c in range(4):
                left, right = frame_px(grid, 3 * 4 + c), frame_px(grid, 4 * 4 + c)
                check(all(right[y] == left[y][::-1] for y in range(F)), f"{agent}: walk_right[{c}] != mirrored walk_left[{c}]")
    # hands on the keyboard: face-skin pixels just above/on the keyboard top, both halves, each type frame
    kt = meta.get("keyboardTopRow", 27)
    face_skin = hexrgba(meta.get("skin", "#000000"))
    for c in range(2):
        px = frame_px(grid, 5 * 4 + c)
        lh = [x for x in range(4, 16) for y in (kt - 2, kt - 1, kt) if px[y][x] == face_skin]
        rh = [x for x in range(16, 28) for y in (kt - 2, kt - 1, kt) if px[y][x] == face_skin]
        check(bool(lh) and bool(rh), f"{agent}: type[{c}] hands not both on the keyboard")
    return f"{agent}: {sheet.width}x{sheet.height}, {len(colours)} colours, rows {' '.join(counts)}"


def check_map(game: Path, name: str) -> str:
    js, png, tiles = game / "office" / f"office_{name}.json", game / "office" / f"office_{name}.png", game / "office" / "office_tiles.png"
    if not check(js.exists() and png.exists() and tiles.exists(), f"office {name}: missing files"):
        return f"office {name}: MISSING"
    m = json.loads(js.read_text())
    cols, rows = MAPS[name]
    for k in ("image", "tileSize", "cols", "rows", "width", "height", "fill", "desks", "meeting", "review", "wander", "walkable", "tiles"):
        check(k in m, f"office {name}: missing field {k}")
    check(m["tileSize"] == 16 and m["cols"] == cols and m["rows"] == rows, f"office {name}: grid {m['cols']}x{m['rows']}@{m['tileSize']}")
    check(m["width"] == cols * 16 and m["height"] == rows * 16, f"office {name}: world {m['width']}x{m['height']}")
    im = Image.open(png).convert("RGB")
    check(im.size == (cols * 16, rows * 16), f"office {name}: png {im.size}")
    W = m["walkable"]
    check(len(W) == rows and all(len(r) == cols for r in W), f"office {name}: walkable grid shape")

    def on_floor(label: str, p: dict) -> None:
        c, r = p["x"] // 16, p["y"] // 16
        check(0 <= c < cols and 0 <= r < rows and W[r][c] == 1, f"office {name}: {label} ({p['x']},{p['y']}) not walkable")

    check(sorted(m["desks"]) == sorted(AGENTS), f"office {name}: desks {sorted(m['desks'])}")
    for a, d in m["desks"].items():
        for k in ("seat", "facing", "aisle", "visitorSlots", "cover"):
            check(k in d, f"office {name}: desk {a} missing {k}")
        on_floor(f"{a}.seat", d["seat"]); on_floor(f"{a}.aisle", d["aisle"])
        check(len(d["visitorSlots"]) == 4, f"office {name}: desk {a} needs 4 visitor slots")
        for i, v in enumerate(d["visitorSlots"]):
            on_floor(f"{a}.visitor{i}", v)
    check("center" in m["meeting"] and sorted(m["meeting"].get("seats", {})) == sorted(AGENTS), f"office {name}: meeting needs center + 4 seats")
    for a, p in m["meeting"]["seats"].items():
        on_floor(f"meeting.{a}", p)
    on_floor("review", m["review"])
    for i, p in enumerate(m["wander"]):
        on_floor(f"wander{i}", p)
    # rebuild from the shared tile set
    ts = Image.open(tiles).convert("RGB")
    tc = ts.width // 16
    rebuilt = Image.new("RGB", im.size)
    for r, row in enumerate(m["tiles"]):
        for c, t in enumerate(row):
            rebuilt.paste(ts.crop(((t % tc) * 16, (t // tc) * 16, (t % tc) * 16 + 16, (t // tc) * 16 + 16)), (c * 16, r * 16))
    check(rebuilt.tobytes() == im.tobytes(), f"office {name}: png != tile grid over office_tiles.png")
    ncol = len(im.getcolors(maxcolors=1 << 16) or [])  # report only
    return f"office {name}: {cols}x{rows} tiles = {m['width']}x{m['height']}px, {sum(map(sum, W))} walkable, {ncol} colours, tiles rebuild OK"


def main(argv: list[str]) -> int:
    game = Path(argv[1]) if len(argv) > 1 else REPO / "apps/web/public/game"
    lines = [check_sprite(game, a) for a in AGENTS] + [check_map(game, n) for n in MAPS]
    for line in lines:
        print(line)
    if failures:
        print(f"\nFAIL: {len(failures)} problem(s)")
        for f in failures:
            print(" -", f)
        return 1
    print("\nPASS: all sprite and office checks")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
