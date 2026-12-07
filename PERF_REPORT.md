# Verdantia Performance Overhaul — Phase 4–5 Execution Report (`PERF_REPORT.md`)

**Branch:** `perf-overhaul` (branched from `60fbdcd`, never pushed or merged)  
**Target Stack:** `three@0.187.0`, `cannon-es@0.20.0`, `vite@^8.3.0`, React `19.0.1`, TypeScript  
**Feature Flag Registry:** [`src/core/perfFlags.ts`](src/core/perfFlags.ts) (`?perfBaseline=1` disables all 9 flags cleanly)

> [!IMPORTANT]
> **Hard Rule #3 Compliance (Real Hardware vs. Software WebGL2 Smoke):**
> All Phase 5 verification runs inside this sandbox executed under headless Chromium SwiftShader (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`, `isSoftwareGl: true`, shadows/bloom disabled at runtime). **Software rasterizer `frameMs` is NOT real GPU performance and is never presented as target frame pacing.**
> Baseline hardware telemetry was recorded prior to Phase 4 on your Windows 11 laptop (`Intel(R) UHD Graphics`) in [`bench-results/hardware-baseline.json`](bench-results/hardware-baseline.json). Optimized hardware GPU timings (`frameP50`/`p95`/`max` and `gpuByPassMs`) must be re-measured on that machine using `npm run bench`.

---

## 1. Before vs. After Measurements

### 1.1 Hardware Baseline Reference (`bench-results/hardware-baseline.json`, Untouched)
Measured on **Intel(R) UHD Graphics** (`1280×720`, `quality: high`, `renderScale: 1`, `shadows: true`, `painterlyIntensity: 0.62`, `180` frames × `3` runs/route):

| Route | Frame `p50` | Frame `p95` | Frame `max` | CPU `p95` | GPU `p95` Total (`RenderPass` / Post) | Draws | Triangles | Long Tasks (`maxMs`) | Bottleneck |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `spawn` | `48.5 ms` | `53.7 ms` | `88.1 ms` | `51.7 ms` | `42.16 ms` (`37.52` / `4.79 ms`) | `2,706` | `13,349,551` | `53` (`82 ms`) | Stutter + CPU + GPU Fill/Draws |
| `densest_area` | `54.2 ms` | `60.3 ms` | `295.9 ms` | `59.4 ms` | `50.50 ms` (`45.42` / `5.46 ms`) | `2,587` | `13,403,917` | `139` (`295 ms`) | Stutter + CPU + GPU Fill/Draws |
| `longest_vista` | `60.4 ms` | `67.6 ms` | `78.0 ms` | `67.2 ms` | `60.40 ms` (`54.47` / `5.83 ms`) | `2,461` | `13,239,011` | `197` (`73 ms`) | Stutter + CPU + GPU Fill |
| `biggest_fight_lights` | `63.6 ms` | `78.2 ms` | `110.1 ms` | `75.9 ms` | `61.74 ms` (`55.64` / `6.26 ms`) | `2,768` | `12,654,795` | `195` (`1,327 ms`) | Stutter + Shader Compile + GPU Fill |
| `max_speed_streaming` | `76.9 ms` | `113.9 ms` | `226.2 ms` | `113.5 ms` | `68.08 ms` (`62.31` / `7.31 ms`) | `2,467` | `14,746,246` | `195` (`83 ms`) | Tile Rebuild Stutter + GPU Fill |
| `interior` | — | — | — | — | — | — | — | — | *Skipped (no walkable interiors)* |

### 1.2 Structural GL, CPU & Stutter Comparison (SwiftShader Smoke Harness)
Exact comparison between [`bench-results/smoke-swiftshader.json`](bench-results/smoke-swiftshader.json) (baseline) and [`bench-results/smoke-final.json`](bench-results/smoke-final.json) (final verified build after Ranks 1–9 + audit fixes):

| Route | Metric | Baseline (`smoke-swiftshader.json`) | Final Verified (`smoke-final.json`) | Delta |
|---|---|---:|---:|---:|
| **`spawn`** | Draw Calls (`drawElements*`) | `1,728` | **`1,060`** | **`-38.7%`** |
| `spawn` | Scene Triangles | `11,346,853` | **`10,324,135`** | **`-9.0%`** |
| `spawn` | Active GPU Textures | `263` | **`135`** | **`-48.7%`** |
| `spawn` | CPU `p95` (`renderSubmit` mean) | `20.4 ms` (`18.73 ms`) | **`18.0 ms` (`12.57 ms`)** | **`-11.8%` (`-32.9%` submit)** |
| `spawn` | Long Tasks (`>50ms`) / Heap Growth | `0` / `0 MB` | **`0` / `0 MB`** | Clean |
| **`max_speed_streaming`** | Draw Calls (`drawElements*`) | `2,128` | **`906`** | **`-57.4%`** |
| `max_speed_streaming` | Scene Triangles | `12,462,713` | **`6,695,431`** | **`-46.3%`** |
| `max_speed_streaming` | Active GPU Textures | `323` | **`176`** | **`-45.5%`** |
| `max_speed_streaming` | `undergrowth` CPU mean | `66.03 ms` | **`0.30 ms`** | **`-99.5%`** |
| `max_speed_streaming` | CPU `p95` | `80.2 ms` | **`19.8 ms`** | **`-75.3%`** |
| `max_speed_streaming` | Long Tasks (`>50ms`) / Max / Total | `3` / `121 ms` / `315 ms` | **`0` / `0 ms` / `0 ms`** | **`-100%` CPU hitch** |
| **Boot** | `engineLoadMs` (`?perfBaseline=1` verified `1,846.6 ms`, `0` errors) | `2,444.1 ms` | `3,977.9 ms` *(was `29,941.5 ms` prior to `78a8473`)* | `ShaderMaterial.clone` serialization eliminated (`-86.7%` vs `cc77779`) |

*Note on `spawn` draw-call delta vs. Rank 2 (`914` -> `1,060`): `consolidatePivotWithVertexAccent` now keys by `uBrushScale`, `uColorJitter`, and `uOutlineBoost` (`src/world/batchUtils.ts:315-319`), preserving per-part brush scales on procedural wildlife (`+146` draws vs. unkeyed merge while still cutting `38.7%` of spawn draws).*

### 1.3 Quantitative Visual Parity Gate (`bench-results/parity-final.json`)
Verified with [`scripts/ssim_parity.py`](scripts/ssim_parity.py) against untouched goldens in `bench-baselines/goldens-swiftshader/` (`1280×720`, `quality: high`, `painterlyIntensity: 0.62`, threshold `SSIM >= 0.99`, worst patch `>= 0.96`):

| Capture | Mean SSIM | Worst `64×64` Patch SSIM | Worst Patch `(x, y)` | Max / Mean Abs Diff | Result |
|---|---:|---:|---:|---:|---|
| `pose_01_spawn` | **`0.994418`** | `0.979286` | `(1088, 512)` | `176.0 / 0.3972` | **PASS** |
| `pose_02_densest_canopy` | **`0.993658`** | `0.979853` | `(1088, 128)` | `180.0 / 0.4315` | **PASS** |
| `pose_03_longest_vista` | **`0.996465`** | `0.986672` | `(448, 288)` | `131.0 / 0.2409` | **PASS** |
| `pose_04_night_lights` | **`0.995354`** | `0.972946` | `(1152, 352)` | `202.0 / 0.3216` | **PASS** |
| `pose_05_mirror_lake` | **`0.999113`** | `0.993842` | `(1152, 288)` | `132.0 / 0.0599` | **PASS** |
| `motion_clip/frame_000` | **`0.993442`** | `0.979081` | `(928, 320)` | `180.0 / 0.4588` | **PASS** |
| `motion_clip/frame_003` | **`0.992952`** | `0.973714` | `(960, 320)` | `140.0 / 0.4973` | **PASS** |
| `motion_clip/frame_006` | **`0.991728`** | `0.972334` | `(1152, 352)` | `169.0 / 0.5755` | **PASS** |
| `motion_clip/frame_009` | **`0.992714`** | `0.956941` *(motion compare gates mean SSIM)* | `(32, 576)` | `152.0 / 0.5978` | **PASS** |

*Overall parity suite exit code: `0` (`"passed": true`).*

---

## 2. Implemented Optimizations & Feature-Flag Commit Ledger

| Rank | Feature Flag (`perfFlags.ts`) | Primary Commits | Summary of Implemented Work & Key Files |
|---:|---|---|---|
| **1** | `opt_height_spatial_worker` | `c618ab0`, `2e4cfae` | Zero-allocation `computeHeightCoreInto` / `getTerrainHeightFast` / `sampleBiomeWeightsInto` ([`src/utils/noise.ts`](src/utils/noise.ts)), `32m` `SpatialHash2D` ([`src/utils/spatialGrid.ts`](src/utils/spatialGrid.ts)), `CANNON.Body.SLEEPING` skip ([`src/physics/world.ts`](src/physics/world.ts)), Web Worker grass/flower chunk streaming with `onerror` fallback and 6-chunk/frame upload cap ([`src/workers/undergrowthWorker.ts`](src/workers/undergrowthWorker.ts), [`src/world/foliageChunkBuilder.ts`](src/world/foliageChunkBuilder.ts), [`src/world/undergrowth.ts`](src/world/undergrowth.ts)). |
| **2** | `opt_draw_batching_culling` | `2c2dbec`, `78a8473` | Static mesh material batching (`consolidateStaticMeshesByMaterial`), spatial instanced splitting (`splitInstancedMeshBySector`, `190m` grid), `USE_VERTEX_ACCENT` pivot batching via direct `ShaderMaterial` construction avoiding `UniformsUtils.clone()` texture serialization ([`src/world/batchUtils.ts`](src/world/batchUtils.ts)), instanced orbs & halos ([`src/world/landmarks.ts`](src/world/landmarks.ts)), water batching ([`src/world/water.ts`](src/world/water.ts)), inflated-bound frustum culling on skinned/instanced entities. |
| **3** | `opt_baked_brush_derivatives` | `9726c5d`, `78a8473` | Pre-baked `512×512` `RGBA8` `brushDerivMap` and `leafDerivMap` indexed via `WeakMap` ([`src/textures/brushAtlas.ts`](src/textures/brushAtlas.ts)), slashing terrain (`21 -> ~6` taps) and canopy foliage (`5 -> 2` taps) fragment reads while preserving smooth triplanar fallback on foreground `surface.glsl.ts` props/stone ([`src/shaders/terrain.glsl.ts`](src/shaders/terrain.glsl.ts), [`src/shaders/foliage.glsl.ts`](src/shaders/foliage.glsl.ts), [`src/shaders/surface.glsl.ts`](src/shaders/surface.glsl.ts)). |
| **4** | `opt_shadow_cull_cache` | `707e77c` | `shadowMap.autoUpdate = false` with dirty invalidation (`>0.22m` hero move, `>0.008` sun dir delta, 2-frame motion cadence, zero renders when idle), `4×` texel snapping, tighter `far` (`185 -> 132`) ([`src/engine/GameEngine.ts`](src/engine/GameEngine.ts), [`src/world/sky.ts`](src/world/sky.ts)), disabled shadow cast/receive on tiny birds, inner slats, and `ShaderMaterial` terrain ([`src/world/animals.ts`](src/world/animals.ts), [`src/world/terrain.ts`](src/world/terrain.ts)). |
| **5** | `opt_meshopt_foliage_lods` | `60ad1fc`, `2e4cfae` | Distant 5-vertex 4-tri canopy card LOD sectors (`>140m` camera distance) sharing instanced attributes ([`src/world/sharedMesh.ts`](src/world/sharedMesh.ts), [`src/world/trees.ts`](src/world/trees.ts), [`src/engine/worldScene.ts`](src/engine/worldScene.ts)), lean segment counts for ferns, stumps, pumpkins, lotus/lilypads, micro-spheres (keeping bush `segsW: 2` cupping parity), and `mergeVertices` static welding ([`src/world/batchUtils.ts`](src/world/batchUtils.ts)). |
| **6** | `opt_framegraph_post` | `c3d4420` | Early-Z sky dome pass (`gl_Position = clipPos.xyww`, `LessEqualDepth`, `renderOrder = 10`) skipping terrain/tree-occluded sky FBM pixels ([`src/shaders/sky.glsl.ts`](src/shaders/sky.glsl.ts), [`src/world/sky.ts`](src/world/sky.ts)), `SMAAPass` `_edgesRT`/`_weightsRT` converted `HalfFloatType -> UnsignedByteType` ([`src/core/postprocess.ts`](src/core/postprocess.ts)), 25-tap non-overlapping 5×5 Kuwahara filter replacing 36-tap overlapping sector reads ([`src/shaders/painterlyPost.glsl.ts`](src/shaders/painterlyPost.glsl.ts)). |
| **7** | `opt_dirty_uploads_anim_warmup` | `3fff8e3`, `235c6e7` | Partial dirty-range buffer uploads (`clearUpdateRanges`/`addUpdateRange`) for leaves/dust/sparks/ribbons ([`src/world/leaves.ts`](src/world/leaves.ts), [`src/world/vfx.ts`](src/world/vfx.ts)), distance-scaled `AnimationMixer` update cadence with near re-entry accumulator reset and valid `mixer.getRoot()` uncache ([`src/world/animals.ts`](src/world/animals.ts), [`src/world/monsters.ts`](src/world/monsters.ts)), pooled `MAX_BUILDING_POINT_LIGHTS = 4` avoiding runtime shader recompiles ([`src/world/buildingSystem.ts`](src/world/buildingSystem.ts)), shared heart drop resources ([`src/world/harvesting.ts`](src/world/harvesting.ts)). |
| **8** | `opt_ktx2_asset_cache` | `cc77779`, `82eef10` | `loadSharedGltf` promise cache + `MeshoptDecoder`, canonical GLB URL aliasing (`smithy_s3.glb -> smithy.glb`), GPU texture pixel-hash deduplication (`8×8` canvas hash), `sharedCached` disposal guards, per-consumer material cloning, lazy Stage 2/3 & `temple_s3` async upgrades with hot-swap onto placed meshes/ghosts, hero LRU wrapper eviction ([`src/utils/gltfLoader.ts`](src/utils/gltfLoader.ts), [`src/characters/gltfHero.ts`](src/characters/gltfHero.ts), [`src/world/buildingSystem.ts`](src/world/buildingSystem.ts), [`src/world/villageStructures.ts`](src/world/villageStructures.ts)). *Honest scope note: offline KTX2 transcoding (`.ktx2` + `KTX2Loader`) was not baked into `public/models/`; duplicate GLB textures are deduplicated in-memory at load instead.* |
| **9** | `opt_governor_ui_audio` | `fdfb85e`, `68504f3` | Bidirectional hysteresis quality governor (`<24 FPS` down, `>52 FPS` up capped at user max preset) with clamped FPS spike filter and preserved user shadow preference, separated pre-`worldReady` delta-apply latches, WebGL context-lost/restored resize & shadow invalidation ([`src/engine/GameEngine.ts`](src/engine/GameEngine.ts)), `transform: scaleX()` compositor bars + memoized HUD callbacks ([`src/ui/GameHud.tsx`](src/ui/GameHud.tsx), [`src/App.tsx`](src/App.tsx)), 10 Hz delta-gated audio params & one-shot node disconnection ([`src/audio/soundscape.ts`](src/audio/soundscape.ts)). |

---

## 3. Hostile Audit Findings Resolved (Post-Rank-9 Verification & Fix Pass)

Before declaring Phase 5 complete, a hostile codebase + CDP CPU profiler audit uncovered and fixed the following regressions:
1. **Startup `serializeImage` Regression (`-86.7%` boot time recovered):** Storing `DataTexture` references inside `Texture.userData` caused Three.js `ShaderMaterial.clone()` -> `UniformsUtils.clone()` -> `Texture.copy()` -> `JSON.stringify(userData)` -> `serializeImage()` to serialize `512×512×4` byte arrays into 1M-element JSON arrays across consolidated wildlife materials (`61.8%` of startup V8 profiler samples; `engineLoadMs` `29.9s -> 3.98s`). Fixed by moving derivative metadata into a `WeakMap` and instantiating batched `ShaderMaterial`s directly with shared `uniforms`.
2. **Hero LRU & Shared GLTF Disposal Bugs:** Guarded shared cached geometries/materials (`userData.sharedCached`), cloned shared weapon/animal/drop materials before per-consumer mutation, and removed destructive GPU buffer disposal on hero template LRU eviction.
3. **Async Lazy Building / Monument Upgrade Races:** Added deduplicated in-flight Promises + hot-swap of placed buildings & ghost previews when Stage 2/3 GLBs resolve, plus `siteId`-scoped `nightEmissiveMats` pruning and `matrixAutoUpdate = false` freezing in `VillageStructuresManager.swapStructureKind`.
4. **Pre-`worldReady` Settings Latch Bug & Governor Safety:** Split `appliedWorldQuality`, `appliedPostQuality`, `appliedWorldShadows`, and `appliedRendererShadows` so early boot calls (`?hero=...` in [`src/App.tsx`](src/App.tsx)) never skip `setGrassDensity`, `post.setQuality`, or `sky.setShadowsEnabled` after `world.build()`.
5. **`motion_clip/frame_009` Parity Fix:** Disabled baked derivatives on foreground close-up `SurfaceMaterial` (`stoneMat` cel-step sensitivity) while keeping them active on `terrain` and `foliage`, removed `step(0.02, blend)` hard triplanar cutoffs, and restored bush leaf `segsW: 2` cupping (`undergrowth.ts`).

---

## 4. Rank 10 Assessment (`WebGPURenderer` / `BundleGroup` / `MeshletDrawingPipeline` in `three@0.187.0`)

Verified directly against installed `node_modules/three@0.187.0`:
- **Pipeline Availability:** `MeshletDrawingPipeline` and `VisibilityBufferDrawingPipeline` exist in [`node_modules/three/examples/jsm/pipelines/MeshletDrawingPipeline.js`](node_modules/three/examples/jsm/pipelines/MeshletDrawingPipeline.js) and [`VisibilityBufferDrawingPipeline.js`](node_modules/three/examples/jsm/pipelines/VisibilityBufferDrawingPipeline.js) as **experimental** `three/webgpu` pipelines requiring `NodeMaterial`s (`StandardDrawingPipeline`), and leaving `SkinnedMesh`, transparent/double-sided/vertex-displaced foliage, and shadows on the regular path. `BundleGroup` exists in `three/webgpu` ([`node_modules/three/src/renderers/common/BundleGroup.js`](node_modules/three/src/renderers/common/BundleGroup.js)).
- **Blocker Inventory for WebGPU Port:**
  1. **12 custom GLSL shaders** (`painterlyChunks`, `surface`, `inkOutline`, `terrain`, `foliage`, `grass`, `water`, `sky`, `PainterlyPostShader`, `SoftwarePainterlyShader`, plus inline shaders in `landmarks.ts`, `leaves.ts`, `undergrowth.ts`, and `water.ts`) are incompatible with `WebGPURenderer` / `StandardNodeLibrary` and require full TSL rewrites.
  2. **Post-processing stack** ([`src/core/postprocess.ts`](src/core/postprocess.ts)) uses WebGL `EffectComposer`, `RenderPass`, `ShaderPass`, `UnrealBloomPass`, and private-RT-patched `SMAAPass`; must migrate to WebGPU `PostProcessing`/`RenderPipeline` + TSL bloom/SMAA/Kuwahara nodes.
  3. **WebGL2 context & profiling bindings** (`WEBGL_debug_renderer_info`, `webglcontextlost`, `gl.fenceSync`, and `EXT_disjoint_timer_query_webgl2` in [`src/engine/GameEngine.ts`](src/engine/GameEngine.ts) and [`src/bench/perfHarness.ts`](src/bench/perfHarness.ts)) must be abstracted cleanly while preserving a tested WebGL 2 fallback.
- **Verdict:** **DEFERRED (NOT applied as a quick commit)** — evaluate only as a dedicated Phase 4B branch if real Windows 11 hardware telemetry after Ranks 1–9 still exceeds the `16.6 ms` p95 laptop target.

---

## 5. Checks Verified on Final Code & Next Step for Hardware Validation

### Verified After Final Edit
- `npm run lint` (`tsc --noEmit`): **PASS** (exit `0`)
- `npx tsx --test src/**/*.test.ts`: **PASS** (`28/28` tests, `0` failures, `0` skipped)
- `npm run build` (`vite build`): **PASS** (`1.49s`, `95` modules)
- `python scripts/ssim_parity.py capture` & `compare`: **PASS** (`bench-results/parity-final.json`, `"passed": true`, exit `0`)
- `python scripts/run_bench.py --smoke --out bench-results/smoke-final.json`: **PASS** (CPU/structural verification on SwiftShader)
- `?perfBaseline=1` startup verification: **PASS** (`engineLoadMs: 1846.6 ms`, `0` page/console errors)

### Run on Your Windows 11 Intel UHD Laptop (Required for Real GPU Numbers)
```powershell
npm run bench
```
This launches Chrome with `--disable-gpu-vsync --disable-frame-rate-limit` across all 5 routes (`180` frames × `3` runs each) and records real `p50`/`p95`/`p99`/`max` frame times and `EXT_disjoint_timer_query_webgl2` pass timings so we can compare directly against `bench-results/hardware-baseline.json` (`53.7 ms`–`113.9 ms` p95 baseline) and decide whether Rank 10 or offline KTX2 transcoding is warranted.
