#!/usr/bin/env python3
"""Agent HQ office: one 16x16 tile set, two maps (landscape 30x17, portrait 17x30), drawn in code.

Every piece of furniture is a "stamp" drawn pixel by pixel at a tile position. Both maps are
built from the same stamps; the finished maps are then cut into 16x16 tiles, de-duplicated into
ONE shared tile set (office_tiles.png), and each map's JSON stores its grid of tile indices, so
either map can be rebuilt from the tile set alone. No anti-aliasing, no gradients.

Each map JSON also carries the gameplay data the web app reads (world px):
  desks.<agent>: seat (feet when seated), facing, aisle, visitorSlots[4], cover (x, y, w, h)
  meeting: center + seats.<agent>, review (spot by Rilo), wander[], walkable[rows][cols]

Run:  python3 tools/art/sprites32/office.py            (writes apps/web/public/game/office/)
"""
from __future__ import annotations

import json
import sys
from collections import deque
from pathlib import Path

from PIL import Image, ImageDraw

T = 16
REPO = Path(__file__).resolve().parents[3]
OUT_DIR = REPO / "apps/web/public/game/office"
AGENTS = ["milo", "shilo", "rilo", "hilo"]

# Sprite contract (see sprites.py): seated keyboard rows sit 4px above the feet and are 18px wide.
KEYBOARD_ABOVE_FEET = 4
SEAT_IN_TILE = 12  # seated feet y inside the desk's top tile row

C = {
    "void": "#231f2b",  # outside / wall caps (also the surround fill colour)
    "cap": "#3a3344", "capl": "#4f4659",
    "wall": "#d8cfbf", "walll": "#e6dfd2", "base": "#8d7a66",
    "floor": "#b88d63", "floord": "#a67b53", "floorl": "#c79c72",
    "shadow": "#8f6b49",
    "rug": "#4f5d8a", "rugb": "#3c4770", "rugl": "#66759f",
    "desk": "#a8805c", "deskl": "#c39a72", "deskf": "#6f4f37", "deskd": "#553b29",
    "mon": "#2a2d37", "monl": "#454a57",
    "kb": "#c9ced8", "kbk": "#3b3f4a",
    "chair": "#30333f", "chairl": "#484c5b",
    "glass": "#8fc6e0", "glassl": "#cfe9f3", "frame": "#6b5a49",
    "scr": "#121624", "cyan": "#45d4e6", "green": "#6fcf7f", "gold": "#e9b949", "red": "#ea4335",
    "blue": "#4285f4", "yellow": "#fbbc05", "gg": "#34a853", "orange": "#f28c28",
    "purple": "#9b5de5", "purplel": "#c9a3ff", "pole": "#3b3f4a",
    "white": "#f2f2ee", "grey": "#9aa3ad", "greyd": "#5e6670",
    "pot": "#b5653a", "potd": "#8a4a28", "leaf": "#3f8a3a", "leafd": "#2b6428", "leafl": "#6fcf7f",
    "table": "#e4ddcf", "tabled": "#b9ae9a", "tablee": "#8f846f",
    "couch": "#3f6e7a", "couchd": "#2d525c", "couchl": "#5a8d99",
    "book1": "#c2453b", "book2": "#3f7fc2", "book3": "#e0b13c", "book4": "#4c9a5b",
    "rack": "#1d1f26", "rackl": "#3a3d48",
}


def rgb(name: str) -> tuple[int, int, int]:
    h = C[name].lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


class Canvas:
    def __init__(self, cols: int, rows: int) -> None:
        self.cols, self.rows = cols, rows
        self.im = Image.new("RGB", (cols * T, rows * T), rgb("void"))
        self.d = ImageDraw.Draw(self.im)
        self.solid: set[tuple[int, int]] = set()

    def rect(self, x0: int, y0: int, x1: int, y1: int, c: str) -> None:
        """Inclusive pixel rectangle (ImageDraw rectangles are never anti-aliased)."""
        self.d.rectangle([x0, y0, x1, y1], fill=rgb(c))

    def px(self, x: int, y: int, c: str) -> None:
        self.im.putpixel((x, y), rgb(c))

    def disc(self, cx: float, cy: float, r: float, c: str) -> None:
        """Pixel-exact filled circle (no AA): a pixel is in if its centre is inside the radius."""
        for y in range(int(cy - r) - 1, int(cy + r) + 2):
            for x in range(int(cx - r) - 1, int(cx + r) + 2):
                if (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r:
                    self.px(x, y, c)

    def block(self, c0: int, r0: int, w: int, h: int) -> None:
        for r in range(r0, r0 + h):
            for c in range(c0, c0 + w):
                self.solid.add((c, r))


# ---------------------------------------------------------------- structure

def floor_tile(cv: Canvas, c: int, r: int) -> None:
    x, y = c * T, r * T
    cv.rect(x, y, x + 15, y + 15, "floor")
    # planks 4px tall, staggered seams; the pattern repeats every tile so it tiles cleanly
    for i, py in enumerate((3, 7, 11, 15)):
        cv.rect(x, y + py, x + 15, y + py, "floord")
        seam = (5, 13, 9, 1)[i]
        cv.rect(x + seam, y + py - 3, x + seam, y + py - 1, "floord")
    cv.px(x + 2, y + 1, "floorl"); cv.px(x + 10, y + 9, "floorl")


def build_room(cv: Canvas) -> None:
    W, H = cv.cols, cv.rows
    for r in range(3, H - 1):
        for c in range(1, W - 1):
            floor_tile(cv, c, r)
    # back wall: cap row 0, face rows 1-2 with a baseboard
    cv.rect(0, 0, W * T - 1, T - 1, "cap")
    cv.rect(0, T - 3, W * T - 1, T - 1, "capl")
    cv.rect(T, T, (W - 1) * T - 1, 3 * T - 1, "wall")
    cv.rect(T, T, (W - 1) * T - 1, T + 1, "walll")
    cv.rect(T, 3 * T - 3, (W - 1) * T - 1, 3 * T - 1, "base")
    # side walls and front wall seen from above (caps)
    cv.rect(0, 0, T - 1, H * T - 1, "cap")
    cv.rect(T - 2, T, T - 1, H * T - 1, "capl")
    cv.rect((W - 1) * T, 0, W * T - 1, H * T - 1, "cap")
    cv.rect((W - 1) * T, T, (W - 1) * T + 1, H * T - 1, "capl")
    cv.rect(0, (H - 1) * T, W * T - 1, H * T - 1, "cap")
    cv.rect(T, (H - 1) * T, (W - 1) * T - 1, (H - 1) * T + 1, "capl")
    # contact shadow under the back wall
    cv.rect(T, 3 * T, (W - 1) * T - 1, 3 * T, "shadow")
    for r in range(H):
        cv.solid.add((0, r)); cv.solid.add((W - 1, r))
    for c in range(W):
        for r in (0, 1, 2, H - 1):
            cv.solid.add((c, r))


def window(cv: Canvas, c0: int, w: int = 2) -> None:
    x0, x1 = c0 * T + 2, (c0 + w) * T - 3
    cv.rect(x0, T + 3, x1, 3 * T - 6, "frame")
    cv.rect(x0 + 2, T + 5, x1 - 2, 3 * T - 8, "glass")
    for x in range(x0 + 2, x1 - 1, 8):
        cv.rect(x + 1, T + 6, x + 2, T + 7, "glassl")
    mid = (x0 + x1) // 2
    cv.rect(mid, T + 5, mid, 3 * T - 8, "frame")
    cv.rect(x0 - 1, 3 * T - 6, x1 + 1, 3 * T - 5, "walll")  # sill


def screen_wall(cv: Canvas, c0: int, w: int) -> None:
    """Milo's wall of small screens (status boards in agent colours)."""
    x0, x1 = c0 * T + 1, (c0 + w) * T - 2
    cv.rect(x0, T + 1, x1, 3 * T - 4, "scr")
    colours = ["cyan", "green", "gold", "orange", "blue", "purplel"]
    i = 0
    for sy in (T + 3, T + 13):
        for sx in range(x0 + 2, x1 - 9, 12):
            cv.rect(sx, sy, sx + 9, sy + 7, "monl")
            cv.rect(sx + 1, sy + 1, sx + 8, sy + 6, "mon")
            col = colours[i % len(colours)]
            cv.rect(sx + 2, sy + 2, sx + 2 + (3 + i * 2) % 6, sy + 2, col)
            cv.rect(sx + 2, sy + 4, sx + 7 - i % 3, sy + 4, col)
            if i % 2:
                cv.px(sx + 7, sy + 2, "red")
            i += 1


def whiteboard(cv: Canvas, c0: int, w: int = 3) -> None:
    x0, x1 = c0 * T + 2, (c0 + w) * T - 3
    cv.rect(x0, T + 2, x1, 3 * T - 6, "grey")
    cv.rect(x0 + 1, T + 3, x1 - 1, 3 * T - 7, "white")
    # a diff in review: removed/added lines and a box diagram
    cv.rect(x0 + 3, T + 5, x0 + 14, T + 5, "red")
    cv.rect(x0 + 3, T + 8, x0 + 18, T + 8, "gg")
    cv.rect(x0 + 3, T + 11, x0 + 11, T + 11, "gg")
    cv.rect(x0 + 3, T + 14, x0 + 16, T + 14, "orange")
    bx = x1 - 14
    cv.rect(bx, T + 5, bx + 9, T + 5, "blue"); cv.rect(bx, T + 12, bx + 9, T + 12, "blue")
    cv.rect(bx, T + 5, bx, T + 12, "blue"); cv.rect(bx + 9, T + 5, bx + 9, T + 12, "blue")
    cv.rect(bx + 3, T + 8, bx + 6, T + 9, "orange")
    cv.rect(x0 + 4, 3 * T - 6, x1 - 4, 3 * T - 5, "greyd")  # marker tray
    cv.px(x0 + 7, 3 * T - 7, "orange"); cv.px(x0 + 10, 3 * T - 7, "blue")


def bookshelf(cv: Canvas, c0: int, w: int = 3) -> None:
    x0, x1 = c0 * T + 1, (c0 + w) * T - 2
    cv.rect(x0, T, x1, 3 * T - 1, "deskd")
    cv.rect(x0 + 1, T + 1, x1 - 1, 3 * T - 2, "deskf")
    books = ["book1", "book2", "book3", "book4", "white", "book2", "book1"]
    for shelf_y in (T + 3, T + 13, T + 23):
        if shelf_y + 8 > 3 * T - 2:
            break
        k = shelf_y
        for i, x in enumerate(range(x0 + 2, x1 - 2, 3)):
            hgt = 7 - (i * 5 + k) % 3
            cv.rect(x, shelf_y + 8 - hgt, x + 1, shelf_y + 7, books[(i + k) % len(books)])
        cv.rect(x0 + 1, shelf_y + 8, x1 - 1, shelf_y + 9, "deskd")


def coffee_counter(cv: Canvas, c0: int, r0: int) -> None:
    """2x1 counter against the back wall with a coffee machine and mugs."""
    x0, y0 = c0 * T, r0 * T
    cv.rect(x0 + 1, y0, x0 + 30, y0 + 9, "grey")
    cv.rect(x0 + 1, y0, x0 + 30, y0 + 1, "white")
    cv.rect(x0 + 1, y0 + 10, x0 + 30, y0 + 14, "greyd")
    cv.rect(x0 + 1, y0 + 15, x0 + 30, y0 + 15, "shadow")
    cv.rect(x0 + 4, y0 - 10, x0 + 13, y0 + 5, "rack")  # machine rises in front of the wall
    cv.rect(x0 + 5, y0 - 9, x0 + 12, y0 - 7, "rackl")
    cv.px(x0 + 6, y0 - 4, "red"); cv.px(x0 + 8, y0 - 4, "green")
    cv.rect(x0 + 7, y0 + 1, x0 + 10, y0 + 4, "white")
    for mx, col in ((x0 + 18, "orange"), (x0 + 23, "blue")):
        cv.rect(mx, y0 + 2, mx + 3, y0 + 6, col)
        cv.px(mx + 4, y0 + 3, col)
    cv.block(c0, r0, 2, 1)


def plant(cv: Canvas, c: int, r: int, big: bool = False) -> None:
    x, y = c * T, r * T
    cv.rect(x + 4, y + 9, x + 11, y + 15, "pot")
    cv.rect(x + 4, y + 9, x + 11, y + 10, "potd")
    leaves = [(8, 1), (4, 3), (12, 3), (6, 6), (10, 6), (8, 5)]
    if big:
        leaves += [(2, -1), (14, -1), (8, -3)]
    for lx, ly in leaves:
        cv.rect(x + lx - 2, y + ly, x + lx + 1, y + ly + 3, "leaf")
        cv.px(x + lx - 1, y + ly, "leafl")
        cv.px(x + lx + 1, y + ly + 3, "leafd")
    cv.block(c, r, 1, 1)


def floor_lamp(cv: Canvas, c: int, r: int) -> None:
    """Milo's purple lamp: base on tile (c, r), shade glowing above it."""
    x, y = c * T, r * T
    cv.rect(x + 4, y + 12, x + 11, y + 14, "pole")
    cv.rect(x + 7, y - 10, x + 8, y + 12, "pole")
    cv.rect(x + 3, y - 16, x + 12, y - 9, "purple")
    cv.rect(x + 4, y - 16, x + 11, y - 15, "purplel")
    cv.rect(x + 5, y - 9, x + 10, y - 9, "purplel")
    for gx, gy in ((x + 1, y - 6), (x + 14, y - 6), (x + 2, y - 3), (x + 13, y - 3)):
        cv.px(gx, gy, "purplel")
    cv.block(c, r, 1, 1)


def server_rack(cv: Canvas, c: int, r0: int) -> None:
    """Hilo's cloud rack: 1 tile wide, rises 1 tile into the wall row, stands on tile r0."""
    x, y0, y1 = c * T, (r0 - 1) * T + 2, (r0 + 1) * T - 2
    cv.rect(x + 1, y0, x + 14, y1, "rack")
    cv.rect(x + 2, y0 + 1, x + 13, y0 + 2, "rackl")
    leds = ["blue", "red", "yellow", "gg"]
    for i, yy in enumerate(range(y0 + 5, y1 - 2, 4)):
        cv.rect(x + 3, yy, x + 12, yy + 2, "rackl")
        cv.px(x + 4, yy + 1, leds[i % 4]); cv.px(x + 6, yy + 1, leds[(i + 1) % 4])
    cv.rect(x + 1, y1 + 1, x + 14, y1 + 1, "shadow")
    cv.block(c, r0, 1, 1)


def couch(cv: Canvas, c0: int, r0: int, w: int = 4) -> None:
    x0, y0, x1 = c0 * T + 1, r0 * T + 2, (c0 + w) * T - 2
    cv.rect(x0, y0, x1, y0 + 26, "couchd")  # back (we see it from above, facing down)
    cv.rect(x0 + 1, y0 + 1, x1 - 1, y0 + 7, "couch")
    cv.rect(x0 + 1, y0 + 1, x1 - 1, y0 + 1, "couchl")
    cv.rect(x0 + 4, y0 + 9, x1 - 4, y0 + 22, "couch")  # seat cushions
    for x in range(x0 + 4 + 18, x1 - 4, 18):
        cv.rect(x, y0 + 9, x, y0 + 22, "couchd")
    cv.rect(x0, y0 + 8, x0 + 3, y0 + 26, "couch"); cv.rect(x1 - 3, y0 + 8, x1, y0 + 26, "couch")
    cv.rect(x0, y0 + 27, x1, y0 + 28, "shadow")
    cv.block(c0, r0, w, 2)


def rug(cv: Canvas, c0: int, r0: int, w: int, h: int) -> None:
    x0, y0, x1, y1 = c0 * T + 2, r0 * T + 2, (c0 + w) * T - 3, (r0 + h) * T - 3
    cv.rect(x0, y0, x1, y1, "rugb")
    cv.rect(x0 + 2, y0 + 2, x1 - 2, y1 - 2, "rug")
    for x in range(x0 + 4, x1 - 3, 4):
        cv.px(x, y0 + 1, "rugl"); cv.px(x, y1 - 1, "rugl")


def chair(cv: Canvas, cx: int, top: int) -> None:
    """Office chair seen from above-front (its back is behind the agent)."""
    cv.rect(cx - 6, top, cx + 5, top + 9, "chair")
    cv.rect(cx - 5, top + 1, cx + 4, top + 2, "chairl")
    cv.rect(cx - 7, top + 4, cx - 6, top + 9, "chairl"); cv.rect(cx + 5, top + 4, cx + 6, top + 9, "chairl")


def monitor_back(cv: Canvas, x: int, y: int, accent: str, w: int = 12) -> None:
    """Back of a monitor on a desk (it faces the seated agent)."""
    cv.rect(x, y, x + w - 1, y + 8, "mon")
    cv.rect(x + 1, y + 1, x + w - 2, y + 1, "monl")
    cv.px(x + w - 3, y + 6, accent)
    cv.rect(x + w // 2 - 1, y + 9, x + w // 2, y + 10, "monl")
    cv.rect(x + w // 2 - 3, y + 11, x + w // 2 + 2, y + 11, "mon")


def desk(cv: Canvas, c0: int, r0: int, w: int, accent: str, extra=None) -> dict:
    """A w-by-2 tile desk; the agent sits behind it (north), facing the viewer, in the middle."""
    x0, y0, x1 = c0 * T, r0 * T, (c0 + w) * T - 1
    seat_c = c0 + w // 2
    seat_x = seat_c * T + 8
    seat_y = y0 + SEAT_IN_TILE
    chair(cv, seat_x, y0 - 10)
    cv.rect(x0 + 1, y0 + 2, x1 - 1, y0 + 19, "desk")  # top surface
    cv.rect(x0 + 1, y0 + 2, x1 - 1, y0 + 2, "deskl")
    cv.rect(x0 + 1, y0 + 20, x1 - 1, y0 + 28, "deskf")  # front panel
    cv.rect(x0 + 1, y0 + 20, x1 - 1, y0 + 20, "deskd")
    cv.rect(x0 + 3, y0 + 23, x1 - 3, y0 + 23, "deskd")
    cv.rect(x0 + 1, y0 + 29, x1 - 1, y0 + 30, "shadow")
    # keyboard where the seated sprite's own keyboard lands (identical pixels, so nothing pops)
    ky = seat_y - KEYBOARD_ABOVE_FEET
    cv.rect(seat_x - 9, ky, seat_x + 8, ky + 1, "kb")
    for x in range(seat_x - 8, seat_x + 8, 2):
        cv.px(x, ky, "kbk")
    # monitors left and right of the agent's face
    monitor_back(cv, seat_x - 22, y0 - 4, accent)
    monitor_back(cv, seat_x + 10, y0 - 4, accent)
    if extra:
        extra(cv, x0, y0, x1)
    cv.block(c0, r0, w, 2)
    cv.solid.discard((seat_c, r0))  # the seat itself: reachable only from the aisle above it
    return {
        "seat": {"x": seat_x, "y": seat_y},
        "seatTile": [seat_c, r0],
        "aisle": {"x": seat_x, "y": (r0 - 1) * T + 8},
        # desk front from just under the keyboard: redrawn above the seated agent
        "cover": [x0, ky + 2, w * T, (r0 + 2) * T - (ky + 2)],
    }


def milo_extra(cv: Canvas, x0: int, y0: int, x1: int) -> None:
    # coffee mug + headset stand + gold crown sticker on the desk
    cv.rect(x0 + 5, y0 + 10, x0 + 8, y0 + 14, "white"); cv.px(x0 + 9, y0 + 11, "white")
    cv.rect(x1 - 8, y0 + 9, x1 - 5, y0 + 15, "monl")
    cv.px(x1 - 7, y0 + 7, "gold"); cv.px(x1 - 5, y0 + 7, "gold"); cv.rect(x1 - 7, y0 + 8, x1 - 5, y0 + 8, "gold")


def milo_return(cv: Canvas, c: int, r0: int) -> None:
    """The short leg of Milo's corner (L-shaped) desk, with a laptop: 1 tile wide, 3 tall."""
    x0, y0, x1, y1 = c * T, r0 * T, c * T + T - 1, (r0 + 3) * T - 1
    cv.rect(x0, y0 + 2, x1 - 1, y1 - 4, "desk")
    cv.rect(x0, y0 + 2, x1 - 1, y0 + 2, "deskl")
    cv.rect(x1 - 3, y0 + 3, x1 - 1, y1 - 4, "deskf")
    cv.rect(x0, y1 - 5, x1 - 1, y1 - 3, "deskf")
    cv.rect(x0, y1 - 2, x1 - 1, y1 - 1, "shadow")
    cv.rect(x0 + 2, y0 + 14, x0 + 11, y0 + 22, "monl")  # open laptop
    cv.rect(x0 + 3, y0 + 15, x0 + 10, y0 + 18, "scr")
    cv.rect(x0 + 4, y0 + 16, x0 + 8, y0 + 16, "cyan")
    cv.block(c, r0, 1, 3)


def plant_extra(cv: Canvas, x0: int, y0: int, x1: int) -> None:
    # Shilo: a little succulent and a notebook
    cv.rect(x0 + 4, y0 + 10, x0 + 8, y0 + 14, "pot")
    cv.rect(x0 + 3, y0 + 6, x0 + 9, y0 + 9, "leaf"); cv.px(x0 + 6, y0 + 5, "leafl")
    cv.rect(x1 - 11, y0 + 9, x1 - 4, y0 + 15, "white"); cv.rect(x1 - 11, y0 + 9, x1 - 10, y0 + 15, "green")


def rilo_extra(cv: Canvas, x0: int, y0: int, x1: int) -> None:
    # Rilo: the it@ mug and a stack of printouts to review
    cv.rect(x0 + 4, y0 + 10, x0 + 7, y0 + 14, "white"); cv.px(x0 + 8, y0 + 11, "white"); cv.px(x0 + 5, y0 + 12, "orange")
    cv.rect(x1 - 11, y0 + 8, x1 - 4, y0 + 15, "white"); cv.rect(x1 - 10, y0 + 10, x1 - 6, y0 + 10, "grey")
    cv.rect(x1 - 10, y0 + 12, x1 - 5, y0 + 12, "grey")


def hilo_extra(cv: Canvas, x0: int, y0: int, x1: int) -> None:
    # Hilo: four sticky notes in Google colours and a tablet
    for i, col in enumerate(("blue", "red", "yellow", "gg")):
        cv.rect(x0 + 3 + i * 3, y0 + 10, x0 + 4 + i * 3, y0 + 11, col)
    cv.rect(x1 - 11, y0 + 9, x1 - 4, y0 + 15, "rack"); cv.rect(x1 - 10, y0 + 10, x1 - 5, y0 + 14, "blue")


def meeting_table(cv: Canvas, c0: int, r0: int) -> dict:
    """Round table on a 3x3 tile block with a stool on each side; returns centre + the 4 seats."""
    cx, cy = c0 * T + 24, r0 * T + 24
    cv.disc(cx, cy + 3, 20, "shadow")
    cv.disc(cx, cy, 20, "tablee")
    cv.disc(cx, cy - 1, 19, "tabled")
    cv.disc(cx, cy - 2, 18, "table")
    cv.rect(cx - 7, cy - 6, cx + 2, cy - 1, "monl")  # laptop
    cv.rect(cx - 6, cy - 5, cx + 1, cy - 3, "scr")
    cv.rect(cx - 5, cy - 4, cx - 1, cy - 4, "cyan")
    cv.rect(cx + 5, cy + 2, cx + 11, cy + 8, "white")  # papers
    cv.rect(cx + 6, cy + 4, cx + 10, cy + 4, "grey")
    cv.rect(cx - 10, cy + 5, cx - 7, cy + 8, "orange")  # mug
    cv.block(c0, r0, 3, 3)
    seats = {
        "milo": {"x": cx, "y": (r0 - 1) * T + 8},  # north
        "shilo": {"x": (c0 + 3) * T + 8, "y": cy},  # east
        "rilo": {"x": cx, "y": (r0 + 3) * T + 8},  # south
        "hilo": {"x": (c0 - 1) * T + 8, "y": cy},  # west
    }
    for p in seats.values():  # stools under each seat
        cv.disc(p["x"], p["y"] + 2, 4.5, "chair")
        cv.disc(p["x"], p["y"] + 1, 3.5, "chairl")
    return {"center": {"x": cx, "y": cy}, "seats": seats}


# ---------------------------------------------------------------- the two maps

def centre(c: int, r: int) -> dict:
    return {"x": c * T + 8, "y": r * T + 8}


def landscape() -> tuple[Canvas, dict]:
    cv = Canvas(30, 17)
    build_room(cv)
    screen_wall(cv, 1, 6)
    window(cv, 8); window(cv, 12, 3); window(cv, 17, 2)
    bookshelf(cv, 20, 2)
    whiteboard(cv, 25, 3)
    rug(cv, 11, 6, 7, 6)
    desks = {
        "milo": desk(cv, 2, 4, 3, "gold", milo_extra),
        "rilo": desk(cv, 22, 4, 3, "orange", rilo_extra),
        "shilo": desk(cv, 3, 11, 3, "green", plant_extra),
        "hilo": desk(cv, 22, 11, 3, "blue", hilo_extra),
    }
    milo_return(cv, 5, 4)
    floor_lamp(cv, 1, 4)
    meeting = meeting_table(cv, 13, 7)
    coffee_counter(cv, 10, 3)
    server_rack(cv, 27, 11)
    couch(cv, 12, 14, 4)
    for c, r, big in ((1, 15, True), (7, 11, False), (28, 3, False), (17, 15, False), (20, 11, True), (28, 15, True)):
        plant(cv, c, r, big)
    review = centre(26, 4)
    visitors = {
        "milo": [centre(3, 6), centre(2, 6), centre(4, 6), centre(6, 5)],
        "rilo": [review, centre(22, 6), centre(23, 6), centre(24, 6)],
        "shilo": [centre(3, 13), centre(4, 13), centre(5, 13), centre(6, 12)],
        "hilo": [centre(22, 13), centre(23, 13), centre(24, 13), centre(21, 12)],
    }
    wander = [centre(11, 4), centre(9, 4), centre(15, 4), centre(18, 4), centre(20, 6),
              centre(8, 8), centre(19, 9), centre(10, 13), centre(17, 13), centre(26, 8), centre(3, 9), centre(25, 15)]
    return cv, {"desks": desks, "visitors": visitors, "meeting": meeting, "review": review, "wander": wander}


def portrait() -> tuple[Canvas, dict]:
    cv = Canvas(17, 30)
    build_room(cv)
    screen_wall(cv, 1, 6)
    bookshelf(cv, 8, 2)
    window(cv, 10, 2)
    whiteboard(cv, 13, 3)
    desks = {
        "milo": desk(cv, 2, 4, 3, "gold", milo_extra),
        "rilo": desk(cv, 11, 4, 3, "orange", rilo_extra),
        "shilo": desk(cv, 2, 21, 3, "green", plant_extra),
        "hilo": desk(cv, 11, 21, 3, "blue", hilo_extra),
    }
    milo_return(cv, 5, 4)
    floor_lamp(cv, 1, 4)
    rug(cv, 5, 10, 7, 7)
    meeting = meeting_table(cv, 7, 12)
    coffee_counter(cv, 1, 15)
    server_rack(cv, 15, 21)
    couch(cv, 6, 26, 5)
    for c, r, big in ((15, 9, False), (1, 26, True), (15, 27, True), (1, 18, False), (8, 21, False), (15, 15, True)):
        plant(cv, c, r, big)
    review = centre(15, 4)
    visitors = {
        "milo": [centre(3, 6), centre(2, 6), centre(4, 6), centre(6, 5)],
        "rilo": [review, centre(11, 6), centre(12, 6), centre(13, 6)],
        "shilo": [centre(3, 23), centre(2, 23), centre(4, 23), centre(5, 22)],
        "hilo": [centre(12, 23), centre(11, 23), centre(13, 23), centre(10, 22)],
    }
    wander = [centre(8, 4), centre(9, 6), centre(14, 8), centre(3, 9), centre(12, 10), centre(3, 13),
              centre(13, 17), centre(4, 18), centre(8, 19), centre(13, 25), centre(4, 25), centre(8, 24)]
    return cv, {"desks": desks, "visitors": visitors, "meeting": meeting, "review": review, "wander": wander}


# ---------------------------------------------------------------- output

def walkable_grid(cv: Canvas) -> list[list[int]]:
    return [[0 if (c, r) in cv.solid else 1 for c in range(cv.cols)] for r in range(cv.rows)]


def tile_of(p: dict) -> tuple[int, int]:
    return p["x"] // T, p["y"] // T


def validate(name: str, grid: list[list[int]], data: dict) -> None:
    pts: list[tuple[str, dict]] = []
    for a, d in data["desks"].items():
        pts += [(f"{a}.seat", d["seat"]), (f"{a}.aisle", d["aisle"])]
        pts += [(f"{a}.visitor{i}", p) for i, p in enumerate(data["visitors"][a])]
        assert len({tile_of(p) for p in data["visitors"][a]}) == 4, f"{name}: {a} visitor slots overlap"
    pts += [(f"meeting.{a}", p) for a, p in data["meeting"]["seats"].items()]
    pts += [("review", data["review"])] + [(f"wander{i}", p) for i, p in enumerate(data["wander"])]
    for label, p in pts:
        c, r = tile_of(p)
        assert grid[r][c] == 1, f"{name}: {label} at tile {c},{r} is not walkable"
    # every walkable tile reachable from Milo's aisle (one connected floor)
    start = tile_of(data["desks"]["milo"]["aisle"])
    seen = {start}
    q = deque([start])
    while q:
        c, r = q.popleft()
        for dc, dr in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            n = (c + dc, r + dr)
            if 0 <= n[1] < len(grid) and 0 <= n[0] < len(grid[0]) and grid[n[1]][n[0]] == 1 and n not in seen:
                seen.add(n); q.append(n)
    total = sum(map(sum, grid))
    assert len(seen) == total, f"{name}: {total - len(seen)} walkable tiles are cut off"


def slice_tiles(im: Image.Image, tiles: list[bytes], index: dict[bytes, int]) -> list[list[int]]:
    grid = []
    for r in range(im.height // T):
        row = []
        for c in range(im.width // T):
            b = im.crop((c * T, r * T, c * T + T, r * T + T)).tobytes()
            if b not in index:
                index[b] = len(tiles)
                tiles.append(b)
            row.append(index[b])
        grid.append(row)
    return grid


def main(argv: list[str]) -> int:
    out = Path(argv[1]) if len(argv) > 1 else OUT_DIR
    out.mkdir(parents=True, exist_ok=True)
    tiles: list[bytes] = []
    index: dict[bytes, int] = {}
    built = {}
    for name, fn in (("landscape", landscape), ("portrait", portrait)):
        cv, data = fn()
        grid = walkable_grid(cv)
        validate(name, grid, data)
        built[name] = (cv, data, grid, slice_tiles(cv.im, tiles, index))

    cols = 16
    rows = (len(tiles) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * T, rows * T), rgb("void"))
    for i, b in enumerate(tiles):
        sheet.paste(Image.frombytes("RGB", (T, T), b), ((i % cols) * T, (i // cols) * T))
    sheet.save(out / "office_tiles.png", optimize=True)

    for name, (cv, data, grid, tgrid) in built.items():
        # prove the map is exactly its tile grid over the shared tile set
        rebuilt = Image.new("RGB", cv.im.size)
        for r, row in enumerate(tgrid):
            for c, t in enumerate(row):
                rebuilt.paste(sheet.crop(((t % cols) * T, (t // cols) * T, (t % cols) * T + T, (t // cols) * T + T)), (c * T, r * T))
        assert rebuilt.tobytes() == cv.im.tobytes(), f"{name}: tile grid does not rebuild the map"
        cv.im.save(out / f"office_{name}.png", optimize=True)
        desks = {
            a: {
                "seat": d["seat"], "facing": "front", "aisle": d["aisle"],
                "visitorSlots": data["visitors"][a], "cover": d["cover"],
            }
            for a, d in ((a, data["desks"][a]) for a in AGENTS)
        }
        meta = {
            "orientation": name,
            "image": f"office_{name}.png",
            "tileset": "office_tiles.png",
            "tileSize": T,
            "cols": cv.cols,
            "rows": cv.rows,
            "width": cv.cols * T,
            "height": cv.rows * T,
            "fill": C["void"],
            "anchor": "points are sprite foot positions in world px (sprite origin at the feet)",
            "desks": desks,
            "meeting": {"center": data["meeting"]["center"], "seats": {a: data["meeting"]["seats"][a] for a in AGENTS}},
            "review": data["review"],
            "wander": data["wander"],
            "walkable": grid,
            "tiles": tgrid,
            "generator": "tools/art/sprites32/office.py",
        }
        (out / f"office_{name}.json").write_text(json.dumps(meta, separators=(",", ":")) + "\n")
        print(f"{name}: {cv.cols}x{cv.rows} tiles = {cv.cols * T}x{cv.rows * T}px, "
              f"{sum(map(sum, grid))} walkable tiles -> {out / ('office_' + name + '.png')}")
    print(f"tile set: {len(tiles)} unique 16x16 tiles shared by both maps -> {out / 'office_tiles.png'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
