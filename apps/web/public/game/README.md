# Agent HQ Art Assets

This directory contains the game-ready pixel art assets for Agent HQ.

## Sprites

The character sprite sheets (`milo.png`, `shilo.png`, `rilo.png`, `hilo.png`, `lilo.png`) follow a strict 4x7 grid structure. 
Each agent also has an exact nearest-neighbor upscaled `@3x.png` version (for high-DPI displays or raw image previews), and a `.json` file containing metadata.

- **Frame Size:** `32x48` pixels
- **Grid:** 4 columns x 7 rows
- **Origin (Anchor):** `(0.5, 0.979)` - this aligns the bottom of the foot at exactly `y=46` of the `48`px tall frame.

### Row Order & Animation Names

| Row | Animation Name | Frames |
|---|---|---|
| 0 | `idle` | 0 - 3 |
| 1 | `walk_down` | 4 - 7 |
| 2 | `walk_up` | 8 - 11 |
| 3 | `walk_left` | 12 - 15 |
| 4 | `walk_right` | 16 - 19 |
| 5 | `typing` | 20 - 23 |
| 6 | `talking` | 24 - 27 |

## Office

The office background is a 1024x1024 pixel-art image (`office/office_bg.png`). The metadata is contained in `office/office.json`.

### `office.json` Schema

- `image`: The background filename (`office_bg.png`).
- `width` / `height`: Dimensions in pixels (1024).
- `tileSize`: Size of the walkable grid cells (32px).
- `cols` / `rows`: Grid dimensions (32x32).
- `anchor`: Describes the coordinate system (x,y are foot positions in px; col,row are tile index).
- `desks`: A dictionary mapping agent names (`milo`, `shilo`, `rilo`, `hilo`, `lilo`) to their desk properties:
  - `x`, `y`: Exact pixel coordinates for the agent's foot position when sitting at the desk.
  - `col`, `row`: The tile index of the chair.
  - `facing`: The direction the agent should face (`up`, `down`, `left`, `right`).
  - `screen`: A bounding box (`x`, `y`, `w`, `h`) representing the agent's computer screen area.
- `meeting`: Metadata for the central meeting area (center coordinates and 5 slots `n`, `e`, `s`, `w`, `x` where `x` is Lilo's south stool slot).
- `spawn`: Coordinates for the entrance/spawn point `(528, 956)`.
- `walkable`: An array of `[col, row]` pairs (32x32 grid of 0/1) that indicate valid pathfinding nodes (489 tiles).

## Phaser Load Snippet

Here is an example snippet showing how to load a sprite and its animations using Phaser 3:

```javascript
// Inside your Scene's preload()
this.load.json('hilo_meta', 'assets/sprites/hilo.json');
this.load.spritesheet('hilo', 'assets/sprites/hilo.png', {
    frameWidth: 32,
    frameHeight: 48
});

// Inside your Scene's create()
const meta = this.cache.json.get('hilo_meta');

for (const [animName, animData] of Object.entries(meta.animations)) {
    this.anims.create({
        key: `hilo_${animName}`,
        frames: this.anims.generateFrameNumbers('hilo', { 
            start: animData.start, 
            end: animData.end 
        }),
        frameRate: animData.frameRate,
        repeat: animData.repeat
    });
}
```

## Budget

The AI generation of these assets used Google's `gemini-2.5-flash-image` model.
The total cumulative spend was **$0.42**, which is well under the required $5 cap (detailed log located in `tools/art/BUDGET.md`).
