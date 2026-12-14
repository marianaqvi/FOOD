# Mallow World — decisions, status and plan (updated 2026-12-06)

**The character is now Mallow, not the sheep.** The owner replaced the sheep with Mallow, a 9 x 9 creature, and supplied the
canonical specification (`assets/mallow_sprite_assets.json`, `reference/FOOD_Mallow_Character_Design_Sheet.pdf`,
`reference/FOOD_Mallow_Animated_Reaction_Preview.html`). Maximum FOUR Mallows. All sheep size experiments below
(candidate sprites, automatic shrinking, five-sheep power sums) are superseded and kept only as history. The old two-sheep
classic player and its assets stay in the repository untouched.

## Status

| Piece | State |
|---|---|
| Canonical Mallow assets, validated (21 animations, 19 poses, 15 accessories, every `union_pixels` recomputed) and packed into the tiny generated `firmware/mallowdata.py` (`scripts/pack_mallow.py`, `--check`) | DONE, tested |
| World simulation `firmware/world.py`: four independent Mallows, wander / linger / bored / thought / morph / clap / dance / nap, pair greetings and hearts, dance contagion, join ceremony (walk in from a free edge, wave, others turn and wave back, nobody reset), removal (walk off), cooldowns, rain umbrellas and drops, activity (wake at 09:00, sleepy from 17:00) | DONE on the host, tested |
| Renderer `Renderer.draw_world()`: layers back to front, zone suppressed, caps and aggregate budget on the FINAL composed scene (rain trimmed first, then accessories, never bodies, whole frame black if bodies and text alone are over) | DONE on the host, tested against the independent reference `reference_renderer.compose_world` |
| Browser twin `web/src/lib/world.ts` and golden parity (`tests/golden/world_hashes.json`, three scenarios, every tick and every 25th composed frame) | DONE, identical |
| London clock model `firmware/clockmodel.py` + `web/src/lib/clock.ts`: DST (checked against Python zoneinfo on 20,000 instants), weekday schedule, activity, takeover slots; hashed twin test over two years | DONE, tested |
| Board integration: `firmware/worldapp.py` and `app.py` (world mode, roster sync, ceremony only after the first config of a boot, time from `server_time`, text in the zone, blackout, heartbeat fields) | DONE on the host, tested with the real renderer and a fake display |
| Server: roster operations through the existing PATCH/undo/revision machinery, `world` in the device config, Open-Meteo weather (cached, never blocks the device poll), `/api/environment`, heartbeat fields | DONE, tested; an end-to-end run (real firmware modules over real sockets against the real server) passes |
| Web redesign (`/`): FOOD-style, typography-led control room: the 64 x 64 world preview running the same simulation, roster with "+ Add a Mallow" / "Join the world" / edit / remove, message box with draft preview, London time and weather, next green and FOOD countdowns, connection state, display on/off; everything technical folded into Advanced. The old two-sheep controls moved to `/classic` | DONE, checked in the browser at desktop and 375 px width, 9 + 5 new tests |
| FOOD wordmark: the supplied logo reduced to 56 x 21 (`shared/food_wordmark.json`, proportions kept) and procedural green and pink/lime gradient approximations for the PREVIEW only | DONE for the preview; NOT the converted video frames |
| The two videos converted to 64 x 64 RGB frames at 10 fps (`scripts/convert_backdrops.swift`, `assets/backdrops/`; green 100 frames, FOOD 50) and shown in the control room preview at full video brightness (the "Now / Mallows / Green gradient / FOOD" switch under the preview) | DONE for the preview. NOT drawn on the panels: a full frame costs 1.2 to 2.4 million budget units against the firmware's 61,353 (they would have to run at about 3.5% and 2.5% of full brightness to fit today's budget), so they stay locked until current has been measured |
| 2026-12-07 field fixes after the first live run: (1) pairs and groups could dance for minutes because the canonical data marks `dance` as a looping animation and only non-looping clips counted cycles; clips now always count their cycles and nothing may last over 20 s; (2) walking slowed from 100-150 ms per pixel to 250-350 ms (slower again as the day winds down) and Mallows linger more | DONE on the host, tested. NOT yet deployed |
| 2026-12-07 owner decision: gradients play on the panels, on demand (control room "Play on the display", Stop, Unlock) and on the weekday schedule (setting, default on). Safety: a background ceiling `BG_PERMILLE` 100 (every channel of every LED at most 26 of 255), a 2 s fade in and out, a marker file that locks backgrounds if the board restarts while one is playing (unlock from the page), a fault state if the packed files are missing or damaged. The packed videos are 128-colour run-length files (`firmware/assets/backdrops/*.bdp`, 634 KB for both, mean error under 1 level) | DONE on the host and in the end-to-end run; NOT yet on the board. Current draw is UNMEASURED |
| 2026-12-07 live mirror: the board posts a small picture of where everyone is every two seconds (`POST /api/device/world`), the control room draws it about 2.6 s late (`web/src/lib/mirror.ts`) and says "Live · from the display"; without fresh news it falls back to its own simulation and says "Preview" | DONE on the host; NOT yet on the board |
| Still pending: hardware power measurement (a USB-C inline meter) before raising `BG_PERMILLE`, soak tests | PENDING |

Nothing from this milestone has been deployed or run on the board. The simulation and renderer additions are host-tested only.

## Mallow-specific rules implemented (design sheet page 5)

- Body 9 x 9, anchor (4, 8), integer coordinates; position and pose timing are independent; a body is never clipped
  except while it walks in from or out to an edge; accessories are clipped or suppressed at the canvas edge.
- Reserved text zone x 10..53, y 24..39: no body or accessory pixel, ever (checked every tick over 8 seeds, 12,000 ticks each).
- Resting bands: top rows y 5..15, bottom rows y 45..55 (headroom for the tallest accessory); the only way between them is
  through the two side corridors x 0 and x 55, which a 9-px body just fits.
- Swept bounds: every clip's envelope (body, jumps, every accessory, mirrored when facing left) is checked against the
  zone and other bodies before it starts; if it does not fit the Mallow does something smaller.
- Budgets: four bodies at most 220 pixels; four worst frames about 273-283 before trimming; the renderer trims to 281
  and the aggregate budget 61,353. Limits are unchanged, still software limits, never measured.
- Known limitation: a walker arriving or leaving waits six seconds in a blocked lane, then passes through whoever stands
  there (it can only happen at a join or removal).

## Owner decisions (2026-12-06)

| Question | Decision |
|---|---|
| Small sheep | **SUPERSEDED (same day): the owner rejected every redrawn small sheep and wants the ORIGINAL 17 x 16 sprite at the same pixel size.** Shrinking by averaging destroys it (7 x 7 and 9 x 9 turn to noise) and hand-pixelled 8-11 px versions read as a cat/bear, so no small art is used. Sheep frames come straight from layers A/B of the canonical JSON, shifted only, never scaled (`docs/sprite-candidates/original_five_on_canvas.png` shows five at true size) |
| Gradient power | Build converter, assets, schedule and firmware background budget, but backgrounds are DISABLED on the physical panels until current has been measured with a USB-C inline power meter. The web preview shows them from the start |
| Weather | Open-Meteo, fetched by the server; the board only receives a small state (clear / rain). Open-Meteo's free tier is non-commercial: revisit at deployment |
| Schedule days | Monday to Friday. Weekends and out-of-hours show the quiet world only (no gradient or FOOD takeovers) |

## Schedule (London local time, DST aware)

- 09:00 wake. 09:15-09:17 green, 09:30-09:33 FOOD, 09:45-09:47 green, then FOOD at :00 and :30 (3 min) and green at
  :15 and :45 (2 min) through 16:45 (green, the last one). 17:00 evening (sleepier). No FOOD at 09:00 or 17:00.

## Facts found while preparing

- Existing `weather_rain` already has a tiny umbrella (effects layer); the small sheep need their own small umbrella art.
- Gradient videos: green 1080 x 1080, 10.05 s, 30 fps; FOOD 1080 x 1080, 5 s, 30 fps. No ffmpeg on this Mac; frame
  extraction used a Swift AVFoundation script. The pink/lime video is bright, so its power cost is the worst case.
- Exclusion box from the owner's mock: about x 7-57, y 26-39 of 64 (about 50 x 13).

## Shrinking the original automatically (tried 2026-12-06, owner: "the sheep are too big")

The original sheep is a 1-pixel scalloped outline plus a face ring, so its identity lives in thin lines. Tested rules, all on
the real frames with a fixed grid: 2x2 max-pool (9 x 8), mean-pool (9 x 8), 1.5x and 1.7x pools (12 x 11, 10 x 10), and
fill-the-wool-gap-then-pool. Every one collapses the outline to a blob and loses the face ring (`docs/sprite-candidates/
downscale_methods.png`, `downscale_filled.png`). So any sheep smaller than 17 x 16 is new pixel art, not a conversion. The
simulation is therefore built size-agnostic (sprite size and per-pose envelopes come from data) so the art can be swapped.

## Original-size sheep: what fits (measured from the canonical frames, 2026-12-06)

- Idle sprite 17 x 16, 96 lit pixels. Across all poses the worst single sheep is 118 lit pixels; widest pose 26 px
  (dance), tallest 21 px (wake, clap, morph). Collision boxes must use the pose envelope, not the idle box.
- Reserved box about 50 x 13 (x 7-57, y 26-39) leaves a top band of 26 rows and a bottom band of 24 rows. Both fit a
  16-21 px sheep. The 7-px side gaps are too narrow for a 17-px sheep, so sheep live in two bands (about 3 top, 2 bottom)
  and cannot cross the middle. Moving between bands is only possible with a box under about 30 px wide.
- Power (same budget, no limit raised): per-pixel cost at 0.20 = 145 (channels 48/49/48), FRAME_BUDGET 61,353.
  3 sheep + 90-px text: 54,810 OK. 4 sheep + text: 68,730 (12% OVER). 5 sheep, no text: 69,600 (13% OVER).
  5 sheep + text fits only at about 0.145; 5 sheep worst-case poses without text about 0.155. The 281-sheep-pixel cap
  would be exceeded by 4 or more sheep: it was derived from the two-sheep library, not measured, so it needs the
  owner's decision (replace by the aggregate cost budget with sheep brightness scaling down as the count rises).
  In gradient mode the sheep are BLACK, which costs no power.

## Milestones (the old sheep list, kept for the record; see Status above for the Mallow plan)

1. Sprite sheet approval (this file's candidates). BLOCKS everything that draws a small sheep.
2. World simulation core: deterministic fixed-tick integer simulation (seeded PRNG, five sheep max, exclusion box
   on the full sprite, collision avoidance, behaviours, join ceremony), Python reference + firmware + TypeScript twin, golden parity tests.
3. Environment: London time with DST on server and board, weather state, schedule engine (pure function of UTC time).
4. Web: roster ("+ Add a sheep", "Join the world", edit, remove), message, environment, upcoming transitions,
   display on/off, FOOD-styled redesign, world preview from the same simulation code.
5. Backgrounds: video to 64 x 64 palette frames converter, FOOD wordmark layer, black-silhouette composition, power budget (disabled on hardware).
6. Hardware: supervised deploy, memory/timing measurement, then power measurement before backgrounds are enabled.

## Brightness history (all owner requests, all without current measurement)

| Date | Sprites `HARD_MAX_PERMILLE` | Gradients `BG_PERMILLE` | Note |
|---|---|---|---|
| 2026-11-25 | 100 | locked | first hardware runs |
| 2026-11-26 | 200 | locked | "could be brighter" |
| 2026-12-07 morning | 200 | 100 | gradients allowed on the panels, with fade and restart lock |
| 2026-12-07 afternoon | 400 | 200 | "way too dim" on everything; 2x step, in the code and tests but NOT yet on the board. Worst possible gradient frame is every LED white at 51 of 255; worst sprite frame is about 400 lit pixels at 102 of 255. Packed videos re-snapped to 32 levels (at most 4 of 255 off at full brightness) |

The next step, if wanted, should come only after a USB-C inline power meter reading at the current setting.
| 2026-12-07 evening | 800 | 300 | "still needs to be brighter": sprites 2x again (channel 204 of 255; a worst frame is about 400 lit LEDs, a small load), gradients only 1.5x because they light all 4096 LEDs (channel 77; est. FOOD about 1.8 A and green about 0.9 A on the typical 4 A per panel datasheet figure, NOT measured). Packed videos at 40 levels (197 and 207 colours, 234 KB and 259 KB). Code and tests only until deployed |
| 2026-12-07 night | 800 | power fit (green 579, FOOD 419) | sprites "perfect"; gradients "still way too dim". The gradient is now limited by power, not by a fixed ceiling: each video stores the cost (sum of r+g+b over all 4096 LEDs) of its most expensive frame and plays at `BG_BUDGET` 1,000,000 over that, same scale for every frame. Estimated worst frame about 2.5 A on the 4 A per panel datasheet guess (unmeasured), the most a 5 V / 3 A port can plausibly give. Green is 1.9x and FOOD 1.4x brighter than at 300. To go beyond this the supply must change (a dedicated 5 V supply for the panels) or a meter must show headroom |
| 2026-12-07 late | 800 | green 800 (ceiling), FOOD 587 | "the videos still could be brighter": `BG_BUDGET` 1,000,000 to 1,400,000. Green now reaches the sprite ceiling; FOOD 1.4x brighter again. Estimated worst frame about 3.6 A on the datasheet guess, above a 3 A port on paper: an experiment. If the board restarts mid-gradient the lock engages and the budget goes back down |
