# PROGRESS.md — living context file

> Updated frequently by Claude. Read this first when resuming work. Newest entries at the top of the log.
> Last updated: 2026-12-06 (session 2, hit effects wired in + verified headless)

## 1. What this project is

`pjsekai-overlay-APPEND` is a Go tool + a Python/HTML "HUD renderer" that draws Project SEKAI style
overlays (score, combo, life, judgement, lane, notes, **hit effects**) from a chart onto a transparent video.

The part we are working on is **`hud.html`** (single-file web app, ~850 lines of dense JS) served by
**`overlay_effects.py`** (`python overlay_effects.py`, default http://127.0.0.1:8765/hud).

- The server only serves: `/`, `/hud` (= hud.html), `/assets/*` (static, from `assets/`), `/api/*`.
  Anything new that the browser must fetch has to live under `assets/` or be inlined in `hud.html`.
- Charts load as Sonolus LevelData (from a server by ID, or a `.json/.gz` file) **or** a Ched `.sus/.txt` file
  (`susToLevel()` converts SUS into LevelData-like entities). The user's test chart is `master.txt` (a SUS file).
- Rendering is canvas-2D, 1920x1080, 60 fps, frame-seeked (`render(cx, frame, opts, PED)`), so everything
  must be a **pure function of time** (no incremental particle state). Export posts PNG frames to ffmpeg.

### Key globals / functions in hud.html (names stable, line numbers drift)
| thing | meaning |
|---|---|
| `LANE` / `useGeom()` | lane geometry. MMW skin: `{S, oy, vpY:-47, yj:803, laneW:1420/12}` |
| `proj(s,lane)` | depth-scale `s` (1 = judge line) + lane -> screen [x,y] |
| `scaleAt(d)`, `mmwDur(speed)` | note approach curve / note travel duration |
| `extractStage(ld)` | LevelData -> `STAGE{notes,conns,hits,ticks,holds,sfx}`; `STAGE.hits` = non-hidden notes with `t, lane, size, crit, flick, trace, slide` |
| `drawStage(c,f,o)` | draws lane, connectors, notes, ticks, then hit fx (`o.lfx`) |
| `opts()` | reads UI controls into the options object `o` |
| `drawFx(c,tc)` | OLD procedural hit effects (kept as fallback / for slide-hold beams) |

## 2. Conventions I follow
- Keep deliverable = **`hud.html`** (+ this file). Don't require extra runtime files unless unavoidable.
- Engine code for hit effects is a delimited block in hud.html: `/* ==== MMWFX BEGIN ... */ ... /* ==== MMWFX END */`.
  Source of truth while developing: `dev/mmwfx.js`; `python dev/inject.py` copies it into hud.html between the markers.
- Every claim about game behaviour that I could not verify is listed under **Assumptions** below. Don't silently trust them.
- Backups: `hud.html.orig` = the file as the user first uploaded it (before any of my edits).

## 3. Done so far (log, newest first)

- **[session 1] Hit effects v1 kickoff** — see section 5 for the design and live status.
- **[session 1] Sonolus curvy-slide fix (DONE, user-confirmed direction, not yet confirmed visually fixed)**
  - Cause: Sonolus engine stores curve type on the *head note* as `connectorEase`, not on the connector entity.
  - Fix in `extractStage`: note keeps `ce` (mapped) + `ceRaw`; connector falls back to head note's `ce`.
  - Enum mapping `SONO_EASE = {0:0, 1:0, 2:1, 3:-1}` (engine 1=linear, 2=in, 3=out) was **derived by matching counts**
    between the SUS parse (91 linear / 77 in / 101 out) and the Sonolus import (`{"1":91,"2":77,"3":101}`). Inferred, not from engine source.
  - Diagnostic line under chart info now reports ease source: `{from connector N, head note N, default N}`.
  - Still open: `ticks: 0` in the diagnostic (slide tick notes in Sonolus import not recognised) — separate issue, untouched.

## 4. Facts established about the data (verified by reading the files)

### assets/mmw/effect.png + assets/mmw/effects/{0,1}/*.json
- `effects/0` and `effects/1` are near-identical variants (25 files each). Using `0`.
- Each JSON is a **Unity ParticleSystem tree export** (183 systems total in set 0): `transform`, `startSize/Lifetime/Speed/Rotation/Color/Delay`,
  `gravityModifier`, `emission{rateOverTime,bursts[]}`, `shape`, `colorOverLifetime`, `sizeOverLifetime`, `velocityOverLifetime`,
  `limitVelocityOverLifetime`, `forceOverLifetime`, `rotationOverLifetime`, `textureSheetAnimation`, `renderer`, `customData.blend`, `children[]`.
- Scalar "MinMaxCurve" `mode`: 0 constant, 1 curve (`curveMin`), 2 two curves (lerp `curveMin`/`curveMax`), 3 two constants (`randomMin`..`randomMax`).
- Curves = Unity AnimationCurve keyframes with **weighted tangents** (`inWeight/outWeight`, 1/3 = plain Hermite).
- Gradients (`gradientKeysMin`): merged rgba keys `{time,r,g,b,a}`. `startColor.mode` 0 = colorMin, 4 = random point on gradient.
  `colorOverLifetime.mode` 1 = gradient, 3 = two gradients (1 use).
- `customData.blend`: **1.0 = additive, 0.0 = alpha** (inferred from names like `aura_add`/`base_alb`; 139 vs 44 systems).
- `renderer.mode`: 0 billboard (84 sys use 2, 82 use 0, 17 use 1). Unity enum: 0 Billboard, 1 Stretch, 2 Horizontal (flat on ground).
- `shape.shapeType` (Unity enum): 0 sphere, 2 hemisphere, 4 cone, 5 box, 10 circle. `arcMode` 3 = burst spread.
- `scalingMode` 1 (=Local) on 168/183 systems: particle size uses the system's *own* scale only.
- Root `base` is rotated (90,0,0): local -z is **up** in world; children offsets like z=-0.97 mean 0.97 above ground.
- Sprite sheet `effect.png` is 1024x1024; per-system `numTilesX/Y` (8x8, 16x16, 16x8, 32x8, 8x4, 32x16);
  frame index = `floor(startFrame * nx*ny)`, **counted from the top-left, row-major** (verified with a contact sheet:
  glows land on glow tiles, Ripple lands on the expanding-diamond outline, spot_01 on the pink wedge).
- 25 effects: `fx_lane_{default,critical,critical_flick}`, `fx_note_{normal,critical_normal,flick,critical_flick,long,critical_long,trace,critical_trace}_{gen,aura,flash}` (not all combos exist),
  plus hold ones: `fx_note_{,critical_}long_hold_gen`, `..._hold_gen_aura`, `..._hold_via_aura`, `fx_note_hold_aura`.
  26 systems are `loop:true` (hold effects) — need an end time from the slide.

### Camera model (derived from LANE constants)
`(yj - vpY) / laneW` = 7.18 lane-units => pinhole camera ~7.18 lane-widths above the ground (horizon at vpY).
Ground point at depth Z: `s = D/(D+Z)`, `x = W/2 + X*laneW*S*s`, `y = a + (b - Y*laneW*S)*s` with `a=H/2+oy+(vpY-588)*S`, `b=(yj-vpY)*S`.
`D = 7.18/rho`, rho = ground foreshortening, **assumed 0.40** (=> D ~ 18).

## 5. HIT EFFECTS — design + status

### Design
`MMWFX` = stateless Unity-particle emulator. For an instance `{fx, t0, X, wx, seed}` and time `tc`:
 per system -> deterministic spawn schedule (bursts + rate, seeded RNG per particle) -> integrate motion from age 0 to age with fixed dt
 (velocity, limit-velocity dampening, force, gravity) -> evaluate over-lifetime curves/gradients -> draw by renderer mode:
 - mode 2 horizontal: textured quad on the ground plane, drawn as per-row affine strips (true perspective)
 - mode 0 billboard: screen-facing quad scaled by depth
 - mode 1 stretch: quad stretched along projected velocity
 additive blend = `globalCompositeOperation='lighter'`; tint via multiply on an offscreen tile.
Note type -> effect files mapping lives in `fxSet(n)` in hud.html.

### Status board
- [x] engine written (`dev/mmwfx.js`) and injected into hud.html (`python dev/inject.py`, between the MMWFX BEGIN/END markers)
- [x] glue in hud.html (`dev/glue.js` is the readable copy; hud.html holds the live one between MMWFX GLUE markers): `fxCam`, `fxNames` (note -> files),
      `drawMmwFx`; `drawStage` uses it when `o.fxstyle==='mmw'` and `MMWFX.ready`, else the old `drawFx`
- [x] UI: "Hit effect style" (MMW particles / Simple) + "Hit effect scale"; atlas + 25 JSONs load async at startup from `/assets/mmw/effects/0/`
- [x] verified headless on `dev/test.sus` (tap, crit tap, flick, crit flick, trace, slide + crit slide with tick): no page errors, all 25 effects load,
      style switch / scale / checkbox all redraw
- [x] hold (slide) loop effects: `*_hold_gen` + `hold_aura`/`*_hold_gen_aura` follow the slide's lane position (`holdPos`), end at `h.end`; ticks use `*_hold_via_aura`
- [ ] orbital velocity (4 systems), rotationOverLifetime check, speedModifier 1.75 (4 systems)
- [ ] calibrate world scale + foreshortening against a real PJSK screenshot/video (looks plausible, not measured)
- [x] beams scale with note width: engine flags `s.beam` systems (lane pillar `fx_lane_*` + tall billboards such as `aura`); glue passes `wb` = note width in lanes (billboards previously ignored width entirely)
- [x] perf pass: per-particle init cache, tint-sprite cache, coarser integration (1/45 s), culling of faint/offscreen/tiny particles, no per-row clip (rotated quads are pre-rotated into a small texture),
      adaptive row count for ground quads, optional half-res "Fast hit effects (preview)" layer (export always renders full quality). JS compute is now ~1-2 ms/frame; what remains is canvas fill
      (dense chart `dev/stress.sus`: ~3000 drawImage / 12M px per frame, mostly ground glows `glow_02/03`, `Ripple_*`). Tools: `dev/bench.py`, `dev/prof.py`
- [x] flick direction: left/right flicks lean their `*_flick_flash` + `*_flick_aura` effects by `FX_FLICK_TILT` (30 deg, UNVERIFIED) via `inst.tilt` (engine rotates positions/velocities about the depth axis); up flicks stay vertical
- [x] via/tick effects now fire for every combo-giving tick (`STAGE.vias`: any `*Tick*` archetype with WEIGHT>0, not Fake), including Ignored/Attached/Transient ones that have no sprite. `STAGE.ticks` (sprites) is unchanged
- [x] bug: quads reaching behind the camera (lane glow starts 20 units back) broke the screen-range maths and hid the part above the judge line; depth is now clamped
- [ ] compare pillars with reference footage: real hits show wide, bright, long coloured light pillars; ours are fainter (check lane fx colour/blend, aura sizes, `startColor` tint per note type, and `FX_RHO`)
- [ ] perf ideas left: merge/skip heavily overdrawn glows, quarter-res for soft glows only, WebGL renderer
- [ ] the lane glow (`fx_lane_*`, 70 units long, centred 15 ahead) also lights the strip *below* the judge line; that follows the data, unverified vs the game
- note: the long slide "wedge" seen in screenshots is the slide connector ribbon, not an effect

### Assumptions to verify (not known, chosen by me)
1. 1 Unity unit = 1 lane width. (ripple size 6.97*0.5 = ~3.5 lanes)
2. Camera foreshortening rho = 0.40 (`FX_RHO`); height scale = same px/unit as lateral.
3. Effect X-scale for wide notes = `max(1, widthInLanes/2)`; lane fx width = note width.
4. Note->effect mapping (tap/flick/long/trace -> which JSON files) is guessed from file names.
5. Rotation-over-lifetime values are degrees/second.
6. limitVelocity `dampen` applied per-frame at 60 fps equivalence.

## 6. How to test (headless, no user needed)
```
python dev/fxshot.py [chart] [t1 t2 ...]   # serves hud.html, loads dev/test.sus (synthetic SUS covering every note type), screenshots -> dev/shots/
# NB: when setting frames by hand use curF = t*FPS + opts().offset, otherwise no hit is on screen
```
(needs `playwright` + chromium, which exist in the sandbox; ffmpeg present.)

## 7. File map (things I added)
- `PROGRESS.md` — this file
- `dev/mmwfx.js` — engine source (was mistakenly left in the repo root; moved); `dev/inject.py` — injects it into hud.html; `dev/glue.js` — readable copy of the glue; `dev/fxshot.py` — headless screenshotter; `dev/bench.py` / `dev/prof.py` — frame-time benchmark / CPU profile (`dev/stress.sus` = dense chart); `dev/test.sus` — test chart
- `hud.html.orig` — hud.html as it was at the start of session 2 (engine not yet injected)