# Agent HQ game art

Low-res pixel art for the Phaser office. **Everything here is drawn in code** by
`tools/art/sprites32/` (Python + Pillow, no image model). Do not hand-edit the PNGs or JSON;
change the generator and regenerate:

```sh
python3 tools/art/sprites32/sprites.py   # sprites/<agent>.{png,json}
python3 tools/art/sprites32/office.py    # office/office_{landscape,portrait}.{png,json} + office_tiles.png
python3 tools/art/sprites32/check.py     # verifier, exits 1 on any problem
python3 tools/art/sprites32/preview.py   # 4x review previews into ~/HQ/art/game/v3/
```

Keep game art under `public/game/`, never `public/assets/` (the hub caches `/assets/` as
immutable for a year). The game draws everything at native size and lets the camera zoom with
`pixelArt: true`, so scaling is nearest-neighbour.

## Sprites (`sprites/<agent>.png` + `.json`)

- **Frame:** 32x32, chibi (head ~40% of height), 1px dark outline, at most 16 colours, no
  anti-aliasing or gradients, transparent background, no text.
- **Sheet:** 4 columns x 7 rows (128x224). Unused cells in 2-frame rows are empty.
- **Origin:** `(0.5, 31/32)`: the anchor is the foot line (`footRow` 30), so a sprite placed at a
  map point stands on it.
- **Seated (`type`):** the body drops `4px` and the hands rest on a keyboard whose top is
  `keyboardTopRow` 27; the office desks draw their keyboard at the same height.

| Row | Animation | Frames | fps |
|---|---|---|---|
| 0 | `idle` | 0-1 | 2 |
| 1 | `walk_down` | 4-7 | 8 |
| 2 | `walk_up` (back view, no face) | 8-11 | 8 |
| 3 | `walk_left` | 12-15 | 8 |
| 4 | `walk_right` (mirror of `walk_left`) | 16-19 | 8 |
| 5 | `type` (seated, hands on keys) | 20-21 | 4 |
| 6 | `talk` | 24-25 | 3 |

JSON fields: `key`, `image`, `frameWidth`, `frameHeight`, `columns`, `rows`, `frameCount`,
`origin`, `footRow`, `headTopRow`, `keyboardTopRow`, `outline`, `skin`, `eyeWhite`,
`animations{name: {start, end, frameRate, repeat}}`, `generator`.

## Office (`office/`)

One shared 16x16 tile set (`office_tiles.png`) and two maps built from it:

| Map | Tiles | Pixels |
|---|---|---|
| `office_landscape` | 30x17 | 480x272 |
| `office_portrait` | 17x30 | 272x480 |

The scene picks the map by canvas orientation (square counts as portrait) and swaps it live on
rotate. Each `office_<orientation>.json` has:

- `tileSize`, `cols`, `rows`, `width`, `height`, `fill` (flat colour around the map)
- `desks.<agent>`: `seat`, `facing`, `aisle` (where the walk to the seat starts), `visitorSlots`
  (4 spots for other agents), `cover` (the desk-front rectangle drawn over a seated agent)
- `meeting`: `center` and one seat per agent around the round table
- `review`: the review spot next to Rilo's desk
- `wander`: idle stroll points
- `walkable[row][col]` and `tiles[row][col]` (indexes into `office_tiles.png`)

All points are sprite foot positions in map pixels.
