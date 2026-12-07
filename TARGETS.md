# Phase 1 Acceptance Criteria & Physical Targets (`TARGETS.md`)

All items below define testable, observable pass/fail criteria comparing **Before (`bench-baselines/phase0-before/`)** vs **After** on real GPU (`Intel(R) UHD Graphics 0x0000A7A8` + user's verification devices), without guessing metrics or dropping default visual fidelity.

---

## 1. Water & Hydrology Targets

### 1.1 River & Lake Surface (`river_near`, `river_mid`, `river_far`, `river_10s.mp4`)
- [ ] **Spline-Following Mesh & Flow UV/Velocity Field:** Water UVs and flow vectors follow `getStreamCenterX(z)` tangent downstream (`N -> SE` toward Mirror Lake), decelerating at wide pools and accelerating around bridge pilings, stepping stones, and rocks (2-phase dual-scroll flow advection — zero visible UV stretch or pulsing loop seams).
- [ ] **Single-Copy Scene Color & Depth:** Opaque world color + depth copied **once per frame** into shared targets (`RenderTarget` / depth texture) before transparent water draw; zero per-mesh `Reflector`/`Refractor` sub-render explosions.
- [ ] **True Beer-Lambert Depth Absorption & Visible Riverbed:** Shallow banks (`depth < 0.25 m`) feather cleanly to transparent (`alpha -> 0`), revealing riverbed gravel/rocks/lilies/fish with zero hard geometry intersection line against stepping stones or bridge legs; deep pockets absorb red/green exponentially toward rich teal/jade.
- [ ] **Clean Screen-Space Refraction:** Refracted riverbed & stepping stone legs show wave-normal UV distortion clamped via depth-masking so above-water pixels **never** bleed into the refraction sample.
- [ ] **Reflections, Fresnel & Glints:** Dynamic PMREM environment reflection from procedural sky/sun (plus optional near-field planar/screen-space reflection on `high/ultra`) modulated by physical Schlick Fresnel (`F0 = 0.02`); micro-facet normal detail yields crisp sun glints with MIP/distance roughness attenuation (zero sub-pixel aliasing shimmer in `river_far`).
- [ ] **Dynamic Foam & Hero/Duck Wakes:** Continuous organic shore contact foam from depth gradient (`waterDepth < foamWidth`), obstacle wrap foam around stepping stones/pilings, fast-water crest foam in rapids, plus interactive wake rings/trail where the hero or ducks move through water.
- [ ] **Wet Surroundings:** Terrain banks, stepping stones, waterfall boulders, and bridge pilings within capillary/splash height (`<= +0.45 m` above local waterline) darken physically (`albedo * ~0.58`) and drop roughness (`<= 0.18`) for visible damp sheen catching sky/sun specular.

### 1.2 Waterfall (`waterfall_near`, `waterfall_mid`, `waterfall_far`, `waterfall_10s.mp4`)
- [ ] **Flush Crest Seat (Zero Terrain Clipping):** Waterfall lip mesh recessed cleanly into the `amphitheaterNotch` spillway (`(49.5, -24.6)`) with curved lip profile and foamy crest transition — zero dark terrain triangles poking through the water sheet (`waterfall_near.png` bug fixed).
- [ ] **Gravity-Accelerated Multi-Layer Cascade:** Inner rocky wet chute + mid-speed striated sheet + outer fast frothy streaks accelerating down the fall (`v ~ sqrt(2gh)` UV velocity profile), with noisy alpha edge breakup and rock-deflection ribbons so it reads as falling turbulent water rather than a flat pastel rectangle.
- [ ] **Boil Plunge Pool & Soft Half-Res Mist/Spray:** Concentrated whitewater boil dome + radial surface current push + persistent advected foam plume flowing out of Whispering Pond, surrounded by depth-softened animated sprite/ribbon mist & droplet spray rendered cleanly (no boxy circular smudge puffs on rocks; soft depth fade against cliff geometry).
- [ ] **Wet Canyon Gorge:** Flanking boulders and cliff wall visibly glistening wet in splash zone.

### 1.3 Underwater View & Volumetric Look (`underwater_pond`, `underwater_lake`, `underwater_10s.mp4`)
- [ ] **Double-Sided Surface & Snell's Window:** Water surface renders cleanly from beneath (`DoubleSide`), displaying total internal reflection outside the `~48.6°` critical cone and refracted sky/sun/lilies inside **Snell's Window**.
- [ ] **Underwater Fog, Caustics & Camera:** When camera enters `y < WATER_LEVEL (-1.15)` (either via Photo Mode OR plunging third-person orbit pitch), apply blue-teal underwater exponential depth fog, projected scrolling riverbed caustic bands, subtle upward light rays (`high/ultra`), and muted underwater low-pass audio. Floating stepping stones visually sit on bedrock pillars/talus rather than hovering in mid-air (`underwater_lake.png`).

### 1.4 Positional Water Audio (`soundscape.ts`)
- [ ] **Stereo Positional Waterfall (`PannerNode`):** Waterfall positioned in 3D space at `(49.5, WATER_LEVEL + 2.0, -24.6)` with directional distance rolloff, low-end plunge rumble + high-frequency spray fizz layers, subtle canyon `ConvolverNode` reverb tail, and directional camera orientation panning.
- [ ] **River Bed & Splash Cues:** Dynamic stream proximity bed following nearest river spline point (`getStreamCenterX(z)`), distinct plunge-entry splash, wading leg slosh, and wet exit drip footsteps.

---

## 2. Character Animation Targets

### 2.1 Grounded Running & Locomotion (`running_before`, `running_10s.mp4`)
- [ ] **Zero Foot Sliding (<= `0.03 m` / `3 cm` per stance phase):** Match horizontal character speed, locomotion blend weights (`Idle <-> Walking_A <-> Running_A`), and dynamic gait scale cleanly (either calibrating gameplay cruise/sprint speed curves & stride amplification cleanly or re-timing stride loops) so planted shoes stay pinned to ground across walk, cruise run, sprint, and stopping.
- [ ] **Phase-Synchronized State Machine:** Switching `Idle -> Walk -> Run -> Stop` or turning `180°` preserves normalized contralateral gait phase (`phi in [0, 1)`) and adds smooth turn/start/stop damping (`0.14–0.22s` blend window) — zero foot/ankle teleport pops.
- [ ] **Analytic 2-Bone Leg IK & Terrain/Slope Conform:** Runtime 2-bone IK (`upperleg -> lowerleg -> foot`) queries actual walkable terrain/bridge/stone height beneath both feet cleanly (handling both KayKit `41`-bone normalized names `upperlegl/r` and Quaternius `29/31`-bone names `UpperLegL/R`) so feet plant flat on riverbanks, bridges, and boulders without hovering or sinking.
- [ ] **Weighty Secondary Motion & Phase Footsteps:** Subtle inward banking lean into sharp turns, forward lean proportional to horizontal acceleration, additive breathing curve during idle (`AdditiveAnimationBlendMode`), and footsteps/splash audio triggered at actual clip foot-plant phase crossings (`Left` & `Right` contact frames), not a blind timer.

### 2.2 Weighty Tree Chopping & Contact Impact (`chopping_before`, `chopping_10s.mp4`)
- [ ] **Upper-Body Masked Chop Layer:** Chop swings mask only `spine/chest/shoulders/arms/head` (filtered `AnimationUtils` bone-masked clip) so legs remain planted or smoothly adjust stance without locking feet; right hand + axe align tightly to weapon socket.
- [ ] **Exact Contact-Frame Hit Registration:** Damage, trunk shader flash/decal notch, radial spring-damped trunk recoil bend away from strike vector, directional bark chip/leaf particles, stereo axe-wood chop/crack sound, `2–3` frame hit-stop (`~35 ms`), and crisp camera micro-impulse all fire **only when the blade passes peak contact phase** (not at button-press `t = 0`).
- [ ] **Weighted Tree Felling:** Final blow drives a realistic gravity-accelerating fall hinge perpendicular to swing direction with canopy leaf shower, ground thud impulse, and synchronized log spawn.

### 2.3 Lifeless-to-Natural Sitting (`sitting_before`, `sitting_10s.mp4`)
- [ ] **Multi-Phase Sit State Machine (`Approach -> Align -> SitDown -> SitIdle -> StandUp`):** Clicking sit (`E` near smart seats or `C` on ground) blends through a dedicated sit-down transition -> grounded breathing idle -> smooth stand-up without instant crouch popping across **all 6 heroes** (synthesizing procedural/retargeted sit-down/idle/stand-up pose tracks cleanly for `traveler` & `mascot` that currently lack `Sit_Floor_Idle`!).
- [ ] **Smart Seating Objects Placed in World:** Interactable seats at Gazebo bench, Inn/Village wooden bench, Campfire sitting logs, Mirror Lake dock edge, and Shrine/Stone step — hero walks smoothly to the seat anchor, rotates facing outward, aligns hip height accurately onto cushion/log top (no intersecting thighs or floating pelvis), and returns cleanly to locomotion on movement input.

---

## 3. Performance, Quality Tiers & Licensing Targets

- [ ] **Feature Flag & Tier Isolation (`PERF_FLAGS.*`):** Every water & animation subsystem has an explicit toggle flag, one-feature-per-commit history, and graceful degradation across `low` / `medium` / `high` / `ultra`.
- [ ] **Measured Pass Budgets & Laptop Parity Trade-Off Disclosure:**
  - Every new pass reports isolated GPU ms on **Intel UHD (`0x0000A7A8`)** (`perfHarness.ts`) before & after.
  - Because our measured Phase 0 Intel UHD baseline (`1280x720`, `quality: high`, `renderScale: 1.0`) is **`41.1 ms p95` (`spawn`) / `43.0 ms p95` (`densest_area`)**, added water/IK/post features on **`high`** are strictly capped to **`<= +2.0 ms GPU`** (`RenderPass + Post` budget net increase minimal via single shared opaque depth/color copy + half-res mist), while **`medium`** / **`low`** presets trim reflection/SSR/mist resolution so laptops stay as smooth as possible (exact FPS target vs `16.6 ms` laptop goal requires separate geometry/render pass cuts on `perf-overhaul`, or tuning default `renderScale`).
- [ ] **No Visual Regression (Hard Parity):** Zero black Kuwahara NaN dot artifacts (`painterlyPost.glsl.ts`) introduced on water highlights or backlit foliage.
- [ ] **Zero Unlicensed Assets (`ASSET_LICENSES.md`):** Every downloaded audio clip, normal/foam texture, or Mixamo/CC0 motion clip documented with exact URL/author/license before commit.

---

## 4. Open Questions & Reference Request for User (Sign-off Needed Before Phase 5)

1. **Visual & Animation References:** Do you have any reference screenshots, photos, or YouTube clips for the target **river**, **waterfall**, **underwater look**, or **chop/sit feel** (e.g., *Breath of the Wild* / *Tears of the Kingdom*, *Genshin Impact*, *Kena: Bridge of Spirits*, *Valheim*, or a realistic nature video)?
2. **Foot-Slide Speed Calibration Choice:** Right now KayKit `Running_A` covers `~2.71 m/s` at `1.0x` speed while `HeroController` sprints at **`9.4 m/s`** (`3.47x` faster!). To eliminate foot sliding while keeping gameplay responsive, do you prefer:
   - **(A - Recommended)** Calibrate run/sprint speeds + stride curve cleanly (~`2.4 m/s` walk, `5.4 m/s` run, `7.2 m/s` sprint — with crisp `1.3x–1.55x` cadence modulation AND subtle stride-length stretch in procedural IK) so feet plant accurately **zero-slide** while feeling snappy?
   - **(B)** Keep `9.4 m/s` top sprint speed and synthesize/amplify hip/leg stride arc + speed up cadence heavily? *(Feels slightly arcade/cartoonish at `9.4 m/s`, whereas `~6.8–7.2 m/s` looks weighty and realistic.)*
3. **Budget Acceptance on Intel UHD (`0x0000A7A8`):** Baseline on your Intel UHD iGPU at `1280x720 High` is already `41.1 ms p95` (`~24 FPS`). Should we keep full visual parity at `High` (`~<= +2.0 ms` water/animation net GPU cost) and put half-res water reflection / lower-res mist on `Medium`/`Low`, or also optimize default water/sky/terrain passes to claw back ms toward `16.6 ms`?
