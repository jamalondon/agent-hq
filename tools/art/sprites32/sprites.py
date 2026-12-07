#!/usr/bin/env python3
"""Agent HQ character sprites, drawn pixel by pixel in code (no image model).

One template (front / back / side / seated) is shared by all four agents; each agent adds
its own palette and features. Every frame is 32x32, flat colours, 1px dark outline added
automatically around the silhouette, nothing touches the frame edge.

Sheet: 4 columns x 7 rows of 32x32 cells. Rows (frames used):
  0 idle(2)  1 walk_down(4)  2 walk_up(4)  3 walk_left(4)  4 walk_right(4, mirror of left)
  5 type(2, seated, hands on keyboard)  6 talk(2)

Run:  python3 tools/art/sprites32/sprites.py            (writes apps/web/public/game/sprites/)
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

FRAME = 32
COLS = 4
ROWS = [  # (animation name, frame count, frameRate, repeat)
    ("idle", 2, 2, -1),
    ("walk_down", 4, 8, -1),
    ("walk_up", 4, 8, -1),
    ("walk_left", 4, 8, -1),
    ("walk_right", 4, 8, -1),
    ("type", 2, 4, -1),
    ("talk", 2, 3, -1),
]
AGENTS = ["milo", "shilo", "rilo", "hilo"]

# Feet: the lowest art row is the outline under the shoes at y=30, so the foot point is the
# bottom edge of row 30. Origin y = 31/32 puts that point on the sprite's world position.
FOOT_ROW = 30
ORIGIN = {"x": 0.5, "y": (FOOT_ROW + 1) / FRAME}
# Seated (type) frames: keyboard top row inside the frame. The office generator uses this to
# place the sprite so the keyboard lands on the desk surface.
KEYBOARD_TOP = 27
SEATED_DY = 4  # head/torso are drawn this many px lower when seated

REPO = Path(__file__).resolve().parents[3]
OUT_DIR = REPO / "apps/web/public/game/sprites"


def hexrgb(h: str) -> tuple[int, int, int, int]:
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 255)


class Frame:
    """32x32 grid of palette keys (None = transparent)."""

    def __init__(self) -> None:
        self.p: list[list[str | None]] = [[None] * FRAME for _ in range(FRAME)]

    def px(self, x: int, y: int, c: str | None) -> None:
        if 0 <= x < FRAME and 0 <= y < FRAME:
            self.p[y][x] = c

    def get(self, x: int, y: int) -> str | None:
        if 0 <= x < FRAME and 0 <= y < FRAME:
            return self.p[y][x]
        return None

    def rect(self, x0: int, y0: int, x1: int, y1: int, c: str | None) -> None:
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                self.px(x, y, c)

    def recolor(self, x0: int, y0: int, x1: int, y1: int, src: set[str], c: str) -> None:
        """Repaint only pixels already painted with one of `src` (e.g. a stripe across clothing)."""
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                if self.get(x, y) in src:
                    self.px(x, y, c)

    def mirrored(self) -> "Frame":
        f = Frame()
        for y in range(FRAME):
            f.p[y] = list(reversed(self.p[y]))
        return f

    def outlined(self) -> "Frame":
        """Add a 1px outline ('O') on every empty pixel 4-adjacent to the silhouette."""
        f = Frame()
        f.p = [row[:] for row in self.p]
        for y in range(FRAME):
            for x in range(FRAME):
                if self.p[y][x] is not None:
                    continue
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    if self.get(x + dx, y + dy) is not None:
                        f.p[y][x] = "O"
                        break
        return f


# ---------------------------------------------------------------- shared body template
# Front view is symmetric about the line between x=15 and x=16 (columns a and 31-a pair up).

def head_shape(f: Frame, dy: int, c: str) -> None:
    f.rect(9, 3 + dy, 22, 14 + dy, c)
    f.rect(10, 15 + dy, 21, 15 + dy, c)
    for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4), (9, 14), (22, 14)):
        f.px(x, y + dy, None)


def face_front(f: Frame, dy: int, a: dict, mouth_open: bool = False) -> None:
    head_shape(f, dy, "sk")
    f.px(8, 10 + dy, "sk"); f.px(8, 11 + dy, "sk")  # ears
    f.px(23, 10 + dy, "sk"); f.px(23, 11 + dy, "sk")
    for x in (11, 19):  # 2x2 eyes with a glint
        f.rect(x, 10 + dy, x + 1, 11 + dy, "O")
        f.px(x + 1, 10 + dy, "ew")
    if mouth_open:
        f.rect(15, 13 + dy, 16, 14 + dy, "O")
    else:
        f.rect(15, 13 + dy, 16, 13 + dy, "sks")
    f.px(15, 15 + dy, "sks"); f.px(16, 15 + dy, "sks")  # chin shadow


def face_back(f: Frame, dy: int) -> None:
    head_shape(f, dy, "hr")
    f.px(8, 10 + dy, "sk"); f.px(8, 11 + dy, "sk")
    f.px(23, 10 + dy, "sk"); f.px(23, 11 + dy, "sk")
    f.rect(13, 15 + dy, 18, 15 + dy, "sks")  # nape of the neck


def face_side(f: Frame, dy: int, mouth_open: bool = False) -> None:
    """Facing left."""
    head_shape(f, dy, "sk")
    f.px(8, 11 + dy, "sk")  # nose
    f.px(11, 10 + dy, "O"); f.px(11, 11 + dy, "O")  # eye
    if mouth_open:
        f.rect(9, 13 + dy, 10, 14 + dy, "O")
    else:
        f.px(10, 13 + dy, "sks")
    f.px(17, 10 + dy, "sks"); f.px(17, 11 + dy, "sks")  # ear detail
    f.px(22, 14 + dy, None)


def torso_front(f: Frame, dy: int, a: dict, bottom: int = 24) -> None:
    f.rect(10, 16 + dy, 21, bottom, "top")
    f.rect(21, 17 + dy, 21, bottom, "tops")  # right-side shade


def torso_side(f: Frame, dy: int, a: dict) -> None:
    f.rect(11, 16 + dy, 20, 24, "top")
    f.rect(20, 17 + dy, 20, 24, "tops")


def arms_front(f: Frame, dy: int, a: dict, sl: int, sr: int, view: str) -> dict:
    """Arms hanging at the sides; sl/sr shift each hand up (-) or down (+) for the swing."""
    kl, kr = a["arms_back"] if view == "back" else a["arms_front"]
    f.rect(8, 17 + dy, 9, 22 + dy + sl, kl)
    f.rect(22, 17 + dy, 23, 22 + dy + sr, kr)
    f.rect(8, 23 + dy + sl, 9, 24 + dy + sl, "sk")
    f.rect(22, 23 + dy + sr, 23, 24 + dy + sr, "sk")
    return {"handL": (8, 23 + dy + sl), "handR": (22, 23 + dy + sr), "armR": kr, "armL": kl}


def legs_front(f: Frame, lift_l: int, lift_r: int) -> None:
    for x0, lift in ((11, lift_l), (17, lift_r)):
        f.rect(x0, 25, x0 + 3, 27 - lift, "pt")
        shoe_x0 = x0 - 1 if x0 == 11 else x0
        f.rect(shoe_x0, 28 - lift, shoe_x0 + 4, 29 - lift, "sh")
        f.rect(shoe_x0, 29 - lift, shoe_x0 + 4, 29 - lift, "sole")
    f.rect(15, 25, 16, 25, "pt")  # crotch joins the legs


def legs_side(f: Frame, phase: int) -> None:
    """phase 0/2 = stride (legs apart), 1/3 = passing (legs together, one lifted)."""
    if phase in (0, 2):
        near, far = ("pt", "pts") if phase == 0 else ("pts", "pt")
        f.rect(16, 25, 19, 27, far)  # back leg
        f.rect(15, 28, 19, 29, "sh"); f.rect(15, 29, 19, 29, "sole")
        f.rect(11, 25, 14, 27, near)  # front leg
        f.rect(9, 28, 13, 29, "sh"); f.rect(9, 29, 13, 29, "sole")
        f.rect(13, 24, 17, 25, "pt")
    else:
        f.rect(13, 25, 18, 26, "pt")
        f.rect(16, 27, 18, 27, "pts")
        f.rect(13, 27, 15, 27, "pt")
        f.rect(12, 28, 17, 29, "sh"); f.rect(12, 29, 17, 29, "sole")
        if phase == 3:
            f.rect(13, 27, 18, 27, "pt")


def arm_side(f: Frame, dy: int, a: dict, swing: str) -> dict:
    k = a["arm_side"]
    if k == "top":  # same colour as the torso would vanish; the near arm is in shade
        k = "tops"
    if swing == "fwd":
        f.rect(14, 17 + dy, 16, 19 + dy, k)
        f.rect(12, 20 + dy, 14, 21 + dy, k)
        f.rect(11, 22 + dy, 12, 23 + dy, "sk")
        return {"handR": (11, 22 + dy), "armR": k}
    if swing == "back":
        f.rect(15, 17 + dy, 17, 19 + dy, k)
        f.rect(17, 20 + dy, 19, 21 + dy, k)
        f.rect(19, 22 + dy, 20, 23 + dy, "sk")
        return {"handR": (19, 22 + dy), "armR": k}
    f.rect(14, 17 + dy, 16, 22 + dy, k)
    f.rect(14, 23 + dy, 15, 24 + dy, "sk")
    return {"handR": (14, 23 + dy), "armR": k}


# ---------------------------------------------------------------- per-agent looks

PALETTES = {
    "milo": {
        "ew": "#f4f4f4", "O": "#120d12", "sk": "#6b4430", "sks": "#4b2d1f", "hr": "#17141a",
        "top": "#263a6b", "tops": "#192749", "zip": "#a9b4c6", "gold": "#e9b949", "golds": "#a8791f",
        "cyan": "#45d4e6", "hs": "#3b3f4a", "hsl": "#6a7180", "sh": "#2a2a30", "sole": "#6a7180",
        "pt": "#192749", "pts": "#120d12", "kb": "#c9ced8", "kbk": "#3b3f4a",
    },
    "shilo": {
        "ew": "#f4f4f4", "O": "#13100f", "sk": "#a86b45", "sks": "#7a492b", "hr": "#2b1d15",
        "cap": "#2f6fd6", "caps": "#1f4f9e", "top": "#3f8a3a", "tops": "#2b6428", "tee": "#f2f2f0",
        "gold": "#e9b949", "pt": "#3b4458", "pts": "#262c3a", "sh": "#b9bdc6", "sole": "#f2f2f0",
        "kb": "#b9bdc6", "kbk": "#262c3a",
    },
    "rilo": {
        "ew": "#f4f4f4", "O": "#121214", "sk": "#ecbd92", "sks": "#c3906b", "hr": "#3a2a20",
        "top": "#3c3c42", "tops": "#2a2a2e", "or": "#f28c28", "ors": "#b9601a", "lens": "#dfe9ee",
        "hp": "#1f1f23", "hph": "#5a5a62", "mug": "#f4f4f4", "pt": "#2a2a2e", "pts": "#1f1f23",
        "sh": "#1f1f23", "sole": "#f28c28", "kb": "#c9ced8", "kbk": "#5a5a62",
    },
    "hilo": {
        "ew": "#f4f4f4", "O": "#13131a", "sk": "#f1c6a0", "sks": "#cf9a73", "hr": "#7b4a2b", "hrs": "#53321c",
        "top": "#4285f4", "tops": "#2f64c4", "rd": "#ea4335", "gn": "#34a853", "yl": "#fbbc05",
        "wh": "#f4f4f4", "nv": "#1f2f6b", "pt": "#2d3140", "pts": "#1f2230", "sh": "#f4f4f4",
        "sole": "#fbbc05", "kb": "#c9ced8", "kbk": "#2d3140",
    },
}

ARMS = {
    "milo": {"arms_front": ("top", "top"), "arms_back": ("top", "top"), "arm_side": "top"},
    "shilo": {"arms_front": ("top", "top"), "arms_back": ("top", "top"), "arm_side": "top"},
    "rilo": {"arms_front": ("top", "top"), "arms_back": ("top", "top"), "arm_side": "top"},
    # Hilo's jacket: blue body, red left sleeve (viewer's right from the front, left from behind).
    "hilo": {"arms_front": ("top", "rd"), "arms_back": ("rd", "top"), "arm_side": "rd"},
}


# ---- Milo: neat cornrows, short groomed beard, navy zip-up + gold crown pin, headset + mic, watch

def milo_head(f: Frame, view: str, dy: int) -> None:
    if view == "front":
        f.rect(9, 3 + dy, 22, 6 + dy, "hr")
        f.rect(9, 7 + dy, 10, 8 + dy, "hr"); f.rect(21, 7 + dy, 22, 8 + dy, "hr")
        for x in (11, 14, 17, 20):  # cornrow partings, front to back
            f.rect(x, 4 + dy, x, 6 + dy, "sks")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        # short groomed beard framing the mouth
        f.rect(10, 11 + dy, 10, 14 + dy, "hr"); f.rect(21, 11 + dy, 21, 14 + dy, "hr")
        f.rect(11, 13 + dy, 20, 14 + dy, "hr"); f.rect(11, 15 + dy, 20, 15 + dy, "hr")
        f.rect(13, 12 + dy, 18, 12 + dy, "hr")
        f.rect(14, 13 + dy, 17, 13 + dy, "sks")
        # headset: band over the head, ear cups, boom mic to the mouth
        f.rect(11, 3 + dy, 20, 3 + dy, "hs")
        f.rect(7, 8 + dy, 9, 12 + dy, "hs"); f.px(8, 9 + dy, "hsl")
        f.rect(22, 8 + dy, 24, 12 + dy, "hs"); f.px(23, 9 + dy, "hsl")
        f.px(22, 13 + dy, "hs"); f.rect(19, 14 + dy, 21, 14 + dy, "hs"); f.px(18, 14 + dy, "hsl")
    elif view == "back":
        for x in (11, 14, 17, 20):
            f.rect(x, 4 + dy, x, 13 + dy, "sks")
        f.rect(11, 3 + dy, 20, 3 + dy, "hs")
        f.rect(7, 8 + dy, 9, 12 + dy, "hs"); f.rect(22, 8 + dy, 24, 12 + dy, "hs")
    else:  # side, facing left
        f.rect(9, 3 + dy, 22, 6 + dy, "hr")
        f.rect(16, 7 + dy, 22, 13 + dy, "hr"); f.rect(19, 14 + dy, 21, 14 + dy, "hr")
        f.rect(9, 7 + dy, 9, 7 + dy, "hr")
        for y in (4, 6):
            f.rect(11, y + dy, 21, y + dy, "sks")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        f.rect(12, 13 + dy, 15, 14 + dy, "hr"); f.rect(11, 15 + dy, 15, 15 + dy, "hr")  # jaw beard
        f.rect(15, 11 + dy, 15, 12 + dy, "hr")  # sideburn
        f.px(10, 12 + dy, "hr")  # moustache
        f.rect(12, 3 + dy, 19, 3 + dy, "hs")
        f.rect(15, 8 + dy, 18, 12 + dy, "hs"); f.px(16, 9 + dy, "hsl")
        f.rect(11, 13 + dy, 14, 13 + dy, "hs"); f.px(10, 13 + dy, "hsl")


def milo_torso(f: Frame, view: str, dy: int, pose: dict) -> None:
    if view in ("front", "seated"):
        f.rect(13, 16 + dy, 18, 16 + dy, "tops")  # stand-up collar
        f.rect(15, 16 + dy, 15, 24, "zip")
        f.px(18, 18 + dy, "gold"); f.px(20, 18 + dy, "gold"); f.rect(18, 19 + dy, 20, 19 + dy, "gold")
        f.px(19, 19 + dy, "golds")
        f.rect(10, 24, 21, 24, "tops")  # waistband
    elif view == "back":
        f.rect(12, 16 + dy, 19, 16 + dy, "tops")
        f.rect(10, 24, 21, 24, "tops")
    else:
        f.rect(11, 17 + dy, 11, 24, "zip")
        f.px(13, 18 + dy, "gold"); f.px(14, 18 + dy, "gold")
        f.rect(11, 24, 20, 24, "tops")
    if "handR" in pose and view != "back":  # smartwatch on the left wrist (viewer's right)
        x, y = pose["handR"]
        f.px(x, y - 1, "cyan"); f.px(x + 1, y - 1, "hs")


# ---- Shilo: backwards blue cap, open green bomber, white tee, gold chain, jeans, sneakers

def shilo_head(f: Frame, view: str, dy: int) -> None:
    if view == "front":
        f.rect(9, 3 + dy, 22, 7 + dy, "cap")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        f.rect(9, 7 + dy, 22, 7 + dy, "caps")  # band
        f.rect(14, 6 + dy, 17, 7 + dy, "hr"); f.rect(14, 5 + dy, 17, 5 + dy, "caps")  # strap opening
        f.px(15, 2 + dy, "caps"); f.px(16, 2 + dy, "caps")  # button
        f.rect(9, 8 + dy, 9, 9 + dy, "hr"); f.rect(22, 8 + dy, 22, 9 + dy, "hr")
    elif view == "back":
        f.rect(9, 3 + dy, 22, 7 + dy, "cap")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        f.px(15, 2 + dy, "caps"); f.px(16, 2 + dy, "caps")
        f.rect(10, 8 + dy, 21, 9 + dy, "caps")  # brim, worn backwards so it faces us
        f.rect(11, 10 + dy, 20, 10 + dy, "cap")
    else:
        f.rect(9, 3 + dy, 22, 7 + dy, "cap")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        f.rect(9, 7 + dy, 20, 7 + dy, "caps")
        f.rect(20, 7 + dy, 25, 8 + dy, "caps")  # brim sticking out the back
        f.rect(16, 8 + dy, 22, 13 + dy, "hr")
        f.rect(17, 10 + dy, 17, 11 + dy, "sk")  # ear
        f.px(16, 2 + dy, "caps")


def shilo_torso(f: Frame, view: str, dy: int, pose: dict) -> None:
    if view in ("front", "seated"):
        f.rect(13, 16 + dy, 18, 24, "tee")
        for x, y in ((13, 16), (14, 17), (15, 18), (16, 18), (17, 17), (18, 16)):
            f.px(x, y + dy, "gold")
        f.rect(15, 19 + dy, 16, 20 + dy, "gold"); f.px(15, 20 + dy, "O")
        f.rect(12, 16 + dy, 12, 24, "tops"); f.rect(19, 16 + dy, 19, 24, "tops")  # open jacket edges
        f.rect(10, 24, 12, 24, "tops"); f.rect(19, 24, 21, 24, "tops")  # ribbed hem
    elif view == "back":
        f.rect(12, 16 + dy, 19, 16 + dy, "tops")
        f.rect(10, 24, 21, 24, "tops")
    else:
        f.rect(11, 16 + dy, 12, 23, "tee"); f.px(12, 17 + dy, "gold")
        f.rect(11, 24, 20, 24, "tops")
    for k in ("handL", "handR"):  # ribbed cuffs
        if k in pose:
            x, y = pose[k]
            arm = pose["armR"] if k == "handR" else pose.get("armL")
            if f.get(x, y - 1) == arm:
                f.rect(x, y - 1, x + 1, y - 1, "tops")


# ---- Rilo: charcoal hoodie + orange stripe and drawstrings, round glasses, big headphones, it@ mug

def rilo_head(f: Frame, view: str, dy: int) -> None:
    if view == "front":
        f.rect(9, 3 + dy, 22, 7 + dy, "hr")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        f.rect(10, 8 + dy, 13, 8 + dy, "hr"); f.rect(18, 8 + dy, 21, 8 + dy, "hr")  # mop fringe
        f.rect(9, 8 + dy, 9, 10 + dy, "hr"); f.rect(22, 8 + dy, 22, 10 + dy, "hr")
        f.rect(11, 2 + dy, 20, 3 + dy, "hp"); f.rect(12, 2 + dy, 19, 2 + dy, "hph")  # headphone band
        f.rect(7, 7 + dy, 9, 12 + dy, "hp"); f.px(8, 8 + dy, "hph")
        f.rect(22, 7 + dy, 24, 12 + dy, "hp"); f.px(23, 8 + dy, "hph")
        for x0 in (10, 18):  # round glasses
            f.rect(x0, 9 + dy, x0 + 3, 12 + dy, "O")
            for cx, cy in ((x0, 9), (x0 + 3, 9), (x0, 12), (x0 + 3, 12)):
                f.px(cx, cy + dy, "sk")  # clipped corners: round rims, not a goggle band
            f.rect(x0 + 1, 10 + dy, x0 + 2, 11 + dy, "lens")
            f.px(x0 + (2 if x0 < 16 else 1), 11 + dy, "O")  # one pupil per eye, looking in
        f.rect(14, 10 + dy, 17, 10 + dy, "O")  # bridge
    elif view == "back":
        f.rect(11, 2 + dy, 20, 3 + dy, "hp"); f.rect(12, 2 + dy, 19, 2 + dy, "hph")
        f.rect(7, 7 + dy, 9, 12 + dy, "hp"); f.rect(22, 7 + dy, 24, 12 + dy, "hp")
    else:
        f.rect(9, 3 + dy, 22, 7 + dy, "hr")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        f.rect(9, 8 + dy, 10, 8 + dy, "hr")
        f.rect(16, 8 + dy, 22, 13 + dy, "hr")
        f.rect(13, 2 + dy, 18, 3 + dy, "hp")
        f.rect(15, 7 + dy, 18, 12 + dy, "hp"); f.px(16, 8 + dy, "hph")
        f.rect(9, 9 + dy, 12, 12 + dy, "O"); f.rect(10, 10 + dy, 11, 11 + dy, "lens")
        f.px(12, 9 + dy, "sk"); f.px(12, 12 + dy, "sk")
        f.px(10, 11 + dy, "O")
        f.rect(13, 10 + dy, 14, 10 + dy, "O")


def rilo_torso(f: Frame, view: str, dy: int, pose: dict) -> None:
    cloth = {"top", "tops"}
    if view in ("front", "seated"):
        f.rect(11, 16 + dy, 13, 16 + dy, "tops"); f.rect(18, 16 + dy, 20, 16 + dy, "tops")  # hood rim
        f.rect(13, 17 + dy, 13, 19 + dy, "or"); f.rect(18, 17 + dy, 18, 19 + dy, "or")  # drawstrings
        f.recolor(6, 20 + dy, 25, 21 + dy, cloth, "or")
        f.recolor(21, 20 + dy, 21, 21 + dy, {"or"}, "ors")
        f.rect(10, 24, 21, 24, "tops")
    elif view == "back":
        f.rect(12, 15 + dy, 19, 17 + dy, "tops")  # hood
        f.recolor(6, 20 + dy, 25, 21 + dy, cloth, "or")
        f.rect(10, 24, 21, 24, "tops")
    else:
        f.rect(18, 15 + dy, 21, 17 + dy, "tops")  # hood on the back
        f.rect(12, 17 + dy, 12, 19 + dy, "or")
        f.recolor(6, 20 + dy, 25, 21 + dy, cloth, "or")
        f.rect(11, 24, 20, 24, "tops")


def rilo_mug(f: Frame, pose: dict) -> None:
    """The it@ mug in his right hand (viewer's right), idle only."""
    x, y = pose["handR"]
    f.rect(x + 1, y - 2, x + 3, y + 1, "mug")
    f.px(x + 4, y - 1, "mug")
    f.px(x + 2, y - 1, "or")


# ---- Hilo: Google-colour jacket (blue body, red sleeve, yellow stripe, green hem), brown hair,
#      navy backpack, white sneakers with lit soles

def hilo_head(f: Frame, view: str, dy: int) -> None:
    if view == "front":
        f.rect(9, 3 + dy, 22, 7 + dy, "hr")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        f.rect(10, 8 + dy, 15, 8 + dy, "hr"); f.rect(9, 8 + dy, 9, 10 + dy, "hr"); f.rect(22, 8 + dy, 22, 9 + dy, "hr")
        f.rect(12, 4 + dy, 17, 5 + dy, "hrs")  # side part
        f.rect(11, 9 + dy, 13, 9 + dy, "hrs"); f.rect(18, 9 + dy, 20, 9 + dy, "hrs")  # brows
    elif view == "back":
        f.rect(12, 5 + dy, 19, 6 + dy, "hrs"); f.rect(14, 11 + dy, 17, 12 + dy, "hrs")
    else:
        f.rect(9, 3 + dy, 22, 7 + dy, "hr")
        for x, y in ((9, 3), (10, 3), (9, 4), (21, 3), (22, 3), (22, 4)):
            f.px(x, y + dy, None)
        f.rect(9, 8 + dy, 11, 8 + dy, "hr")
        f.rect(16, 8 + dy, 22, 13 + dy, "hr")
        f.rect(17, 10 + dy, 17, 11 + dy, "sk")
        f.rect(13, 4 + dy, 19, 5 + dy, "hrs")
        f.rect(10, 9 + dy, 12, 9 + dy, "hrs")


def hilo_torso(f: Frame, view: str, dy: int, pose: dict) -> None:
    if view in ("front", "seated"):
        f.recolor(10, 21 + dy, 21, 21 + dy, {"top", "tops"}, "yl")
        f.recolor(10, 22 + dy, 21, 24, {"top", "tops"}, "gn")
        f.rect(15, 16 + dy, 15, 24, "wh")
        f.rect(11, 16 + dy, 11, 20 + dy, "nv"); f.rect(20, 16 + dy, 20, 20 + dy, "nv")  # backpack straps
        f.rect(17, 18 + dy, 18, 18 + dy, "wh")  # cloud logo
    elif view == "back":
        f.rect(11, 17 + dy, 20, 23, "nv")  # backpack
        f.rect(13, 20 + dy, 18, 22, "tops"); f.rect(13, 20 + dy, 18, 20 + dy, "yl")
        f.recolor(10, 24, 21, 24, {"top", "tops"}, "gn")
    else:
        f.recolor(11, 21 + dy, 20, 21 + dy, {"top", "tops"}, "yl")
        f.recolor(11, 22 + dy, 20, 24, {"top", "tops"}, "gn")
        f.rect(19, 17 + dy, 22, 23, "nv")  # backpack on the back
        f.rect(12, 16 + dy, 12, 24, "wh")


LOOKS = {
    "milo": (milo_head, milo_torso),
    "shilo": (shilo_head, shilo_torso),
    "rilo": (rilo_head, rilo_torso),
    "hilo": (hilo_head, hilo_torso),
}


# ---------------------------------------------------------------- poses

def standing(agent: str, view: str, *, dy: int = 0, lift=(0, 0), swing=(0, 0),
             mouth_open: bool = False, gesture: bool = False, mug: bool = False) -> Frame:
    a = ARMS[agent]
    head, torso = LOOKS[agent]
    f = Frame()
    legs_front(f, *lift)
    torso_front(f, dy, a)
    if gesture:  # right hand raised while talking
        pose = arms_front(f, dy, a, swing[0], 0, view)
        f.rect(22, 17 + dy, 25, 24 + dy, None)
        f.rect(22, 17 + dy, 23, 19 + dy, pose["armR"])
        f.rect(24, 16 + dy, 24, 18 + dy, pose["armR"])
        f.rect(24, 14 + dy, 25, 15 + dy, "sk")
        pose["handR"] = (24, 14 + dy)
    else:
        pose = arms_front(f, dy, a, swing[0], swing[1], view)
    if view == "back":
        face_back(f, dy)
    else:
        face_front(f, dy, a, mouth_open)
    head(f, view, dy)
    torso(f, view, dy, pose)
    if mug:
        rilo_mug(f, pose)
    return f


def walking_side(agent: str, phase: int) -> Frame:
    a = ARMS[agent]
    head, torso = LOOKS[agent]
    f = Frame()
    dy = 0 if phase in (1, 3) else 1  # bob: body drops on the stride frames (no room above row 1)
    legs_side(f, phase)
    torso_side(f, dy, a)
    face_side(f, dy)
    head(f, "side", dy)
    pose = arm_side(f, dy, a, {0: "back", 1: "mid", 2: "fwd", 3: "mid"}[phase])
    torso(f, "side", dy, pose)
    return f


def seated(agent: str, phase: int) -> Frame:
    """Seated at a desk, facing the viewer, both hands on the keyboard (desk hides the legs)."""
    a = ARMS[agent]
    head, torso = LOOKS[agent]
    dy = SEATED_DY
    f = Frame()
    torso_front(f, dy, a, bottom=KEYBOARD_TOP)
    kl, kr = a["arms_front"]
    f.rect(8, 17 + dy, 9, 25, kl); f.rect(22, 17 + dy, 23, 25, kr)
    f.rect(10, 25, 10, 25, kl); f.rect(21, 25, 21, 25, kr)
    face_front(f, dy, a)
    head(f, "front", dy)
    # keyboard
    kt = KEYBOARD_TOP
    f.rect(7, kt, 24, kt + 1, "kb")
    for x in range(8, 24, 2):
        f.px(x, kt, "kbk")
    # hands: alternate which one is pressing (1px lower)
    lh = 1 if phase == 0 else 0
    rh = 0 if phase == 0 else 1
    # hands rest on the keyboard's top edge; the pressing hand sits 1px lower
    f.rect(10, kt - 1 + lh, 12, kt + lh, "sk")
    f.rect(19, kt - 1 + rh, 21, kt + rh, "sk")
    pose = {"handL": (10, kt - 1 + lh), "handR": (20, kt - 1 + rh), "armR": kr, "armL": kl}
    # torso details may not paint over the keyboard or the hands
    snapshot = [row[:] for row in f.p]
    torso(f, "seated", dy, pose)
    for y in range(kt - 2, FRAME):
        for x in range(FRAME):
            if snapshot[y][x] in ("kb", "kbk", "sk"):
                f.p[y][x] = snapshot[y][x]
    for y in range(kt + 2, FRAME):  # nothing below the keyboard (the desk covers it)
        for x in range(FRAME):
            f.p[y][x] = None
    return f


def frames_for(agent: str) -> dict[str, list[Frame]]:
    left = [walking_side(agent, i) for i in range(4)]
    walk_down = [
        standing(agent, "front", dy=1, lift=(1, 0), swing=(1, -1)),
        standing(agent, "front"),
        standing(agent, "front", dy=1, lift=(0, 1), swing=(-1, 1)),
        standing(agent, "front"),
    ]
    walk_up = [
        standing(agent, "back", dy=1, lift=(1, 0), swing=(1, -1)),
        standing(agent, "back"),
        standing(agent, "back", dy=1, lift=(0, 1), swing=(-1, 1)),
        standing(agent, "back"),
    ]
    mug = agent == "rilo"
    raw = {
        "idle": [standing(agent, "front", mug=mug), standing(agent, "front", dy=1, mug=mug)],
        "walk_down": walk_down,
        "walk_up": walk_up,
        "walk_left": left,
        "walk_right": [fr.mirrored() for fr in left],
        "type": [seated(agent, 0), seated(agent, 1)],
        "talk": [standing(agent, "front", mouth_open=True, gesture=True), standing(agent, "front")],
    }
    out = {k: [fr.outlined() for fr in v] for k, v in raw.items() if k != "walk_right"}
    # mirror AFTER outlining so walk_right is an exact mirror of walk_left
    out["walk_right"] = [fr.mirrored() for fr in out["walk_left"]]
    return {name: out[name] for name, *_ in ROWS}


def render(agent: str, frame: Frame) -> Image.Image:
    pal = {k: hexrgb(v) for k, v in PALETTES[agent].items()}
    im = Image.new("RGBA", (FRAME, FRAME), (0, 0, 0, 0))
    for y in range(FRAME):
        for x in range(FRAME):
            k = frame.p[y][x]
            if k is not None:
                if k not in pal:
                    raise KeyError(f"{agent}: colour key {k!r} missing from palette")
                im.putpixel((x, y), pal[k])
    return im


def build_sheet(agent: str) -> tuple[Image.Image, dict]:
    frames = frames_for(agent)
    sheet = Image.new("RGBA", (FRAME * COLS, FRAME * len(ROWS)), (0, 0, 0, 0))
    anims = {}
    for r, (name, count, rate, repeat) in enumerate(ROWS):
        fl = frames[name]
        assert len(fl) == count, (agent, name, len(fl))
        for c, fr in enumerate(fl):
            sheet.paste(render(agent, fr), (c * FRAME, r * FRAME))
        anims[name] = {"start": r * COLS, "end": r * COLS + count - 1, "frameRate": rate, "repeat": repeat}
    meta = {
        "key": agent,
        "image": f"{agent}.png",
        "frameWidth": FRAME,
        "frameHeight": FRAME,
        "columns": COLS,
        "rows": len(ROWS),
        "frameCount": COLS * len(ROWS),
        "origin": ORIGIN,
        "footRow": FOOT_ROW,
        "headTopRow": 2,
        "keyboardTopRow": KEYBOARD_TOP,
        "outline": PALETTES[agent]["O"],
        "skin": PALETTES[agent]["sk"],
        "eyeWhite": PALETTES[agent]["ew"],
        "animations": anims,
        "generator": "tools/art/sprites32/sprites.py",
    }
    return sheet, meta


def main(argv: list[str]) -> int:
    out = Path(argv[1]) if len(argv) > 1 else OUT_DIR
    out.mkdir(parents=True, exist_ok=True)
    for agent in AGENTS:
        sheet, meta = build_sheet(agent)
        sheet.save(out / f"{agent}.png", optimize=True)
        (out / f"{agent}.json").write_text(json.dumps(meta, indent=2) + "\n")
        colours = {sheet.getpixel((x, y)) for x in range(sheet.width) for y in range(sheet.height)} - {(0, 0, 0, 0)}
        print(f"{agent}: {sheet.width}x{sheet.height} sheet, {len(colours)} colours -> {out / (agent + '.png')}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
