# Phase 0 Baseline Reconnaissance (`RECON.md`)

**Branch / Commit at Recon:** `perf-overhaul` @ `5734cc7` (read-only audit; zero `src/` edits made in Phase 0)  
**Renderer & Engine Stack:** `THREE.WebGLRenderer` (`three@0.187.0`, `THREE.REVISION = "187"`), `EffectComposer` post stack, `cannon-es@0.20.0`, React/TypeScript/Vite.  
**Hardware Reality Note:** This dev workstation has **no dedicated GPU** — only integrated **Intel(R) UHD Graphics (`0x0000A7A8` Direct3D11 vs_5_0 ps_5_0)** on Windows 11 with 16 GB RAM. High-tier dedicated GPU (`<= 8.3 ms`) and mobile (`<= 33.3 ms`) targets cannot be measured locally; all GPU timings below were collected in headless Chromium over real ANGLE D3D11 hardware WebGL (`isSoftwareGl: false`, `gpuTimerQuerySupported: true`, `1280x720`, `dpr: 1`, `quality: "high"`, `renderScale: 1.0`, `shadows: true`, `painterlyIntensity: 0.62`). *(Note: an earlier SwiftShader pass was used solely to dump static skeleton/stream metadata into `phase0-telemetry.json`; no SwiftShader frame times are reported as performance.)*

---

## 1. Renderer, Post Stack & Performance Baseline

### 1.1 Renderer & Composer (`src/engine/GameEngine.ts`, `src/core/postprocess.ts`)
- **Renderer (`src/engine/GameEngine.ts:151-171`):** `new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: false })`, `ACESFilmicToneMapping`, exposure `1.08`, `PCFShadowMap`. **Decision per Hard Rule 3:** Keep `WebGLRenderer`.
- **Render Target & Post Pipeline (`src/core/postprocess.ts:1-179`):** `EffectComposer` backed by a `HalfFloatType` color render target with attached `UnsignedIntType` `DepthTexture`:
  1. `RenderPass` (main scene + sky + terrain + instanced grass/trees + water + particles)
  2. `PainterlyPostPass` (`src/shaders/painterlyPost.glsl.ts` — 25-tap isotropic/directional Kuwahara brush filter + subtle edge ink)
  3. `UnrealBloomPass`
  4. `SMAAPass`
  5. `OutputPass`
- **No Shared Scene-Color / Scene-Depth Copy Today:** `water.glsl.ts` does **not** sample the opaque scene depth texture or opaque color buffer; water depth, foam, and underwater distortion are currently 100% fake noise approximations.
- **Photo Mode Freeze (`src/engine/GameEngine.ts:895-910`):** When `mode === 'photo'`, `this.simTime` stops advancing and `this.world.water.update()` is skipped (water ripples/waves freeze in Photo Mode).

### 1.2 Real-GPU Baseline Timings (Intel UHD `0x0000A7A8`, `bench-baselines/phase0-before/phase0-uhd-perf.json`)

| Route | `frameMs` p50 / p95 / max | `cpuTotalMs` p95 | `gpuTotalMs` p50 / p95 / max | Draw Calls / Tris | Heap (MB) / LongTasks |
|---|---:|---:|---:|---:|---:|
| `spawn` | `37.2` / **`41.1`** / `47.6` | `13.7` (`renderSubmit 11.5`, `particles 1.1`, `animals 1.0`, `cannon 0.5`) | `36.601` / **`38.482`** / `40.998` | `1559` / `11,729,313` | `214.58` (0 growth) / `0` |
| `densest_area` | `39.3` / **`43.0`** / `54.2` | `13.1` (`renderSubmit 11.1`, `animals 0.9`, `particles 0.9`, `cannon 0.4`) | `38.451` / **`41.107`** / `43.114` | `1185` / `10,498,705` | `214.58` (0 growth) / `0` |

Per-pass GPU breakdown on `spawn` (mean / p95 ms):
- `RenderPass`: `29.295` / `31.183` ms (on `densest_area`: `31.309` / `33.966` ms)
- `PainterlyPostPass`: `4.814` / `5.192` ms
- `SMAAPass`: `1.338` / `1.434` ms
- `UnrealBloomPass`: `0.688` / `0.736` ms
- `OutputPass`: `0.279` / `0.298` ms

> **Budget Reality Flag:** At `1280x720`, `quality: high`, `renderScale: 1.0`, Intel UHD iGPU already runs at **`41.1–43.0 ms p95`** (~23–24 FPS), exceeding the `16.6 ms` laptop target before adding new water/animation passes. Any added GPU pass (scene opaque/depth copy, refraction, half-res mist, wetness IBL) must have tight pixel budgets, conditional execution when water is off-screen, and explicit `low/medium/high/ultra` tiers.

### 1.3 Packages Verified in `node_modules` & `npm view`
- Installed: `three@0.187.0` (`REVISION = "187"`), `@types/three@0.187.0`, `cannon-es@0.20.0`, `meshoptimizer@1.1.1` (npm `1.3.0`), `@dimforge/rapier3d-compat@0.12.0` (npm `0.21.0`), `lucide-react@0.546.0`, `motion@12.23.24`.
- Not installed (verified on npm): `stats-gl@4.2.3`, `three-mesh-bvh@0.10.0`, `three-vat@5.0.2`, `@gltf-transform/cli@4.5.1`.
- Confirmed in `node_modules/three`:
  - `three/examples/jsm/objects/{Water,WaterMesh,Water2,Water2Mesh,Sky,SkyMesh,Reflector,Refractor,ReflectorForSSRPass}.js` (`Water` & `Water2` are WebGL; `WaterMesh` & `SkyMesh` require `WebGPURenderer` / `three/webgpu` `NodeMaterial`).
  - `three/examples/jsm/animation/CCDIKSolver.js`
  - `three/src/animation/{AnimationAction,AnimationClip,AnimationMixer,AnimationUtils}.js` (`AdditiveAnimationBlendMode`, `AnimationUtils.makeClipAdditive`, `AnimationUtils.subclip`, `action.crossFadeTo`, `action.syncWith`, `action.setEffectiveWeight`, `action.setEffectiveTimeScale`).
  - **API Trap Verified:** `AnimationMixer` has no bone-mask parameter; partial-body mixing requires filtered cloned sub-clips (keeping only upper-body/lower-body `tracks`) or additive clips. Also `Water2` spawns full internal `Reflector` + `Refractor` sub-passes per mesh, which would multiply draw calls by `~3x` (`1559` -> `~4600` draws) if dropped in naively!

---

## 2. Water Reconnaissance

### 2.1 Hydrology & Basins (`src/utils/noise.ts`, `phase0-telemetry.json`)
- Constant `WATER_LEVEL = -1.15`.
- Carved riverbed depth in stream/Whispering Pond/plunge/Mirror Lake (`computeHeightCoreInto`): `bedY = -2.53` (`depth = 1.38 m` uniform across `z = -24..240`, shallowing slightly near `z = 300` to `1.363 m`).
- Stream spline `getStreamCenterX(z)`:
  - `z = -24` (falls plunge): `centerX = 43.8`
  - `z = -18` (Whispering Pond): `centerX = 47.02`
  - `z = 2` (Wooden Bridge): `centerX = 56.71`
  - `z = 14` (Stepping Stones): `centerX = 60.31`
  - `z = 40..240` (curves east into Mirror Lake `[228, 145]`): `centerX = 59.12 .. 214.28`
- Horseshoe cliff notch (`amphitheaterNotch`) behind Whispering Falls around `(60, -33)`.

### 2.2 Stream, Lake & Waterfall Meshes/Shaders (`src/world/water.ts`, `src/shaders/water.glsl.ts`)
- **River (`water.ts:1-894`):** Single `PlaneGeometry(78, 450, 56, 180)` shifted sideways by `getStreamCenterX(z)` — **not** aligned so UVs follow bank tangents! Shader scrolls straight along `vWorldPos.z`.
- **Mirror Lake:** `CircleGeometry(66, 64)` centered at `(228, 145)` sharing the same `ShaderMaterial`.
- **Water Surface Shader (`src/shaders/water.glsl.ts:1-112`):**
  - Vertex: 3 coarse global sine waves (`vWaveHeight`, `vWaveNormal`).
  - Fragment: **Zero depth buffer read**, **zero refraction**, **zero real environment/SSR/cubemap reflection**, **single-sided `FrontSide`** (completely invisible when looking up from underwater, as confirmed in `underwater_pond.png`, `underwater_lake.png`, `underwater_10s.mp4`), fake procedural noise depth/caustics, uniform milky pastel cyan fill (`alpha ~ 0.84–0.95`), hard polygonal intersections with stepping stones/bridges/ducks (`river_near.png`), and harsh far-distance shimmer when waves alias cleanly into grazing pixels.
- **Waterfall (`water.ts:260-337`):**
  - 3 curved `createCascadeSheetGeometry` rectangular `PlaneGeometry` sheets (`14x22` segs) at `[50.1..49.45, WATER_LEVEL + 4.75..4.9, -24.9..-24.35]`, `fallAngle = -0.91`.
  - Linear `vUv.y + uTime * uScrollSpeed` scroll (no `v = sqrt(2gh)` gravity acceleration!).
  - Top lip clips visibly against dark terrain triangles (`waterfall_near.png`).
  - **Particles (`water.ts`):** `28` `InstancedMesh` flat billboard puffs (`softParticleMap`) look like blurry circular smudge disks over boulders (`waterfall_near.png`), plus `3` flat `DoubleSide` white ripple rings (`waterfall_mid.png`).
- **Wet Surroundings (`src/shaders/terrain.glsl.ts:175`):** `wetShore` only applies subtle flat albedo darkening inside `streamCarve`; zero wet porosity darkening/roughness drop (`specular/Fresnel sheen`) on shoreline rocks, waterfall cliff, bridge pilings, or hero boots. Surrounding boulders in `waterfall_near.png` look dry matte olive-green.
- **Lighting & Sky Reflections (`src/world/sky.ts`, `src/shaders/sky.glsl.ts`):** Custom procedural painted sky dome + sun/moon/stars (`DirectionalLight` `2048x2048` shadow frustum `d = 38`, `HemisphereLight`), **no PMREM scene environment map generated yet** for water/wet-rock PBR reflections.
- **Underwater & Post Artifacts:**
  - `CameraRig` (`src/core/camera.ts`) keeps third-person camera near/above ground height; underwater view shows zero water surface underside (`underwater_pond.png`), zero blue-teal Beer absorption/fog, zero caustic shafts, and zero refraction/Snell's window. Floating stepping stone bottoms are blatantly visible in `underwater_lake.png`.
  - **Pre-existing D3D11 Post-Pass Artifact Observed (`sitting_before.png`, `chopping_before.png`, `river_mid.png`):** Backlit amber/yellow grass & flower tips exhibit dark black 1-pixel NaN/kuwahara speckles under `PainterlyPostPass`. We should guard luminance/variance clamps carefully so water highlights/foam don't trigger black NaN dots.

### 2.3 Water Audio (`src/audio/soundscape.ts:168-183`)
- Uses a single procedural mono pink-noise + `BiquadFilterNode` (`waterGain`) driven by scalar nearest-distance to stream/lake/falls.
- Missing: stereo `PannerNode` positional waterfall source, facing/occlusion filtering, dual-band plunge bass roar + high-frequency spray fizz, wading splash/exit drip cues, underwater low-pass muffling, and optional canyon `ConvolverNode` impulse.

---

## 3. Character & Animation Reconnaissance

### 3.1 Playable Character Rigs (`public/models/heroes/*.glb`, `hero-kinematics.json`)
> **Critical Three.js API Detail Verified:** `GLTFLoader` (`PropertyBinding.sanitizeNodeName`) strips dots (`.`) from Blender bone names at load time (`foot.l` -> `footl`, `UpperLeg.L` -> `UpperLegL`). All bone masks and IK solvers MUST match sanitized runtime names (or normalize dots/case defensively).

| Hero GLB | Raw Height / `normScale` | Bones | Rig Family & Leg FK Chain (Sanitized) | Upper Arm / Weapon Slot Bones | Knee/Foot IK Helpers Present in GLB | Key Embedded Clips (`Duration`, `estNaturalClipSpeed` @ `normScale`) |
|---|---|---:|---|---|---|---|
| `ranger.glb` | `2.2513` / `0.7729` | 41 | KayKit: `hips -> upperlegl/r -> lowerlegl/r -> footl/r -> toesl/r` | `spine -> chest -> upperarml/r -> lowerarml/r -> wristl/r -> handl/r -> handslotl/r` | Yes: `kneeIKl/r`, `IK-footl/r`, `IK-toel/r`, `heelIKl/r`, `control-*-rolll/r` | 23 clips: `Idle` (`1.067s`), `Walking_A` (`1.067s`, **`0.532 m/s`**), `Walking_B` (`1.067s`, `0.502 m/s`), `Running_A` (`0.800s`, **`2.707 m/s`**), `Running_B` (`1.067s`, `1.595 m/s`), `1H_Melee_Attack_Chop` (`1.067s`), `Sit_Floor_Idle` (`4.000s`), `Dodge_Forward` (`0.400s`), `Jump_*` |
| `mage.glb` | `3.0029` / `0.6727` | 41 | Same KayKit 41-bone skeleton | Same | Same | 23 clips: `Walking_A` (**`0.463 m/s`**), `Running_A` (**`2.356 m/s`**), `Running_B` (`1.388 m/s`), `Sit_Floor_Idle` (`4.00s`), `Spellcast_*` |
| `knight.glb` | `2.4666` / `0.7622` | 41 | Same KayKit 41-bone skeleton | Same | Same | 23 clips: `Walking_A` (**`0.525 m/s`**), `Running_A` (**`2.669 m/s`**), `Running_B` (`1.573 m/s`), `Sit_Floor_Idle` (`4.00s`), `Block` (`1.067s`) |
| `barbarian.glb` | `2.3978` / `0.7840` | 41 | Same KayKit 41-bone skeleton | Same | Same | 23 clips: `Walking_A` (**`0.540 m/s`**), `Running_A` (**`2.746 m/s`**), `Running_B` (`1.618 m/s`), `Sit_Floor_Idle` (`4.00s`) |
| `traveler.glb` | `2.8562` / `0.5952` | 31 | Quaternius: `Hips -> UpperLegL/R -> LowerLegL/R -> FootL/R` *(Note: `FootL`/`FootR` sibling under `Root` alongside `UpperLegL`! Verify hierarchy before IK)* | `Abdomen -> Torso -> ShoulderL/R -> UpperArmL/R -> LowerArmL/R -> FistL/R` (`Fist1/2`, `Thumb1/2`) | `PoleTargetL/R` (No dedicated FK/IK foot roll set; **no Sit/Duck clip**) | 11 clips: `Idle` (`3.125s`), `Walk` (`1.250s`, **`1.191 m/s`**), `Run` (`0.875s`, **`2.598 m/s`**), `Dagger_Attack` (`0.750s`), `Dagger_Attack2` (`1.250s`), `Roll` (`1.000s`) |
| `mascot.glb` | `3.5516` / `0.4392` | 29 | Quaternius variant: `Hips -> UpperLegL/R -> LowerLegL/R -> FootL/R` | `Abdomen -> Torso -> ShoulderL/R -> UpperArmL/R -> LowerArmL/R -> FistL/R` | `PoleTargetL/R`; has `Duck` (`2.083s`), **no `Sit_Floor_Idle`** | 12 clips: `CharacterArmature|Idle` (`2.083s`), `Walk` (`1.250s`, **`0.885 m/s`**), `Run` (`0.708s`, **`2.213 m/s`**), `Punch` (`1.083s`), `Duck` (`2.083s`) |

- **Root Causes of Foot Sliding (`src/physics/controller.ts`, `src/characters/gltfHero.ts:548-609`):**
  1. `HeroController` moves walk at **`5.4 m/s`** and sprint/run at **`9.4 m/s`**, while KayKit `Walking_A` animates a **`0.53 m/s`** natural stride and `Running_A` animates **`2.71 m/s`**. `gltfHero.ts` clamps `timeScale` to `0.72..1.55` / `0.85..1.6` (max ~`4.3 m/s` effective stride animation vs `9.4 m/s` capsule velocity -> **`~5.1 m/s` to `6.7 m/s` continuous foot skate!**).
  2. Transitions use `crossFadeTo(..., 0.16, false)` with **zero locomotion phase matching** (left-foot vs right-foot contact phase resets to 0 on idle/walk/run swaps -> visible ankle snaps/pops).
  3. Zero analytic 2-bone leg IK or slope foot alignment -> feet float on steep riverbanks or sink into stairs/bridges/rocks.
  4. Zero banking lean into turns, zero acceleration pitch, zero breathing additive idle.
- **Root Causes of Weightless Footsteps (`src/characters/hero.ts:213-222`):** Footstep sounds trigger from a disconnected `Math.sin(gaitPhase)` timer instead of actual clip contact phases (`time % duration`), so audio steps miss visible shoe plants.
- **Root Causes of Weightless Tree Chopping (`src/engine/GameEngine.ts:1047-1074`, `src/world/harvesting.ts`, `src/characters/gltfHero.ts`):**
  1. Pressing `F` / LMB plays `triggerAction('chop', 0.42)` while the `1H_Melee_Attack_Chop` clip is `1.0667 s` (`handLowestTime ~ 0.871 s`!) -> animation cuts off or accelerates awkwardly and has **zero upper-body bone mask**, locking lower-body run legs during swing!
  2. `GameEngine.ts:1066` invokes `harvesting.chopNearestTreeOrRock(...)` **on the exact button-press frame** — damaging the tree during windup BEFORE the axe blade touches the trunk!
  3. Zero hit-stop (2–3 frame freeze on contact), zero camera micro-impulse, zero radial trunk bend/shake (`chopping_10s.mp4` cuts to a scripted `(t*t)*(PI*0.47)` fall tilt and only spawns `cannon-es` log drops after `0.95 s`).
  4. No axe blade arc ribbon or anisotropic bark chip burst aligned with hit normal.
- **Root Causes of Lifeless Sitting (`src/characters/gltfHero.ts`, `src/world/landmarks.ts`, `src/world/villageStructures.ts`, `src/world/buildingSystem.ts`):**
  1. Pressing `C` while stationary snaps immediately via crossfade into `Sit_Floor_Idle` (`Duck` on `mascot`, `Idle` fallback on `traveler` since `traveler` lacks any sit/duck clip!) anywhere on terrain — zero sit-down or stand-up transition clips, zero knee bend onto logs/steps (`sitting_before.png`, `sitting_10s.mp4`).
  2. Zero smart-object seating nodes (benches, camp logs, tavern/inn stools, pier edge, shrine step): cannot approach, align orientation/hip height, sit down cleanly, idle-breathe/fidget on a seat, or stand cleanly.

---

## 4. Captured Phase 0 Evidence (`bench-baselines/phase0-before/`)

All captures were run on real **Intel(R) UHD Graphics (`0x0000A7A8` D3D11)** at `seed=1337`, `timeOfDay=11.0`, `hero=ranger` and visually verified via `read_file`:

### Stills (`1280x720`)
- [river_near.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/river_near.png) — Bridge railing + stepping stones cutting opaque pale-blue surface; dry bank; black outlines/speckles on backlit grass blades.
- [river_mid.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/river_mid.png) — River bend, chalky grey `wetShore` bank, bright white updraft halo ring.
- [river_far.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/river_far.png) — Elevated vista over canopy showing washed-out turquoise ribbon + flat bloom hotspots.
- [waterfall_near.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/waterfall_near.png) — Frosted rectangular waterfall sheet; dark terrain triangles clipping through top lip; matte faceted green rocks; blurry white circular puffs.
- [waterfall_mid.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/waterfall_mid.png) — Plunge pool ducks/lilies inside thin concentric ripple rings; dry surroundings.
- [waterfall_far.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/waterfall_far.png) — Wide clearing view; blocky white ribbon behind canyon rocks.
- [underwater_lake.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/underwater_lake.png) — Looking upward beneath Mirror Lake (`y < -1.15`): surface 100% invisible (`FrontSide`), stepping stone slabs floating in mid-air.
- [underwater_pond.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/underwater_pond.png) — Looking upward beneath Whispering Pond: surface 100% invisible; ducks & lilypad hovering over tan basin; zero fog/rays.
- [running_before.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/running_before.png) — Hero sprinting down Sunlit Flower Meadow path (`9.4 m/s` vs `2.71 m/s` clip).
- [chopping_before.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/chopping_before.png) — Hero within `Chop Tree` prompt swinging axe toward sakura trunk (`timeOfDay 11:31`).
- [sitting_before.png](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/sitting_before.png) — Hero crouching into `Sit_Floor_Idle` next to lantern; black speckles visible in amber meadow grass at right.

### 10-Second Gameplay Clips (`960x540`, `25–30 FPS`, zero loading screen)
- [running_10s.mp4](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/clips/running_10s.mp4) — Clear sprint -> turn -> walk -> stop -> sprint showing extensive foot sliding & transition pops.
- [chopping_10s.mp4](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/clips/chopping_10s.mp4) — Multi-swing axe chops on sakura trunk (`Timber!`) showing early hit registration & rigid scripted fall.
- [sitting_10s.mp4](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/clips/sitting_10s.mp4) — Repeated `KeyC` floor-crouch toggles (`Sit_Floor_Idle` instant pop) beside lantern & pumpkins.
- [river_10s.mp4](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/clips/river_10s.mp4) — Footbridge & stepping-stone crossing wading in flat opaque water.
- [waterfall_10s.mp4](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/clips/waterfall_10s.mp4) — Whispering Falls plunge pool & frosted rectangular waterfall cascade from open shore.
- [underwater_10s.mp4](file:///C:/Users/shaur/antigravity/Brushwood-Wanderer-2026-11-30-c3095/bench-baselines/phase0-before/clips/underwater_10s.mp4) — Submerged Photo-Mode pan (`y = -1.78m < WATER_LEVEL -1.15m`) confirming invisible water underside & missing underwater lighting/fog.
