# Agent HQ art tools

`sprites32/` draws all game art in code (Python 3 + Pillow; no image model, no paid API):

| Script | Writes |
|---|---|
| `sprites.py [SPRITES_DIR]` | `<agent>.{png,json}`: 32x32 frames, 4x7 sheet (default `apps/web/public/game/sprites`) |
| `office.py [OFFICE_DIR]` | `office_{landscape,portrait}.{png,json}` + shared `office_tiles.png` (default `apps/web/public/game/office`) |
| `check.py [GAME_DIR]` | nothing; reads `GAME_DIR/sprites` + `GAME_DIR/office` and verifies frame counts per row, <=16 colours, outline continuity, no edge clipping, walk_right == mirrored walk_left, JSON fields, office maps (exit 1 on failure) |
| `preview.py [OUT_DIR] [GAME_DIR]` | 4x review previews + walk GIFs (default `~/HQ/art/game/v3/`) |

`GAME_DIR` defaults to `apps/web/public/game`. Output is deterministic (same bytes every run).
To try changes without touching the committed art, use a scratch game dir:

```sh
G=/tmp/g; mkdir -p $G/sprites $G/office
python3 tools/art/sprites32/sprites.py $G/sprites && python3 tools/art/sprites32/office.py $G/office && python3 tools/art/sprites32/check.py $G
```

`BUDGET.md` and `ISSUES.md` record the earlier 32x48 image-model pipeline (replaced; its
scripts were removed). The 32x32 set costs nothing to regenerate.
