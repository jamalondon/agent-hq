#!/usr/bin/env python3
"""Validate office.json: JSON parses, grid shape, every desk/meeting/spawn point
is on a walkable tile, and all points are mutually reachable (4-neighbour BFS).
Exit code 0 = pass."""
import json, os, sys
from collections import deque

GAME = os.environ.get("GAME_ASSETS_DIR", os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "apps", "web", "public", "game", "office"))
data = json.load(open(os.path.join(GAME, "office.json")))
T = data["tileSize"]
grid = data["walkable"]
rows, cols = len(grid), len(grid[0])
ok = True
if rows != data["height"] // T or cols != data["width"] // T or any(len(r) != cols for r in grid):
    print("FAIL grid shape", rows, cols); ok = False

EXPECTED_DESKS = {"milo", "shilo", "rilo", "hilo", "lilo"}
EXPECTED_SLOTS = {"n", "e", "s", "w", "x"}
if set(data["desks"].keys()) != EXPECTED_DESKS:
    print("FAIL desks", sorted(data["desks"].keys())); ok = False
if {s["id"] for s in data["meeting"]["slots"]} != EXPECTED_SLOTS:
    print("FAIL meeting slots", [s["id"] for s in data["meeting"]["slots"]]); ok = False

points = {f"desk:{k}": (v["x"], v["y"]) for k, v in data["desks"].items()}
for s in data["meeting"]["slots"]:
    points[f"meeting:{s['id']}"] = (s["x"], s["y"])
if "spawn" in data:
    points["spawn"] = (data["spawn"]["x"], data["spawn"]["y"])

tiles = {}
for name, (x, y) in points.items():
    c, r = int(x // T), int(y // T)
    tiles[name] = (c, r)
    w = grid[r][c] == 1
    print(f"{name:12s} px=({x},{y}) tile=({c},{r}) walkable={w}")
    ok &= w


def bfs(start):
    seen = {start}; q = deque([start])
    while q:
        c, r = q.popleft()
        for dc, dr in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            n = (c + dc, r + dr)
            if 0 <= n[0] < cols and 0 <= n[1] < rows and n not in seen and grid[n[1]][n[0]]:
                seen.add(n); q.append(n)
    return seen

first = next(iter(tiles.values()))
reach = bfs(first)
for name, t in tiles.items():
    if t not in reach:
        print("FAIL unreachable:", name); ok = False
print(f"walkable tiles: {sum(map(sum, grid))}/{rows*cols}; component containing points: {len(reach)}")
print("PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
