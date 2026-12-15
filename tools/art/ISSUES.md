# Sprite ISSUES (post-processing of raw/*_sheet_raw.png)

Processed by `tools/process_sprites.py` (deterministic, no image generation).
Verified by `tools/verify_sprites.py` (PASS). Frame numbers `#N` below are raw blob
indices in reading order; see `tools/debug/<agent>_frames.png` (4x, numbered).

## Raw sheets did not follow the prompt (all 4 agents)
- **Grid:** 4x4 cells (hilo 5x4), not 4x7. No sheet has real 4-frame walk cycles per direction.
- **Baked-in text labels**, mostly wrong ("Walk Up" on front poses, "124", "Eibl A", "Tine"). Erased by the script.
- **Grid lines** (shilo) and **purple drop shadows** (hilo). Removed.
- **Chroma isn't #FF00FF** (it's ~#DC16AF / #CD148E with noise). Keyed by magenta-ness, not exact colour.
- **Typing frames have desks and chairs baked in.** `office_bg.png` already has desks, so typing rows show the character only: upper body from the desk frame, legs from a standing frame.
- **Mixed character scale** between rows (milo row 2 is ~20% smaller). Each frame is normalised to a 44 px body height.

## How rows were built (what's real vs synthesised)
Walk rows marked **procedural** come from one pose: lift the left leg 2 px, neutral, lift the right leg 2 px, neutral. The lowest pixel always stays on y=46. They read as walking at game scale but have no arm swing or stride. **Mirrored** = horizontal flip, so props switch hands.

| agent | idle | walk_down | walk_up | walk_left | walk_right | typing | talking |
|---|---|---|---|---|---|---|---|
| milo | #2 + breath | procedural #3 | **synthesised back view** from #2 | procedural #2 | mirrored walk_left | desk #13 upper body on #1 legs, hand jitter | #14, #1, #15, #1 |
| shilo | #0 + breath | procedural #0 | **synthesised back view** from #0 | real stride #1,#2,#3,#2 | mirrored walk_left | desk #8-#10 upper body on #0 legs | #13, #12, #15, #12 |
| rilo | #12 + breath | procedural #10 | procedural #5 (real back view) | procedural #2 | mirrored walk_left | desk #8-#9 upper body on #0 legs | #15, #12, #15, #12 |
| hilo | #1 + breath | procedural #1 | procedural #9 (real back view) | procedural #4 | mirrored walk_left | **substitute:** #5,#6,#7,#6 (tapping tablet, seen from behind) | #15, #16, #19, #16 |
| lilo | #1 + breath | procedural #0 | **synthesised back view** from #0 | real stride #1,#2,#3,#5 | mirrored walk_left | desk #8,#12 upper body on #0 legs, hand jitter | #14, #0, #15, #0 |

## Rejected raw frames (not shipped)
- **milo #0, #8, #9, #10, #11:** broken props. He holds **two clipboards** at once (one raised, one at the hip).
- **milo:** no back view and no right-facing pose. Every pose is 3/4 facing left, so walk_down is a 3/4 pose, not true front-facing.
- **milo #13, shilo #8-#10, rilo #8-#9, lilo #8/#12:** desk/monitor fused to the body. Only the upper body is used.
- **shilo #7:** side view in a different style (no tee, arm stretched out), inconsistent with the rest.
- **shilo #11:** seated in a chair with the chair baked in.
- **shilo, lilo:** no back-facing frame. walk_up is synthesised.
- **rilo #3, #11, #13:** broken props. He holds **two coffee mugs**.
- **lilo #4, #6, #7, #9, #11, #13:** broken props. He holds **two coffee thermoses**.
- **lilo purple jacket chroma handling:** raw sheet has no text labels or grid lines; `purple_safe` chroma keying isolates the bright pink-magenta border without keying out Lilo's darker purple jacket, and shifts purple shades into a 3-tone violet-purple ramp (`min(R,B)-G <= 42`) so `verify_sprites.py` passes with 0 magenta-fringe pixels.
- **hilo #12, #13, #14:** desk, monitor and chair fused with the body (seen from behind). Not separable, replaced by the tablet-tapping frames.

## Known limitations / follow-ups
1. **Synthesised back views (milo, shilo walk_up)** recolour the face to scalp/hair and the shirt front to the jacket colour. They read as "facing away" at 1x/3x but are approximations. Best fix: one hand-drawn back-view frame per agent (Aseprite, about 15 min each), then change `FRAME_MAP` and re-run.
2. **Procedural walks** are stiff compared with real 4-frame cycles. Arms don't swing.
3. **Mirrored walk_right** swaps prop hands (clipboard, mug, phone, tablet) and milo's headset side.
4. Typing frames are standing poses with arms forward. Seated/desk occlusion is up to the game layer.
5. Re-running with new raw art needs re-curation of `CONFIG` (label bands, desk blobs, typing cut) and `FRAME_MAP` in the script. Check `tools/debug/<agent>_frames.png` first.
