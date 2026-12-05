# Verdantia Performance Audit — Phase 0 Full Recon

**Date:** 2026-12-06  
**Target Codebase:** Verdantia (`three@0.187.0`, `@types/three@0.187.0`, `cannon-es@0.20.0`, `vite@8.3.0`, React `19.0.1`, TypeScript)  
**Target Devices:**
- **High (dGPU desktop):** p95 `<= 8.3 ms`
- **Mid (Windows 11 laptop, no dGPU, 16 GB RAM — user's dev machine):** p95 `<= 16.6 ms`
- **Low (Mid-range Android / iPhone):** p95 `<= 33.3 ms`
- **All tiers:** `<= 50 ms` max frame across max-speed traversal; zero memory growth trend over 30-min soak; `SSIM >= 0.99` visual parity at default quality.

---

## 1. Environment & Git Baseline Verification

- **Execution Environment (`C:\Users\shaur\.gemini\antigravity\brain\c78f8e40-6213-4aa1-a76f-221ba48de230\scratch\asset_census.json`):**
  - `webgl2: true`, `vendor: "Google Inc. (Google)"`, `renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)"`
  - `webgpuAvailable: true`, `webgpuAdapter: null`
  - **Hardware Constraint Note (Hard Rule #3):** Headless Chromium in this agent environment runs SwiftShader software WebGL2 and exposes no WebGPU hardware adapter. **No software frame timings are reported as real GPU performance.** Structural GL counters below are exact, while real GPU/CPU frame times (`p50/p95/p99/max`, GPU pass timestamps) must be collected on the user's Windows 11 laptop using the Phase 1 harness.
- **Repository Git State:**
  - `git rev-parse --show-toplevel` resolves to parent directory `C:\Users\shaur` (`master` branch). The project folder `Brushwood-Wanderer-2026-11-30-c3095` currently has **no project-local `.git` directory**. Branching strategy must be confirmed with the user before Phase 4 commits.
- **Package Version Audit (`node_modules/` & `npm view` verified 2026-12-06):**
  - `three`: `0.187.0` (`package.json`: `^0.187.0`, exports `.` / `./addons` / `./webgpu` / `./tsl`)
  - `meshoptimizer`: `1.3.0` (`@gltf-transform/cli`: `4.5.1`)
  - `three-mesh-bvh`: `0.10.0`
  - `stats-gl`: `4.2.3`
  - `postprocessing`: `6.39.6` (`peerDependencies`: `three >= 0.168.0 < 0.188.0`)
  - `@pmndrs/upscaler`: `0.6.0` (`peerDependencies`: `three >= 0.184.0`)
  - `@three.ez/instanced-mesh`: `0.3.16` (`peerDependencies`: `three >= 0.159.0`)
  - `@dimforge/rapier3d-compat`: `0.21.0`
  - Note: Runtime workers in `src/`: **0** (`Worker`/`OffscreenCanvas` unused anywhere).

---

## 2. Structural GL Baseline Snapshot (`1280x720`, Software WebGL2 Path, Spawn Pose)

Measured via `scratch/measure_gl_baseline.py` (`gl.drawElements` / `drawElementsInstanced` / `useProgram` / `bindFramebuffer` hooks on `?autostart=1` after full load — **shadows OFF, Bloom OFF, `SoftwarePainterlyShader` active** due to `isSoftwareGl === true` in `src/engine/GameEngine.ts:115,128` and `src/core/postprocess.ts:65,74`):

| Metric | Measured Value (Software GL Path) | Hardware Path Delta (`isSoftwareGl = false`) |
|---|---:|---|
| Draw Calls (`drawElements*`) | **1,731** (`1,462` single + `269` instanced) | Adds `DirectionalLight` 2048×2048 shadow pass + `UnrealBloomPass` (11 draws) |
| Total Instances | **166,050** | Identical at `high` / `ultra` preset |
| Total Triangles / Frame | **11,348,389** | `+` shadow caster triangles (`trees`, `landmarks`, `animals`, `monsters`, `hero`, `villageStructures`, `props`) |
| Program Switches / Frame | **132** | `+` `UnrealBloomPass` (`highPass` + 5 blur + composite) + `PainterlyPostShader` + shadow shaders |
| FBO Binds / Frame | **6** (`RenderPass` + `PainterlyPost` + `SMAAPass` 3 passes + screen) | Adds shadow FBO + 11 `UnrealBloomPass` FBO binds (`RenderTargetsHorizontal[0..4]`, `Vertical[0..4]`, `Bright`) |

**Top Observed Triangle Buckets (`measure_gl_baseline.py`):**
- `inst_v165_i5500` × 3 = **907,500 tris** (`55`-tri `near` grass tufts × `5,500`/chunk) + `i4924`, `i4841`, `i4526`, `i4217`, `i3650`, `i3464`, `i3374`, `i3207`, `i2743` (`near`/`mid`/`far` grass chunks)
- `inst_v120_i14458` = **578,320 tris**, `i13824` = **552,960 tris**, `i11271` = **450,840 tris**, `i10832` = **433,280 tris** (`40`-tri `createCanopyCardGeometry` leaf cards across visible `4x4` tree sectors — **2,015,400 tris** in 4 sectors)
- `inst_v1296_i960` = **414,720 tris**, `inst_v1176_i960` = **376,320 tris** (`960` world-wide un-culled ferns: `432` + `392` tris each = **791,040 tris** always drawn!)
- `inst_v1440_i480` = **230,400 tris** (`480` world-wide un-culled bushes, leaf pass `480` tris each)
- `inst_v1872_i340` = **212,160 tris** (`340` world-wide un-culled glowing mushrooms, `624` tris/cap)

**Top Observed Single-Draw Buckets (`elem_*_i1`):**
- `elem_v540_i1`: **80 draws** (`14,400` tris), `elem_v96_i1`: **50 draws**, `elem_v6_i1`: **50 draws**, `elem_v288_i1`: **48 draws**, `elem_v240_i1`: **48 draws**
- `elem_v2634/1704/1140/1056/42/24_i1`: **26 draws each** (`156` draws), `elem_v720/144_i1`: **22 each** (`44` draws), `elem_v1152/768_i1`: **20 each** (`40` draws) — un-instanced procedural animals (`animals.ts`), landmark sub-parts (`landmarks.ts`), and water planks/stones (`water.ts`).

---

## 3. Full Frame Timeline (Ordered CPU Systems, GPU Passes & Render Targets)

### 3A. CPU Frame Execution Order (`src/engine/GameEngine.ts:643-738`, `769-1028`, `worldScene.ts:193-308`)

1. **`GameEngine.tick` (`GameEngine.ts:643-668`):**
   - Clamps `dt <= 0.05`; maintains 6s EMA auto-quality downgrade (`ultra -> high` `<26 FPS`, `high -> medium` `<22 FPS`, `GameEngine.ts:651-662`, never upgrades back up).
   - `this.input.poll()` (`input.ts`): keyboard/mouse/gamepad/touch state.
2. **`GameEngine.stepPlaying` (`GameEngine.ts:769-998`):**
   - `buildings.isPointInSanctuary` (`buildingSystem.ts:368-385`) + `inventory.stepRegen`.
   - **`buildings.updateGhostPreview`** (`buildingSystem.ts:181-232`): early-outs unless `activeSlot === 4`; when active, allocates `placed.map(...)` and calls `validateBuildingPlacement` (`5 × sampleTerrain` + linear scans of `12` landmarks, `placed`, and full `obstacles` array) and traverses ghost hierarchy every frame!
   - `for (const t of world.allTrees)` cooldown tick (`allTrees.length <= 981`, `GameEngine.ts:881-885`).
   - `world.findNearestShakeableTree` (`worldScene.ts:327-343`): linear scan of `allTrees` every frame even when `E` not pressed (used by HUD prompt? No, prompt calls it AGAIN on `pushHudSnapshot`!).
   - **Fixed-timestep Physics Loop (`FIXED_DT = 1/60`, max `4` substeps/frame, `GameEngine.ts:936-967`):**
     - `HeroController.step` (`controller.ts:164-408`): **11 `sampleTerrain` evaluations per tick** (`16` on steep slope slide; 3 redundant calls at `controller.ts:396-398` because JS evaluates `getTerrainHeight` RHS even off bridges!), **2 full linear scans** of `world.obstacles`, closure + object allocations per tick.
     - `ForestPhysicsWorld.step` (`physics/world.ts:402-441`): `cannon-es` `SAPBroadphase` + **`40` unconditional `getTerrainHeight` calls/tick ignoring `SLEEPING` state**, `+4` normal queries per settling prop (`40–200` `sampleTerrain` calls/tick × up to `4` substeps), plus unconditional transform sync on all 40 meshes.
   - `CameraRig.updateGameplay` (`camera.ts:140-210`): **6-step raymarch loop calling `getTerrainHeight` (`sampleTerrain`)** + linear scan of `allTrees` + 1 final `getTerrainHeight` = **up to 7 `sampleTerrain` calls/frame**.
3. **`WorldScene.updateSimulation` (`worldScene.ts:193-308`):**
   - `wind.update` (`wind.ts:14-29`).
   - `getWalkableHeight(heroPos.x, heroPos.z)` (`worldScene.ts:211`) + `HeroCharacter.update` (`hero.ts:162-225`) -> `stepGltfHero` (`AnimationMixer.update`).
   - `PaintedWaterSystem.update` (`water.ts:784-844`): updates 28 splash billboard `.lookAt` + `instanceMatrix.needsUpdate = true`, 3 ripples, 19 lily pads, 1 boat, 8 koi + `instanceMatrix.needsUpdate`.
   - `ForestLandmarks.update` (`landmarks.ts:1684-1760`): animates 24 vines, 1 rotor, 4 puffs, 18 rings, 3 flames, **`63` `.lookAt(cameraPos)` lantern halos** every frame regardless of frustum/distance, and 24 orb checks; calls `VillageStructuresManager.update`.
   - `ForestUndergrowth.update` (`undergrowth.ts:1131-1134`): prunes `mowPatches`; checks 4-tile grid shift across 3 grass tiers + 5 flower species (`2` tiers each); only rebuilds on tile boundary crossing (when crossing tile boundaries, rebuilds `5,500`/`3,500`/`2,250` blades × `sampleTerrain` + `getTerrainNormal` + `isInsideVillageFloor` synchronously on main thread!).
   - `HarvestingSystem.update` (`harvesting.ts:457-546`): falling trunks (`new Vector3` alloc/frame) + **`resolveTerrainContact` on up to `48` active drops every frame** (ignoring sleep/distance!).
   - `MonsterManager.update` (`monsters.ts:548-787`): **no distance culling**, `AnimationMixer.update` on all active monsters (up to `14+`), **`O(active * obstacles)` linear scan**, redundant `isBlockedBySanctuary` calls allocating closures/objects, `2` `getWalkableHeight`/pursuing monster, unconditional `setMonsterEmissive` allocating `[raw]` arrays every frame!
   - `WoodlandAnimals.update` (`animals.ts:1709-1964`): distance culled (`125m` mammals/ducks/swans, `210m` songbirds, `240m` GLTF fliers); visible mammals/songbirds/fliers run `stepAnimalBrain` (`getTerrainHeight`) + `AnimationMixer.update`; allocates 1 closure `rngNext`/frame (`L1711`).
   - `LivingParticlesSystem.update` (`leaves.ts:419-589`): **`720` leaves recompute matrices + upload full `instanceMatrix` EVERY frame** (even settled or `leafPhysics === false`!); **`48` dust upload every frame even when idle**; `52` butterfly matrices + `48` un-culled soaring bird wing matrices uploaded every frame.
   - `WorldVfxSystem.update` (`vfx.ts:252-406`): uploads `96` spark & `28` ribbon matrices every frame even when all inactive; un-culled `updraftWisps`.
4. **`GameEngine.stepPlaying` post-sim (`GameEngine.ts:1000-1035`):**
   - `SkyAndLighting.update` (`sky.ts:213-325`), `ForestSoundscape.update` (`soundscape.ts:137-155` — unconditional `setTargetAtTime` on 4 AudioParams every frame!).
   - Throttled every `0.10s` (`GameEngine.ts:1118-1122`): `pushHudSnapshot()` -> `sampleTerrain` + `world.getNearbyPrompt` (`buildings` + `missions` + `allTrees` + `landmarks` + `sites`) + React `setHud` re-rendering `GameHud` / modals.
5. **`PainterlyPostPipeline.render` (`postprocess.ts:124-136`):** executes `EffectComposer.render()`.

---

### 3B. GPU Render Passes & Render Targets per Frame

Default resolution example: **1080p viewport @ `high` preset (`dpr=1, renderScale=1.0` -> `W=1920, H=1080`; on `ultra`, `renderScale=1.25` -> `2400x1350`, or `3840x2160` on HiDPI capped at `2.0x`)**:

| Order | Pass (`Source`) | Target(s) & Resolution | Format / Depth | Cost & Bottleneck Drivers |
|---:|---|---|---|---|
| **1** | **Shadow Pass** (`DirectionalLight`, `sky.ts:165-175`, hardware only) | `DirectionalLight.shadow.map`: **`2048×2048`** (`~38m` radius around hero) | Depth texture (`PCFShadowMap`), rendered **every frame** | Redraws ALL shadow casters (`980` trunk insts + `1,614` landmark meshes + `75` water + `~5,000+` tiny animal meshes + `~40` dynamic props + monsters + `SkinnedMesh` hero + `36` nodes + buildings) with vertex wind/skinning |
| **2** | **Scene Color + Depth (`RenderPass`, `postprocess.ts:12-63`)** | `EffectComposer.rt1`: **`W × H`** (`1920×1080`) | `RGBA16F` (`HalfFloatType`, `~16.6 MB` @1080p) + `DepthTexture` (`UnsignedIntType` D24/D32, `~8.3 MB`) | Main scene: Sky dome -> Opaque (`terrain` 21 taps/px; `surface` 15 taps/px; `foliage` `alpha discard` 5 taps/px 4-8x overdraw; `grass` `DoubleSide` 3-seg 55 tris × 5,500/chunk; Skinned heroes/monsters/animals) -> Transparent (`water`, `godRays`, `halos`, `particles`). Swap buffer `rt2` allocates equal `HalfFloatType` + `DepthTexture` (`~24.9 MB` @1080p) = **`~49.8 MB` FBOs**. |
| **3** | **Painterly Post (`PainterlyPostShader`, `postprocess.ts:65`, `painterlyPost.glsl.ts:157-224`)** | Ping-pong `rt1 <-> rt2`: **`W × H`** | `RGBA16F` | **51 texture fetches per pixel**: 9× `tDiffuse` (`3×3` structure tensor/Sobel) + **36× `tDiffuse`** (`anisotropicKuwahara` 4 sectors × 9 taps) + 5× `tDepth` + 1× `uPaperMap`. Note: `uIntensity` at default `0.62` (or any value `> 0.001`) executes the full 51-tap path (`painterlyPost.glsl.ts:166`)! (`SoftwarePainterlyShader` uses `2` fetches). |
| **4** | **Bloom (`UnrealBloomPass`, `postprocess.ts:74-81`, `UnrealBloomPass.js:101-275`, hardware `medium+`)** | **`11` HDR RTs**: `Bright` (`W/2×H/2`) + `H[0..4]` + `V[0..4]` (`W/2..W/32`) | `RGBA16F`, additive blend back into `readBuffer` | Runs **12 full/mip quad draws** every frame: High-pass + 5× H/V separable Gaussian blurs (kernels `6, 10, 14, 18, 22`) + composite + additive blend (`~11.1 MB` RTs @1080p). Runs even at midday when few pixels exceed `threshold = 0.86`! |
| **5** | **SMAA (`SMAAPass`, `postprocess.ts:86-87`, `SMAAPass.js:36-160`, `medium+`)** | `_edgesRT` (`W × H`), `_weightsRT` (`W × H`) + writes into `writeBuffer` | `RGBA16F` (`~33.2 MB` RTs @1080p!) + `area`/`search` LUTs | **3 full-res passes**: Edge detection + Up to 8 search-step pattern matching (`SMAA_MAX_SEARCH_STEPS = 8`) + Neighborhood blend. Note: SMAA `edgesRT` & `weightsRT` allocate `HalfFloatType` (`RGBA16F`) in Three.js r187 instead of `UnsignedByteType` (`RGBA8`)! |
| **6** | **Tone Mapping & sRGB (`OutputPass`, `postprocess.ts:89-90`, `OutputPass.js`)** | Default screen framebuffer **`W × H`** | sRGB backbuffer | ACES Filmic + Linear-to-sRGB copy (`1` quad draw). |

**Total Post-Process Framebuffer VRAM @ `1920×1080` (hardware `high`):** ~**`94 MB`** (`rt1`+`rt2`+2×`Depth` `~49.8 MB` + `UnrealBloom` 11 mips `~11.1 MB` + `SMAA` 2 full-res `HalfFloat` RTs `~33.2 MB`), **excluding** the `2048×2048` shadow map (`~16 MB`)! At `ultra` (`renderScale=1.25` -> `2400×1350`) or HiDPI `2x`, these targets scale by `1.56×` to `4.0×`!

---

## 4. Complete Asset Census (All 55 GLB Models, Procedural Geometry & All Textures)

### 4A. External `.glb` Models (`public/models/**`, `55` files = `17.90 MB` on disk, `166,050` unique tris, `233,707` verts)

Measured directly via Three.js `GLTFLoader` + `MeshoptDecoder` (`scratch/asset_census.json`). Top 20 by triangle count:

| Rank | File | Tris | Verts | Mats | Draws | Bones | Clips | Disk (B) | Embedded Tex | Scene Instances / Usage |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | `structures/castle_keep.glb` | 11,830 | 10,098 | 3 | 3 | 0 | 0 | 80,268 | 0 | `ironcrest_bastion` landmark (1) |
| 2 | `structures/temple_s3.glb` | 11,076 | 17,606 | 3 | 3 | 0 | 0 | 121,512 | 0 | `sunstone_temple` upgrade swap target (1) |
| 3 | `structures/inn.glb` | 7,756 | 12,898 | 7 | 7 | 0 | 0 | 92,748 | 0 | `amberleaf_inn` static site (1) |
| 4 | `structures/smithy.glb` | 7,659 | 12,768 | 8 | 8 | 0 | 0 | 97,444 | 0 | `amberleaf_smithy` static site (1) — **EXACT DUP of #5** |
| 5 | `structures/smithy_s3.glb` | 7,659 | 12,768 | 8 | 8 | 0 | 0 | 97,444 | 0 | Player Stage 3 Smithy template — **EXACT DUP of #4** |
| 6 | `heroes/knight.glb` | 6,868 | 6,968 | 1 | 14 | 41 | 23 | 1,569,356 | 1 (`1024²`) | Playable hero `knight` (`Alden`) |
| 7 | `heroes/barbarian.glb` | 6,465 | 5,869 | 1 | 12 | 41 | 23 | 1,554,176 | 1 (`1024²`) | Playable hero `barbarian` (`Torin`) |
| 8 | `heroes/traveler.glb` | 6,050 | 6,188 | 11 | 11 | 31 | 11 | 227,024 | 0 | Playable hero `traveler` (`Robin`) |
| 9 | `heroes/ranger.glb` | 5,951 | 5,530 | 1 | 11 | 41 | 23 | 1,548,960 | 1 (`1024²`) | **Default active hero `ranger` (`Rowan`)** |
| 10 | `monsters/skeleton_warrior.glb` | 5,934 | 6,117 | 2 | 10 | 41 | 13 | 1,881,704 | 1 (`1024²`) | Night/trial enemy (multi-clone w/ cloned mats) |
| 11 | `structures/temple_s2.glb` | 5,908 | 9,406 | 3 | 3 | 0 | 0 | 67,436 | 0 | Preloaded in `MODEL_URLS` (`villageStructures.ts`) |
| 12 | `heroes/mage.glb` | 5,599 | 5,223 | 1 | 11 | 41 | 23 | 1,549,032 | 1 (`1024²`) | Playable hero `mage` (`Bramble`) |
| 13 | `monsters/skeleton_minion.glb` | 5,288 | 4,858 | 2 | 9 | 41 | 13 | 1,864,716 | 1 (`1024²`) | Night/trial enemy (`skeleton_texture` dup) |
| 14 | `structures/smithy_s2.glb` | 5,236 | 9,252 | 2 | 2 | 0 | 0 | 65,580 | 0 | Player Stage 2 Smithy template |
| 15 | `monsters/skeleton_rogue.glb` | 5,194 | 5,203 | 2 | 9 | 41 | 13 | 1,867,520 | 1 (`1024²`) | Night/trial enemy (`skeleton_texture` dup) |
| 16 | `structures/temple_s1.glb` | 4,828 | 7,644 | 3 | 3 | 0 | 0 | 57,840 | 0 | `sunstone_temple` initial site (1) |
| 17 | `monsters/skeleton_mage.glb` | 4,588 | 4,056 | 2 | 9 | 41 | 13 | 1,851,364 | 1 (`1024²`) | Night/trial enemy (`skeleton_texture` dup) |
| 18 | `structures/crypt_shrine.glb` | 4,272 | 6,738 | 3 | 3 | 0 | 0 | 49,824 | 0 | `mossgate_crypt` site (1) |
| 19 | `structures/smithy_s1.glb` | 4,088 | 7,204 | 2 | 2 | 0 | 0 | 51,256 | 0 | Player Stage 1 Smithy template |
| 20 | `monsters/wasp.glb` | 3,734 | 7,470 | 4 | 4 | 29 | 3 | 102,788 | 0 | Night/trial enemy |

*(Remaining 35 GLBs: `stag.glb` 3,667t, `mascot.glb` 2,908t, `tower.glb` 2,732t [10 draws], `spider.glb` 2,712t, `deer.glb` 2,096t, `wolf.glb` 1,962t, `well.glb` 1,870t, `fox.glb` 1,848t, `chest.glb` 1,728t, `windmill_large.glb` 1,714t, `hammer.glb` 1,474t, `watchtower_s3.glb` 1,324t, `scythe.glb` 1,310t, `campfire_lit.glb` 1,162t, `axe.glb` 1,130t, `cottage_s3.glb` 1,028t, `ore_chunk.glb` 896t, `sword.glb` 872t, `watchtower_s2.glb` 700t, `gazebo.glb` 698t, `cottage_s2.glb` 632t, `stone_chunk.glb` 632t, `parrot.glb` 626t, `campfire.glb` 602t, `watchtower_s1.glb` 588t, `stork.glb` 542t, `hay_bundle.glb` 488t, `torch.glb` 454t, `cottage_s1.glb` 404t, `shrine.glb` 360t [used 3x], `bone_shard.glb` 304t, `fence.glb` 208t, `wood_log.glb` 202t, `staff_wand.glb` 150t [**1.24 MB due to embedded `mage_texture`**], `crystal.glb` 44t.)*

**Key GLB Waste Findings:**
- `structures/smithy.glb` & `structures/smithy_s3.glb` are **byte-identical (`97,444 B`, `7,659` tris)**.
- **4 Skeleton GLBs** (`~7.46 MB` total on disk!) each embed an uncompressed/un-shared copy of `skeleton_texture` (`1024×1024`, ~5.59 MB VRAM each) and 13 duplicate animation clips!
- **All 12 Building Templates** (`buildingSystem.ts:104-129`) + **All 7 Monster Templates + 3 Weapon GLBs** (`monsters.ts:219-270`) + **6 Drop GLBs** (`harvesting.ts:141-185`) are eagerly preloaded on world boot even before use, and `monsters.ts:291` clones materials per spawn without tracking/disposing them.

### 4B. Procedural Scene Geometry Hotspots (`src/world/**`)

| System (`File`) | Key Geometries & Tri Counts | Instance / Mesh Count | Draw Calls & Critical Issue |
|---|---|---:|---|
| Grass (`undergrowth.ts`) | 3-seg 11-blade tuft (`55` tris) / 2-seg (`33` tris) | `3` tiers × `16` chunks = `180,000` capacity (`88k–160k` live) | `<= 48` instanced draws (`DoubleSide`, full per-vertex wind+boot bend) |
| Tree Canopies (`trees.ts`, `sharedMesh.ts`) | `createCanopyCardGeometry`: 5 cupped `2×2` planes = **`40` tris/card** | **`~50,000+` cards** across 16 sectors (`~980` trees) + `450` impostors (`8` wedges) | `40` tris/card × `~14k`/sector = **`~578k` tris per sector**, heavy alpha-discard overdraw |
| Wildflowers (`undergrowth.ts`) | `cosmos/sunflower/bluebell/lavender/poppy`: merged stems/petals/centers (`~400–624` tris/flower!) | `5` species × `(near 2×2 + far 2×2)` × `3` parts (`6,000` flowers) | Up to **`120` instanced draws**, tiny far flowers (`farTile=68m`) render hundreds of subpixel triangles + 15-tap shader |
| Ferns / Bushes / Glow Mushrooms (`undergrowth.ts`) | Ferns (`432 + 392 = 824` tris/fern!), Bushes (`480` leaf + wood), GlowMush (`624` cap + stalk + moss) | **Single world-wide `InstancedMesh`es** (`960` ferns, `480` bushes, `340` mushrooms, `320` rocks, `220` reeds, `65` stumps, `214` props) | **ZERO distance culling / sectoring**: **`~1.5M+` triangles** submitted EVERY frame across the whole `1200×1200` map (`rocks/props` also cast shadows world-wide!) |
| Terrain (`terrain.ts`) | `6×6` chunks (`4×4` inner `84×84`, `20` outer `48×48`) | `36` `PlaneGeometry` chunks | `36` draws, **`21` texture taps/px**, `receiveShadow = true` |
| Landmarks (`landmarks.ts`) | Cottage cobble chimney (`~7,900+` tris), shingled roofs, 63 halos, 210 fairy mushrooms, 18 waystones | **`1,787` sync + `11` async single `THREE.Mesh`es** | Massive draw-call explosion + `matrixAutoUpdate = true` on static geometry + `1,614` shadow casters |
| Animals (`animals.ts`, `animalMammals.ts`) | Un-indexed merged rabbit/fox/deer/sheep + duck/swan/songbird sub-parts | Up to `~273` mammals (`12–24` meshes ea.) + `44` birds (`13–17` meshes ea.) | `12–24` draws per mammal (sheep never GLB-replaced!), **`castShadow = true` on eyeballs/catchlights/tiny birds**, `frustumCulled = false` on GLTF animals |
| Water (`water.ts`) | `streamGeo` `56×180` = `20,160` tris; `12` lotus flowers (`1,120` tris ea. = `13,440`); `161` single meshes | `161` single meshes + `2` `InstancedMesh`es (`28` splashes, `8` koi) | Unbatched planks/pilings/stones; `streamMesh` covers `78×450m` transparent shader |

### 4C. All Textures Inventory (10 Embedded GLB + 8 Procedural Runtime + 2 SMAA LUTs = 20 Textures)

**1. Embedded GLB Textures (`10`, uncompressed PNG -> decoded RGBA8 + Mipmaps on GPU):**

| Source GLB | Name | Dimensions | Est. GPU VRAM (RGBA8 + Mips) | Note |
|---|---|---:|---:|---|
| `heroes/barbarian.glb` | `barbarian_texture` | `1024×1024` | `5.33 MB` (`5,591,007 B`) | No KTX2/Basis compression |
| `heroes/knight.glb` | `knight_texture` | `1024×1024` | `5.33 MB` | No KTX2/Basis compression |
| `heroes/mage.glb` | `mage_texture` | `1024×1024` | `5.33 MB` | Exact hero palette (duplicates `staff_wand.glb` texture at diff size) |
| `heroes/ranger.glb` | `rogue_texture` | `1024×1024` | `5.33 MB` | Active default hero texture |
| `monsters/skeleton_mage.glb` | `skeleton_texture` | `1024×1024` | `5.33 MB` | **Duplicate #1 of 4** |
| `monsters/skeleton_minion.glb` | `skeleton_texture` | `1024×1024` | `5.33 MB` | **Duplicate #2 of 4** |
| `monsters/skeleton_rogue.glb` | `skeleton_texture` | `1024×1024` | `5.33 MB` | **Duplicate #3 of 4** |
| `monsters/skeleton_warrior.glb` | `skeleton_texture` | `1024×1024` | `5.33 MB` | **Duplicate #4 of 4 (`~21.3 MB` redundant VRAM!)** |
| `structures/shrine.glb` | `halloweenbits_texture.png` | `1024×1024` | `5.33 MB` | Used by `shrine` sites |
| `items/staff_wand.glb` | `mage_texture` | `256×256` | `0.33 MB` (`349,438 B`) | Makes `staff_wand.glb` **`1.24 MB` on disk** |

**2. Procedural CanvasTextures & DataTextures (`brushAtlas.ts`, `trees.ts`):**

| Texture (`Source`) | Dimensions | Mips & Aniso | Est. GPU VRAM (RGBA8 + Mips) | Used By |
|---|---|---|---:|---|
| `impastoMap` (`brushAtlas.ts:34-125`) | **`2048×2048`** | Yes, up to `16×` | **`21.33 MB`** | Terrain, surfaces, sky, water, post |
| `barkSmearMap` (`brushAtlas.ts:131-190`) | **`2048×2048`** | Yes, up to `16×` | **`21.33 MB`** | Tree bark, terrain rock strata, props |
| `leafClusterMap` (`brushAtlas.ts:197-275`) | **`2048×2048`** | Yes, up to `16×` | **`21.33 MB`** | Tree canopies, bush leaves, bushes |
| `leafSilhouetteMap` (`brushAtlas.ts:281-330`) | `512×512` | Yes | `1.33 MB` | Falling leaves particle insts |
| `grassStrokeMap` (`brushAtlas.ts:337-368`) | `512×512` | Yes | `1.33 MB` | Grass blades (`1` tap/px) |
| `paperGrainMap` (`brushAtlas.ts:374-406`) | `512×512` | Yes | `1.33 MB` | `PainterlyPostShader` paper weave |
| `softParticleMap` (`brushAtlas.ts:409-427`) | `256×256` | Yes | `0.33 MB` | Sparks, dust puffs, splash sprites |
| `birchLenticelMap` (`trees.ts:292-386`) | `512×512` | `DataTexture`, Mips | `1.33 MB` | Birch trunks |

- **Total Static Texture VRAM (all 18 scene textures loaded):** **~`117 MB`** uncompressed RGBA8 (compared to **~`15–20 MB`** if `.glb` textures are deduplicated/KTX2-ETC1S or UASTC compressed and procedural noise/brush atlases are `1024×1024` / BC7/RGTC where lossless). Plus **~`94 MB` full-res HDR post-process RTs + `16 MB` shadow map = `~227 MB` total baseline GPU memory at 1080p** (higher at `ultra` 1.25× or HiDPI 2×).

---

## 5. Custom Shaders & Post-Effects Inventory (Exact Fragment Costs & TSL Port Cost)

All shaders currently use raw `THREE.ShaderMaterial` / GLSL (`WebGPURenderer` incompatible without TSL ports):

| Shader / Pass (`File`) | Vertex Work | Fragment Cost / Taps / Discard / Insts | Estimated TSL Port Cost |
|---|---|---|---|
| `surface.glsl.ts` (`createPainterlySurfaceMaterial`) | Matrix inverse-square approx, cantilevered wind sway, hero bend, shake | **`15` triplanar `texture2D` taps/px** (`uBrushMap` 3×5 for finite-diff tangent slope!) + optional `uAlphaMap` `discard` + `vnoise2` clouds & fog (`~80+` variants/materials, un-shared programs!) | **Medium** (3–4 days: port `PAINTERLY_COMMON_GLSL` + triplanar into one parameterized `MeshBasicNodeMaterial`/`NodeMaterial` + instanced uniform attributes!) |
| `terrain.glsl.ts` (`TERRAIN_*_SHADER`) | Attribute forwarding | **`21` triplanar `2048²` taps/px** (`3×3` broad/fine/rock + **`12` taps** 4-corner `sampleContourBrush`!), `3× vnoise2`, toon + rim + mist fog | **Medium** (2–3 days: TSL `Fn` node, bake contour normal derivative or reduce finite-diff to analytical dFdx/mip) |
| `foliage.glsl.ts` (`FOLIAGE_*_SHADER`) | Matrix math, wind flutter, shake wobble | **`5` `2048²` `uLeafAtlas` taps/px**, **`alpha < 0.32 discard`** (kills Early-Z across 4–8 overlapping `DoubleSide` cards!), SSS + Fresnel + cloud/fog | **Medium** (2 days: alpha-hash/mip-alpha or baked normal channel eliminating 4 gradient taps!) |
| `grass.glsl.ts` (`GRASS_*_SHADER`) | Matrix math, gust waves, hero boot flatten | `1` `512²` tap + `vnoise2` cloud + fog + `DoubleSide` (`160k` blades, high vertex + quad overdraw on thin tips) | **Low–Medium** (1–2 days: straightforward vertex displace + fragment gradient) |
| `water.glsl.ts` (`WATER_*_SHADER`) | 3-wave Gerstner-like trig height & normal | `2` `2048²` impasto taps, `2` `vnoise2` caustics + Fresnel + sparkle + foam + fog (`transparent: true`) | **Low–Medium** (1.5 days) |
| `sky.glsl.ts` (`SKY_*_SHADER`) | World dir | `1` impasto tap + night star hash + Milky Way `vnoise2` + 3-octave FBM clouds (`3× vnoise2` + `1` impasto tap) across **full sky screen behind geometry**! | **Low–Medium** (1.5 days; also note stars/clouds render even behind opaque terrain unless rendered last at `z = 1.0`!) |
| `undergrowth.ts:2765` (`godRays`) & `leaves.ts:235` (`ambientMat`) | Billboard/cone view transform | Analytic trig glow / radial point sprite (`AdditiveBlending`) | **Trivial** (`0.5` day total) |
| **`PainterlyPostShader`** (`painterlyPost.glsl.ts` + `postprocess.ts`) | Fullscreen quad | **Hardware: `51` taps/px (`9` luma + `36` Kuwahara + `5` depth + `1` paper)** + sqrt/eigenvector math **on `HalfFloat` buffer (`100%` paid at `painterlyIntensity = 62%`)** | **Medium–High** (2–3 days TSL compute/fragment node + `BloomNode` + `SMAANode`) |

**Answer to User's Screenshot Question (`Painterly Brush Intensity: 62%`):**
- At **any value above `0.001`** (`62%` or even `1%`), **`PainterlyPostShader` STILL executes every single one of those `51` texture lookups and Kuwahara tensor math operations per pixel** (`if (inten > 0.001 ...)` in `painterlyPost.glsl.ts:166`), AND `uShimmerStrength` continues UV-warping in `terrain`/`surface`/`foliage`.
- Even setting the slider to `0%` only skips the `45`-tap Kuwahara/Sobel branch inside `PainterlyPostShader`; the pipeline STILL runs the full `RenderPass` HDR target, `uPaperMap` fetch + grading pass, 12-draw `UnrealBloomPass`, 3-pass `SMAAPass`, `OutputPass`, plus all `21`-tap terrain and `15`-tap triplanar surface shaders. Therefore **lowering/removing the `Painterly Brush Intensity` slider via UI does NOT solve the architectural bottlenecks** — whereas baking/precomputing impasto derivatives, merging/optimizing the post-pass kernel & bloom/SMAA targets, and reducing overdraw/triangle geometry gives massive gains **while keeping the exact 62% painted look**!

---

## 6. Exhaustive Coverage Ledger (Every Workspace File & Asset Reviewed)

Every source file, shader, test, config, doc, and 3D model in `C:\Users\shaur\antigravity\Brushwood-Wanderer-2026-11-30-c3095` is tracked below. Zero runtime Web Workers exist.

### 6A. Root Configs, Docs & UI / Audio / Utils

| File | Lines | Reviewed | Key Findings / Role |
|---|---:|:---:|---|
| `package.json` | 40 | **yes** | `three@^0.187.0`, `cannon-es@^0.20.0`, `vite@^8.3.0`, `react@^19.0.1`, `lil-gui`, `motion`; zero worker packages |
| `vite.config.ts` | 76 | **yes** | Good `rolldownOptions` chunk splitting (`three-addons`, `three-core`, `physics-vendor`, `ui-vendor`) |
| `tsconfig.json` | 28 | **yes** | `ES2022` / `ESNext`, `bundler` resolution |
| `index.html` | 29 | **yes** | External Google Fonts (`Fraunces`, `Plus Jakarta Sans`) block first paint/offline CSS; pinch-zoom disabled |
| `.env.example` | 9 | **yes** | Template env vars |
| `.env` | 2 | **excluded** | Secret file — excluded per security rule |
| `.gitignore` | 8 | **yes** | Standard ignores; project lacks standalone `.git` root |
| `.vscode/launch.json` | 11 | **yes** | IDE launch config |
| `.vscode/settings.json` | 3 | **yes** | Editor preference |
| `metadata.json` | 1 | **yes** | App manifest metadata |
| `README.md` | 99 | **yes** | Legacy pre-expansion docs (`cape` refs) |
| `bun.lock` | — | **yes** | Lockfile (verified non-runtime config) |
| `docs/superpowers/specs/2026-12-06-verdantia-survival-expansion-design.md` | 122 | **yes** | Gameplay survival/combat expansion spec |
| `public/models/CREDITS.txt` | 35 | **yes** | CC0/MIT attributions for all 55 GLB assets |
| `.aistudio/`, `.antigravity/`, `.verify/` | — | **yes** | Historical AI session artifacts & 45 prior PNG verification screenshots (non-runtime) |
| `src/main.tsx` | 5 | **yes** | React root mount |
| `src/index.css` | 72 | **yes** | Tailwind v4 + `.atelier-slider` + `lil-gui` fixed positioning |
| `src/App.tsx` | 204 | **yes** | Full-tree unmemoized React state; inline closures on every HUD tick (`0.10s`); unthrottled `setJoyKnob` in touchmove |
| `src/audio/soundscape.ts` | 432 | **yes** | Per-frame unconditional `setTargetAtTime` on 4 params; one-shot nodes un-disconnected; `dispose()` omits `initialized = false` |
| `src/utils/gltfLoader.ts` | 7 | **yes** | Single `GLTFLoader().setMeshoptDecoder(MeshoptDecoder)` factory |
| `src/utils/random.ts` | 65 | **yes** | Fast allocation-free `SeededRandom` + `clamp/smoothstep/lerp/damp` |
| `src/utils/noise.ts` | 606 | **yes** | **Top CPU hotspot**: `getTerrainHeight` calls full `sampleTerrain` (wasting biome/leaf/rock noise + `9` object/array allocs in `sampleBiomeWeights` + `14× Math.hypot` in `distanceToPath`); `getSteppingStoneY` re-allocates coordinate arrays |
| `src/utils/noise.test.ts` | 128 | **yes** | 6 deterministic terrain tests (test-only) |
| `src/ui/GameHud.tsx` | 550 | **yes** | Re-renders on 0.10s ticks; inline `CARDINALS`/`map` work; CSS `transition-all` on `width` HP/Stamina bars triggers layout |
| `src/ui/InventoryModal.tsx` | 217 | **yes** | Computes `Object.entries()` per recipe on every HUD tick while open |
| `src/ui/LoadingScreen.tsx` | 57 | **yes** | Animates CSS `width` instead of `scaleX` |
| `src/ui/ParchmentMapModal.tsx` | 246 | **yes** | 7 SVG `<radialGradient>` fills + landmark lists re-rendered on HUD ticks while open |
| `src/ui/PauseModal.tsx` | 91 | **yes** | Renders `WorldSettingsForm` |
| `src/ui/PhotoModeOverlay.tsx` | 114 | **yes** | Unthrottled slider `onChange` pushing full `applySettings` resize/rebind |
| `src/ui/TitleOverlay.tsx` | 299 | **yes** | Title backdrop + settings/controls modal |
| `src/ui/WorldSettingsForm.tsx` | 155 | **yes** | Unthrottled sliders calling `applySettings` (Full FBO resize on Render Scale slider drag!) |

### 6B. Core, Engine, Characters & Physics

| File | Lines | Reviewed | Key Findings / Role |
|---|---:|:---:|---|
| `src/core/types.ts` | 194 | **yes** | `DEFAULT_SETTINGS` (`quality: 'high'`, `painterlyIntensity: 0.62`, `shadows: true`, `ranger`) |
| `src/core/inventory.ts` | 208 | **yes** | Pure inventory state, zero allocations during gameplay |
| `src/core/inventory.test.ts` | 43 | **yes** | Unit test (test-only) |
| `src/core/input.ts` | 396 | **yes** | Clean allocation-free polling + pointer lock/drag arbitration |
| `src/core/camera.ts` | 278 | **yes** | **Per-frame `updateGameplay`**: `6` raymarch `getTerrainHeight` calls (`sampleTerrain`) + linear scan of all `~981` trees + `1` floor `getTerrainHeight` |
| `src/core/wind.ts` | 49 | **yes** | Zero-alloc `WindSystem.sampleAt(out)` |
| `src/core/postprocess.ts` | 146 | **yes** | **Huge GPU hotspot**: HalfFloat `rt1/rt2` + `Depth` (~50 MB), 51-tap `PainterlyPost`, 12-draw `UnrealBloom`, 3-pass HalfFloat `SMAAPass`, `OutputPass` |
| `src/engine/debugGui.ts` | 59 | **yes** | Lazy-loaded `lil-gui` on backtick |
| `src/engine/worldScene.ts` | 384 | **yes** | Orchestrates world layers; `buildings.placed.map()` alloc per frame; `getNearbyPrompt` linear scans all trees every 0.10s |
| `src/engine/GameEngine.ts` | 1,233 | **yes** | Fixed `1/60` physics loop (`<=4` substeps); `renderScale=1.25` @ `ultra`; 1-way `autoQualityTimer` (`ultra->high->medium` only); `for allTrees` tick |
| `src/characters/hero.ts` | 237 | **yes** | `HeroCharacter`: contact shadow + `torchLight` (`PointLight` always present!) + squash/step wrapper |
| `src/characters/gltfHero.ts` | 568 | **yes** | Hosts up to 6 SkinnedMesh GLB heroes in cache (`frustumCulled = false`, per-mesh cloned `MeshStandardMaterial`, `41` bones) |
| `src/physics/controller.ts` | 409 | **yes** | **11–16 `sampleTerrain` calls/tick** (incl. 3 redundant off-bridge checks L396-398), 2× linear obstacle scans, closure alloc/tick |
| `src/physics/controller.test.ts` | 171 | **yes** | 8 unit tests (test-only) |
| `src/physics/world.ts` | 448 | **yes** | **40 `cannon-es` bodies calling `getTerrainHeight` on ALL props/tick even when `SLEEPING`**, 75 un-instanced meshes, 1 unused `outlineMat` |

### 6C. Shaders & Procedural Textures

| File | Lines | Reviewed | Key Findings / Role |
|---|---:|:---:|---|
| `src/shaders/painterlyChunks.ts` | 163 | **yes** | Fast 3x3 normal matrix approx (`FAST_NORMAL_MATRIX_GLSL`), `vnoise2`, cloud shadow, tangent slope helper, fog |
| `src/shaders/surface.glsl.ts` | 312 | **yes** | **`15` triplanar taps/px**; compiled into ~80+ separate `ShaderMaterial` programs across world |
| `src/shaders/terrain.glsl.ts` | 178 | **yes** | **`21` triplanar `2048²` taps/px** + 3 `vnoise2` + contact shadow |
| `src/shaders/foliage.glsl.ts` | 150 | **yes** | **`5` `2048²` taps/px** + **`alpha discard`** + 4–8x `DoubleSide` overdraw |
| `src/shaders/grass.glsl.ts` | 130 | **yes** | Vertex bend + hero flatten; fragment 1 tap + backlighting + fog across 160k blades |
| `src/shaders/sky.glsl.ts` | 126 | **yes** | Fullscreen background sphere (`860m` `BackSide`); FBM clouds + night stars |
| `src/shaders/water.glsl.ts` | 112 | **yes** | 2 impasto taps + 2 `vnoise2` caustics + transparent blending over `78×450m` |
| `src/shaders/painterlyPost.glsl.ts` | 288 | **yes** | **51 taps/px** Kuwahara/Sobel/Depth/Paper (`PainterlyPostShader`) + 2-tap `SoftwarePainterlyShader` |
| `src/textures/brushAtlas.ts` | 457 | **yes** | Generates **3× `2048²`** (`~64 MB` VRAM) + 3× `512²` + 1× `256²` uncompressed `CanvasTexture`s on main thread at startup |

### 6D. World Systems

| File | Lines | Reviewed | Key Findings / Role |
|---|---:|:---:|---|
| `src/world/sky.ts` | 325 | **yes** | `1` `DirectionalLight` (`2048×2048` PCF shadows every frame), `1` `HemisphereLight`, sky dome (`frustumCulled=false`) |
| `src/world/terrain.ts` | 135 | **yes** | `36` chunks (`84×84` inner / `48×48` outer), `matrixAutoUpdate=false`, `receiveShadow=true`, synchronous boot bake |
| `src/world/trees.ts` | 2,151 | **yes** | Up to `980` trees in `16` sectors (`trunkInst` casts/receives shadow, `leafInst` `40`-tri cards), `450` impostors, 9 bark `ShaderMaterial`s, `512²` birch `DataTexture` |
| `src/world/undergrowth.ts` | 2,867 | **yes** | `48` toroidal grass chunks (`55`-tri near tufts), `120` high-poly flower chunk insts (`400-624`t/ea), **un-culled world-wide ferns (`960`), bushes (`480`), mushrooms (`340`), rocks (`320` w/ shadows!), reeds, stumps, props**, 13 transparent god rays |
| `src/world/landmarks.ts` | 1,765 | **yes** | **`1,787` sync + `11` async un-batched single `THREE.Mesh`es**, `63` materials (dups), `1,614` shadow casters, `matrixAutoUpdate=true` everywhere, **`63` `.lookAt()` halos/frame** |
| `src/world/villageStructures.ts` | 481 | **yes** | 11 static GLB sites; new `ShaderMaterial`/cloned `MeshStandardMaterial` per mesh; forces `castShadow+receiveShadow` on all sub-meshes; `swapStructureKind` leaks orphaned halo + misses `matrixAutoUpdate=false` |
| `src/world/villageStructures.test.ts` | 41 | **yes** | 2 unit tests (test-only) |
| `src/world/buildingCatalog.ts` | 253 | **yes** | `validateBuildingPlacement`: `5 × sampleTerrain` + linear `obstacles` scan + object allocs on build frames |
| `src/world/buildingCatalog.test.ts` | 45 | **yes** | 2 unit tests (test-only) |
| `src/world/buildingSystem.ts` | 467 | **yes** | **Unbounded `PointLight` added per placed sanctuary structure/campfire/lantern** (forces Three.js shader recompilations!); fresh geometries allocated per lantern/plot; `placed.map` alloc in ghost update |
| `src/world/sharedMesh.ts` | 964 | **yes** | `createCanopyCardGeometry` (`40` tris!), `frustumCulled=false` on canopy clouds, `addPaintedMesh` defaults `castShadow=true, receiveShadow=true` |
| `src/world/water.ts` | 849 | **yes** | `161` single meshes (`24` planks × 2, `16` stones, `12` × `1,120`-tri lotus flowers!), `frustumCulled=false` on `splashSprites`+`koiInst`, `28` sprite matrix rebuild/frame |
| `src/world/animalBrain.ts` | 335 | **yes** | Up to `273` wildlife placements; 1 `getTerrainHeight` per visible land mammal; zero obstacle collision |
| `src/world/animalMammals.ts` | 1,723 | **yes** | Builds `12–24` individual meshes per mammal (`toNonIndexed()` triples verts; sheep retain `20–22` draws permanently!) |
| `src/world/animals.ts` | 1,980 | **yes** | `~5,000+` procedural animal meshes; **`castShadow=true` on tiny eyes/catchlights/songbird beaks**; hidden fox/deer geometry left in scene; `2` unused outline mats |
| `src/world/animals.test.ts` | 126 | **yes** | 4 unit tests (test-only) |
| `src/world/gltfAnimals.ts` | 167 | **yes** | Clones wildlife GLBs with **`frustumCulled=false`**, `castShadow=true` |
| `src/world/monsters.ts` | 819 | **yes** | **No distance culling**, **`om.clone()` material leak on spawn/death**, **`O(active * obstacles)` scan**, redundant sanctuary checks, per-frame `[raw]` array allocs, `frustumCulled=false` |
| `src/world/harvesting.ts` | 559 | **yes** | **Leaks Geo+Mat on `'heart'`/fallback drops**, ignores physics sleep on `48` drops (`resolveTerrainContact` every frame), `new Vector3` alloc per falling trunk, `matrixAutoUpdate=true` on static nodes/stumps |
| `src/world/leaves.ts` | 596 | **yes** | **`720` leaves + `48` dust + `52` butterflies + `48` un-culled birds upload full `instanceMatrix` EVERY frame** (even idle / settled / `!leafPhysics`), `frustumCulled=false` on all `7` drawables |
| `src/world/vfx.ts` | 411 | **yes** | Unconditional `instanceMatrix` upload for `96` inactive sparks & `28` inactive ribbons every frame; un-culled `updraftWisps`; `8` split ring `MeshBasicMaterial`s |
| `src/world/missions.ts` | 327 | **yes** | `5` missions; `getHudMissions()` allocates `5`-item array + `formatCost()` 3 arrays on each HUD snapshot (`0.10s`) |
| `src/world/missionsAndMonsters.test.ts` | 72 | **yes** | 2 unit tests (test-only) |

### 6E. All 55 `.glb` Assets (`public/models/**`)

Every single `.glb` file (`55/55`) was parsed cleanly by `scratch/asset_census.py` and logged in `scratch/asset_census.json` (`reviewed = yes`):
- `heroes/` (`6`): `ranger.glb`, `mage.glb`, `knight.glb`, `barbarian.glb`, `traveler.glb`, `mascot.glb`
- `monsters/` (`7`): `skeleton_warrior.glb`, `skeleton_minion.glb`, `skeleton_rogue.glb`, `skeleton_mage.glb`, `wasp.glb`, `spider.glb`, `wolf.glb`
- `wildlife root` (`5`): `stag.glb`, `deer.glb`, `fox.glb`, `parrot.glb`, `stork.glb`
- `structures/` (`25`): `castle_keep.glb`, `temple_s3.glb`, `inn.glb`, `smithy.glb` (**dup of `smithy_s3.glb`**), `smithy_s3.glb`, `temple_s2.glb`, `smithy_s2.glb`, `temple_s1.glb`, `crypt_shrine.glb`, `smithy_s1.glb`, `tower.glb`, `well.glb`, `chest.glb`, `windmill_large.glb`, `watchtower_s3.glb`, `campfire_lit.glb`, `cottage_s3.glb`, `watchtower_s2.glb`, `gazebo.glb`, `cottage_s2.glb`, `campfire.glb`, `watchtower_s1.glb`, `cottage_s1.glb`, `shrine.glb`, `fence.glb`
- `items/` (`12`): `hammer.glb`, `scythe.glb`, `axe.glb`, `ore_chunk.glb`, `sword.glb`, `stone_chunk.glb`, `hay_bundle.glb`, `torch.glb`, `bone_shard.glb`, `wood_log.glb`, `staff_wand.glb` (**bloated `1.24 MB` texture**), `crystal.glb`
