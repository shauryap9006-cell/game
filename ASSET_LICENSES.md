# Asset Licenses & Provenance (`ASSET_LICENSES.md`)

All external and project-generated models, textures, audio assets, and animation clips shipped in Verdantia are inventoried here with explicit source and license terms.

---

## 1. Existing 3D Models (`public/models/`)

| Asset | Source / Creator | License |
|---|---|---|
| `fox.glb`, `stag.glb`, `deer.glb` | Quaternius (Poly.pizza `m/Bc97C66HKi`, `m/tQdzbZ1Cmw`, `m/T6Cs7tmMHJ`) | CC0 1.0 Universal (Public Domain) |
| `stork.glb`, `parrot.glb` | `mrdoob/three.js` (`examples/models/gltf/`) | MIT License |
| `heroes/ranger.glb`, `mage.glb`, `knight.glb`, `barbarian.glb` | Kay Lousberg — KayKit Character Pack: Adventurers | CC0 1.0 Universal (Public Domain) |
| `heroes/traveler.glb`, `mascot.glb` | Quaternius (`Poly.pizza m/DgOCW9ZCRJ`, `m/kKtL4zvS3n`) | CC0 1.0 Universal (Public Domain) |
| `monsters/skeleton_*.glb` | Kay Lousberg — KayKit Character Pack: Skeletons 1.0 | CC0 1.0 Universal (Public Domain) |
| `monsters/wolf.glb`, `spider.glb`, `wasp.glb` | Quaternius — Animated Animals / Easy Enemies Pack | CC0 1.0 Universal (Public Domain) |
| `structures/*.glb` | Quaternius / Poly.pizza (Medieval Village, Real Time Strategy, RPG Items Packs) | CC0 1.0 Universal (Public Domain) |
| `items/*.glb` (`staff_wand.glb` from KayKit; others Quaternius) | Quaternius / Kay Lousberg | CC0 1.0 Universal (Public Domain) |

---

## 2. Water, Waterfall & VFX Textures (`public/textures/`)

| Asset | Generator / Source | License |
|---|---|---|
| `public/textures/water/river_flow_sdf.png` | CPU-baked offline (`scripts/bake_water_maps.py`, spline tangent + obstacle SDF) | CC0 1.0 Universal / Project-Original |
| `public/textures/water/water_normal_a.png` | CPU-baked offline (`scripts/bake_water_maps.py`, integer-harmonic Gerstner capillary normal map) | CC0 1.0 Universal / Project-Original |
| `public/textures/water/water_normal_b.png` | CPU-baked offline (`scripts/bake_water_maps.py`, counter-phase ripple normal map) | CC0 1.0 Universal / Project-Original |
| `public/textures/water/waterfall_streaks.png` | CPU-baked offline (`scripts/bake_water_maps.py`, anisotropic FFT filament/churn/spray RGBA) | CC0 1.0 Universal / Project-Original |
| `public/textures/vfx/mist_atlas.png` | CPU-baked offline (`scripts/bake_water_maps.py`, 4x4 wispy soft mist & spray puff sprite atlas) | CC0 1.0 Universal / Project-Original |

---

## 3. Audio Assets & Procedural Soundscapes

| Asset | Source / Method | License |
|---|---|---|
| *Fixed procedural synth (this repo)* | Canyon reverb IR, waterfall roar/shimmer, river spline babble, underwater 380Hz filter & wade/drip cues | CC0 1.0 Universal / Project-Original (`src/audio/soundscape.ts`) |

---

## 4. Animation Clips & Pose Overrides

| Asset | Source / Method | License |
|---|---|---|
| Base hero skeletal clips (`Idle`, `Walking_A`, `Running_A`, `1H_Melee_Attack_Chop`, `Sit_Floor_Idle`, etc.) | Embedded in KayKit & Quaternius hero `.glb` files above | CC0 1.0 Universal (Public Domain) |
| Procedural sit animations (`BenchSitDown`, `BenchSitIdle`, `BenchStandUp`, `GroundSitDown`, `GroundSitIdle`, `GroundStandUp`) + `AdditiveBreath` | Synthesized per-skeleton via Three.js `QuaternionKeyframeTrack` & `VectorKeyframeTrack` (`src/characters/gltfHero.ts`) | CC0 1.0 Universal / Project-Original |
