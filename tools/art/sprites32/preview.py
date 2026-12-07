#!/usr/bin/env python3
"""Review previews for the 32x32 sprites and the 16px office maps.

Reads the generated art (default apps/web/public/game) and writes, at 4x nearest-neighbour:
  <agent>_preview.png        full sheet on a checker background, one row per animation, labelled
                             by row only through layout (no text is drawn into the game art itself)
  <agent>_walk.gif           walk_down, walk_left, walk_up, walk_right, then type and talk
  office_landscape_preview.png / office_portrait_preview.png

Usage: python3 tools/art/sprites32/preview.py [OUT_DIR] [GAME_DIR]
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
AGENTS = ("milo", "shilo", "rilo", "hilo")
SCALE = 4
GIF_ORDER = ("walk_down", "walk_left", "walk_up", "walk_right", "type", "talk", "idle")


def checker(w: int, h: int, cell: int = 8) -> Image.Image:
    img = Image.new("RGBA", (w, h), (58, 52, 66, 255))
    dark = Image.new("RGBA", (cell, cell), (46, 41, 53, 255))
    for y in range(0, h, cell):
        for x in range((y // cell) % 2 * cell, w, cell * 2):
            img.paste(dark, (x, y))
    return img


def up(img: Image.Image, k: int = SCALE) -> Image.Image:
    return img.resize((img.width * k, img.height * k), Image.Resampling.NEAREST)


def frames(sheet: Image.Image, meta: dict) -> list[Image.Image]:
    fw, fh, cols = meta["frameWidth"], meta["frameHeight"], meta["columns"]
    return [sheet.crop(((i % cols) * fw, (i // cols) * fh, (i % cols + 1) * fw, (i // cols + 1) * fh)) for i in range(meta["frameCount"])]


def sprite_previews(game: Path, out: Path, agent: str) -> list[Path]:
    meta = json.loads((game / "sprites" / f"{agent}.json").read_text())
    sheet = Image.open(game / "sprites" / meta["image"]).convert("RGBA")
    bg = checker(sheet.width, sheet.height)
    bg.alpha_composite(sheet)
    p1 = out / f"{agent}_preview.png"
    up(bg).save(p1)

    fr = frames(sheet, meta)
    gif: list[Image.Image] = []
    durations: list[int] = []
    for name in GIF_ORDER:
        a = meta["animations"][name]
        idx = list(range(a["start"], a["end"] + 1)) if "start" in a else a["frames"]
        loops = 2 if len(idx) >= 4 else 3
        for _ in range(loops):
            for i in idx:
                f = Image.new("RGBA", (40, 40), (58, 52, 66, 255))
                f.alpha_composite(fr[i], (4, 4))
                gif.append(up(f).convert("P", palette=Image.Palette.ADAPTIVE, colors=64))
                durations.append(int(1000 / a["frameRate"]))
    p2 = out / f"{agent}_walk.gif"
    gif[0].save(p2, save_all=True, append_images=gif[1:], duration=durations, loop=0, disposal=2)
    return [p1, p2]


def office_previews(game: Path, out: Path) -> list[Path]:
    paths = []
    for o in ("landscape", "portrait"):
        meta = json.loads((game / "office" / f"office_{o}.json").read_text())
        img = Image.open(game / "office" / meta["image"]).convert("RGBA")
        p = out / f"office_{o}_preview.png"
        up(img).save(p)
        paths.append(p)
    return paths


def main(argv: list[str]) -> int:
    out = Path(argv[1]) if len(argv) > 1 else Path.home() / "HQ/art/game/v3"
    game = Path(argv[2]) if len(argv) > 2 else ROOT / "apps/web/public/game"
    out.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for a in AGENTS:
        written += sprite_previews(game, out, a)
    written += office_previews(game, out)
    for p in written:
        with Image.open(p) as im:
            print(f"wrote {p} {im.size[0]}x{im.size[1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
