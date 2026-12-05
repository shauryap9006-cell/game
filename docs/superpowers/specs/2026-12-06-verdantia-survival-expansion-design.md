# Verdantia Survival & Combat Expansion — Design Document

**Date:** 2026-12-06  
**Status:** Ready for Final User Approval (Passed Builder Review)  
**Target Codebase:** Verdantia (`three@0.187.0`, `cannon-es@0.20.0`, `vite@8.3.0`, React 19 + TypeScript)

---

## 1. Intent & Why

Transform Verdantia from a peaceful walk-around world into a cohesive **harvest, build, quest, and night-survival action adventure** while keeping all recent WebGL2 / Vite 8 / Meshopt performance gains intact:
- Permanently remove the procedural `Lyra` rig and Verlet cloth cape so every playable hero uses polished, cape-free CC0 `.glb` rigs with restored combat, chop, pickup, hit-reaction, and death animations.
- Add physical world interaction: chop trees down with real `cannon-es` falling trunks and rolling logs, scythe dense grass into thatch, fight night monsters with directional knockback, construct staged houses and functional utility stations out of harvested resources, and purify/restore ancient monuments through multi-stage missions.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
1. **Capeless CC0 Hero Roster (6 Heroes):** Remove `Lyra` and cloth cape systems permanently; expand hero roster to **Rowan** (`ranger.glb`, new default), **Bramble** (`mage.glb`), **Alden** (`knight.glb`), **Torin** (`barbarian.glb`), **Robin** (`traveler.glb`), and **Pip** (`mascot.glb`). Strip all `*_Cape` mesh nodes and restore full harvest/combat/pickup/hit/death clips.
2. **Real-Physics Resource Harvesting:** Chop trees with swing animations -> physical falling trunk (`cannon-es`) -> stump + rollable `WoodLog` drops; scythe nearby grass patches cleanly within toroidal grass chunks for `Thatch`; strike boulders for `Stone` and `Ore`.
3. **Closed-Shell Staged House Building & Utility Stations:** Equip Build Hammer (`Slot 4`) to place Blueprint Plots (**Cozy Cottage**, **Lookout Watchtower**, **Smithy Shed**) and utility props (**Campfire**, **Lantern Post**, **Timber Fence**, **Storage Chest**). Cottages/Towers upgrade across Stages `1 -> 3` by feeding materials and stay indestructible closed-shell exteriors surrounded by warm Hearth Sanctuary Auras.
4. **Monument Missions & Night Monster Raids:** Expand landmarks from `9` to `12` (`Sunstone Temple Ruin`, `Ironcrest Castle Bastion`, `Mossgate Crypt Shrine`). Tackle Missions 1–4 in open order to unlock the Finale Mission 5 at Sunken Megalith Circle. Collect **Sun-Dew Orbs** (`24`) for `Sun-Crystal` + `+5 Max HP/Stamina` each. At night (or during Monument Purification trials), animated monsters spawn outside Sanctuary Zones and hunt only the hero.
5. **Inventory, Crafting & Clean HUD:** Compact bottom `1–4` Tool Hotbar + Material counters + Health/Stamina bars, `B`/`I` Backpack Modal, Chest Stash & Smithy Forge UI, and top-right Mission Tracker.
6. **Automated Asset & Animation Verification:** Auto-download CC0 `.glb` packs from GitHub mirrors (`KayKit`, `trebeljahr/quaternius-showcase`, `shorepine/kenney`), optimize via the scratch Meshopt/WebP pipeline, and verify every hero/monster animation, ground `min.y`, and collider via automated tests.

### Non-Goals
- Walkable interior room geometry (multi-wall OBB rooms, roof fade-away cameras) or monster damage/destruction against player houses.
- Full freeform piece-by-piece snapping of individual walls/floors/roofs in this pass (data model prepares `snapSockets[]` so piece-by-piece snaps plug in cleanly later).
- Multiplayer / cloud persistence or WebGPU/TSL shader rewrite.

### Anti-Goals
- **Zero FPS regression:** Preserve `180,000`-tuft toroidal grass culling, `16`-sector instanced trees, shader normal-matrix optimization, and Vite 8 chunk splitting.
- **No soft-locks or punishing corpse runs:** Defeat (`0 HP`) never deletes tools, buildings, carried materials, or spent quest altar offerings.

---

## 3. Architectural Constraints & Resolved Engineering Calls

- **Asset Toolchain (`scratch/opt_env` & `scratch/models_backup/`):** Existing optimizer tools (`@gltf-transform/{core,extensions,functions}`, `meshoptimizer`, `sharp`) and unpruned hero `.glb` originals reside outside the repo in the session artifact scratch directory (`C:\Users\shaur\.gemini\antigravity\brain\c78f8e40-6213-4aa1-a76f-221ba48de230\scratch\`). Zero new runtime dependencies are added to workspace `package.json`.
- **Bone Sockets & Missing Clip Fallbacks (`Robin`/`Pip`):** Held 3D tools attach cleanly via ordered socket lookup (`['handslot.r', 'Fist.R', 'hand.r']`) with calibrated local offset/rotation. For `Robin` (`traveler.glb`, lacks a dedicated `Jump` clip) and `Pip` (`mascot.glb`, uses `Punch`/`Duck`), `gltfHero.ts` maps `Chop`/`Attack` -> `Dagger_Attack` / `Punch`, `Jump` -> `Roll` crouch-hop fallback + procedural vertical arc + upper-body swing rotation so every hero triggers smooth visual motion with zero empty animation actions.
- **Input Arbitration & Stat Parity:**
  - `Shift` remains strictly **Sprint**; **Dodge / Roll** triggers via **`Right-Click` / `Alt` / `C`**.
  - Without pointer lock, holding Left-Click + moving mouse `> 6px` orbits the camera without swinging; crisp Left-Click `< 6px` (or `F` anytime) swings the equipped `1–4` hotbar tool. Pointer Lock Left-Click always swings immediately.
  - All 6 heroes share equal base gameplay stats (`100` base HP, `100` Stamina, equal swing damage) and display hero-appropriate tool meshes (`axe.glb` / `sword.glb` / `scythe.glb` / `staff_wand.glb` / `torch.glb` / `hammer.glb`) cleanly.
- **Defeat & Safe Respawn:** On `0 HP`, the screen fades briefly (`1.4s`), restores `100%` HP/Stamina, keeps **100% of carried materials, tonics, upgrades, and armed altar offerings**, clears active aggro monsters near home, and respawns cleanly at the latest built **Stage 3 Cottage** (or Spawn `(0, 26)` by the safe Well).

---

## 4. Considered Approaches & Chosen Design

1. **Building System:** Chose **Closed-Shell Staged Blueprint Plots (`Stage 1 -> 3`) + Functional Utility Stations** over Walkable Interior OBB Rooms or Instant Prefabs. Matches downloaded Quaternius `Level1 -> Level3` silhouettes cleanly with `CylinderObstacle` footprints, avoids camera-inside-wall occlusion bugs, and gives `Cozy Cottage`, `Watchtower`, `Smithy Shed`, and `Storage Chest` clear mechanical identity while keeping `snapSockets[]` ready for future modular piece building.
2. **Harvesting Physics:** Chose **Real `cannon-es` Felling & Dynamic Pickups** (3-hit falling tree trunk -> Stump + rollable `WoodLog` bodies; dynamic scythe patch mask inside `ForestUndergrowth` -> `Thatch` bundles) over instant harvest poofs.
3. **Day/Night & Safety:** Chose **11:00 AM Start + Safe Village Well (`8m`) + Built Sanctuaries** over pre-existing buildings being safe zones or harsh minute-one ambushes. Players get `~2.5` minutes before sunset to chop trees and craft their first Campfire or Cottage.
4. **Missions & Orbs:** Chose **Open-Order Missions 1–4 -> Unlock Finale Mission 5 + Sun-Dew Orbs Award `Sun-Crystals` (+5 HP/Stam)**, giving clear exploration motivation for the existing 24 Orbs across all 12 Landmarks.

---

## 5. Detailed System & Asset Specification

### 5.1 Asset Pipeline & Exact `.glb` Mapping (Verified HTTP 200 CC0)
Optimize and store in `public/models/` with updated `public/models/CREDITS.txt`:

| Role | Target File (`public/models/...`) | Upstream CC0 Source | Clip Verification Set |
| :--- | :--- | :--- | :--- |
| **Heroes (`6`)** | `heroes/ranger.glb` (**Rowan**), `mage.glb` (**Bramble**), `knight.glb` (**Alden**), `barbarian.glb` (**Torin**), `traveler.glb` (**Robin**), `mascot.glb` (**Pip**) | `scratch/models_backup/` + `KayKit-Character-Pack-Adventures-1.0` | `Idle`, `Walk`, `Run`, `Jump`/`Roll`, `Chop`/`Attack`/`Cast`, `PickUp`, `Hit`, `Death` (zero `*_Cape` visible). |
| **Monsters (`7`)** | `monsters/skeleton_warrior.glb`, `skeleton_mage.glb`, `skeleton_rogue.glb`, `skeleton_minion.glb`, `wolf.glb`, `spider.glb`, `wasp.glb` | `KayKit-Character-Pack-Skeletons-1.0` + `quaternius-showcase` (`animals_pack`, `easy_enemies_pack`) | `Idle`/`Idle_2`, `Walk`/`Flying`, `Run`/`Gallop`, `Attack`/`Spellcast`, `HitReact` (when present), `Death`. |
| **Houses & Stations (`structures/`)** | `cottage_s1/2/3.glb` (`Houses_FirstAge_1_Level1..3`), `watchtower_s1/2/3.glb` (`WatchTower_FirstAge_Level1..3`), `smithy_s1/2/3.glb` (`Storage_FirstAge_Level1/2` + `Blacksmith.glb`), `campfire.glb` (`Bonfire.glb`), `campfire_lit.glb` (`Bonfire_Lit.glb`), `fence.glb`, `chest.glb` (`Chest_Closed.glb`) | `quaternius-showcase` (`real_time_strategy_pack`, `medieval_village_pack`, `rpg_items_pack`) | Normalized min-Y `0`, warm window emissives linked to `uNightFactor`, collider radius locked to base footprint. |
| **New Monuments (`structures/`)** | `temple_s1/2/3.glb` (`Temple_FirstAge_Level1..3`), `castle_keep.glb` (`TownCenter_SecondAge_Level3.glb`), `crypt_shrine.glb` (`Wonder_FirstAge_Level1.glb`), `windmill_large.glb` (`Windmill_SecondAge.glb`) | `quaternius-showcase` (`real_time_strategy_pack`) & `shorepine/kenney` (`graveyard`) | Added as landmarks `10..12` in `WORLD_LANDMARKS`, clearing trees/paths cleanly. |
| **Tools & Drops (`items/`)** | `axe.glb`, `scythe.glb`, `sword.glb`, `staff_wand.glb` (`2H_Staff`/wand), `torch.glb` (`WoodenTorch_Fire.glb`), `hammer.glb` (`Hammer_Small.glb`), `wood_log.glb` (`WoodLog.glb`), `hay_bundle.glb` (`Hay.glb`), `stone_chunk.glb` (`Resource_Rock_1.glb`), `ore_chunk.glb` (`Mineral.glb`) | `quaternius-showcase` (`medieval_weapons_pack`, `survival_pack`, `rpg_items_pack`) | Attached cleanly to hand sockets or dynamic `cannon-es` rigid bodies. |

### 5.2 Hero Cleanup — Deleting Lyra & Verlet Cape
- **Permanent Code Deletions:** `src/characters/heroBody.ts`, `src/characters/heroHead.ts`, `src/characters/heroGear.ts`, `src/characters/cape.ts`, `src/characters/capeSim.ts`, `src/characters/cape.test.ts`, `src/shaders/cape.glsl.ts`.
- **Refactors:** Simplify `src/characters/hero.ts` + `gltfHero.ts` strictly around GLB rigs (`displayedHeroId`, held-tool socket, combat/chop action blending); default `DEFAULT_SETTINGS.hero = 'ranger'` (`Rowan`); remove `'lyra'` & `capePhysics` across `types.ts`, `GameEngine.ts`, `worldScene.ts`, `TitleOverlay.tsx`, `WorldSettingsForm.tsx`, `PauseModal.tsx`, `debugGui.ts`, `vfx.ts`.
- **Updraft Thermal Boost (`HeroController`):** Keep `WORLD_UPDRAFTS` interactive when holding `Space` inside glowing wind rings (`inUpdraft`) for vertical leaf-wind soaring (`Air Boost`) without any cloth glide stall elsewhere.

### 5.3 Harvesting, Drops & `cannon-es` Physics
- **Trees (`src/world/trees.ts` + `harvesting.ts`):** Register instance lookup (`trunkInst`, `trunkIndex`, `detailInst`, `leafInst`, slice `[leafStart, leafCount]`) per `TreeCollider` (`hp = 3`). Chopping plays chop clip + spawns bark bursts + `uShakeStrength` pulse. At `0 HP`, hide tree instances via zero matrix scale, disable obstacle collider, tilt & drop a temporary `cannon-es` falling trunk for `~1.1s`, then leave a low static stump collider + spawn `3–4` rollable `WoodLog` rigid bodies (`+3 Wood` each on pickup). Respawns after `3` game days.
- **Grass Cutting (`src/world/undergrowth.ts`):** Scythe swing registers a `2.8m` mowed circular patch in `mowPatches` (`restoreAtDay = now + 3`), invalidates only overlapping toroidal chunks cleanly without losing tile determinism, bursts cut green blades, and drops `2–3` bouncy `Thatch` bundles.
- **Stone & Metal Rocks:** Placed mineable rock clusters (`Resource_Rock_*` / existing `rockColliders` marked mineable) break in 3 hits -> yield `Stone` + `Metal Ore` (replaces rock nodes periodically).
- **Body Pool:** Dynamic dropped `cannon-es` pickups sleep when settled and stay capped at `48` active world bodies (magnetic pull within `2.6m`).

### 5.4 Inventory, Crafting, Forging & Stash
- **Carried Inventory (`src/core/inventory.ts`):** Tracks `wood`, `thatch`, `stone`, `ore`, `crystal`, `bones`, `tonics`, plus upgrade flags (`bladeTier: 0..2`, `armorTier: 0..2`, `charmTier: 0..1`).
- **Storage Chest (`StashState`):** Separate persistent material bank accessible via `E` next to any placed `Storage Chest` to transfer stacks cleanly.
- **Crafting & Smithy Shed:**
  - Quick crafting in Backpack (`B` / `I`) or Campfire: `Healing Tonic` (`2 Thatch + 1 Bones`), `Lantern Oil` (`1 Wood + 1 Bones` for Torch).
  - **Smithy Shed Anvil (`E`)** unlocks forged upgrades: `Iron-Edged Blade` (`8 Wood + 6 Stone + 4 Ore` -> `+45%` combat/chop damage), `Timber & Iron Mail` (`6 Thatch + 6 Stone + 4 Ore` -> `+35` Max HP & `-20%` hit damage), `Sunward Charm` (`3 Crystal + 6 Bones` -> `+4m` personal ward aura & stamina regen).

### 5.5 House Building & Sanctuaries (`src/world/buildingSystem.ts`)
- **Blueprints (`Slot 4` Hammer):**
  - `Cozy Cottage`: Plot `4 Wood + 4 Thatch` -> Stage 1 (`+6 Wood + 4 Stone`) -> Stage 2 (`+8 Wood + 6 Thatch`) -> Stage 3 Finished Cottage (`+8 Wood + 6 Stone`). Grants `14m` Hearth Sanctuary (`+2 HP/s` inside ring, `R` Rest to Dawn `06:30` / Dusk `19:45`, respawn anchor).
  - `Lookout Watchtower`: Plot `4 Wood + 4 Stone` -> Stage 1..3 -> `22m` Sanctuary Aura + glowing compass radar pins highlighting active night monsters.
  - `Smithy Shed`: Plot `4 Wood + 4 Stone` -> Stage 1..3 -> `12m` Sanctuary + interactive Forge Station (`E`).
  - `Utility Props` (1-step place): `Campfire` (`4 Wood + 2 Stone`, `8m` ward + `R` Rest), `Lantern Post` (`2 Wood + 1 Ore`, `7m` ward), `Timber Fence` (`3 Wood`, blocker obstacle), `Storage Chest` (`5 Wood + 2 Ore`).
- Valid placement checks slope, water level (`WATER_LEVEL`), roads, and monument exclusion zones, plus `15°` rotation (`R`) and modular `snapSockets[]`.

### 5.6 Expanded Monuments, Missions & Night Monsters
- **12 Landmarks (`WORLD_LANDMARKS`):** Existing `9` plus **Sunstone Temple Ruin** `(118, -68)`, **Ironcrest Castle Bastion** `(-128, -110)`, **Mossgate Crypt Shrine** `(96, 158)` with dedicated clearing trails and scenery in `noise.ts` / `landmarks.ts`.
- **5 Monument Missions (`src/world/missions.ts`):**
  - Missions 1–4 open in parallel:
    1. *Amberleaf Timber Watch* (`Amberleaf Smithy` / `Lookout`): Deliver `12 Wood + 8 Stone` -> `+15% Chop Speed` & Watchtower Lantern ignition.
    2. *Hollow Thatch Shelter* (`Lavender Cottage`): Deliver `16 Thatch + 8 Wood` -> `+20 Max Stamina` & Hearth comfort buff.
    3. *Purify Sunstone Temple*: Offer `10 Stone + 2 Crystal` + defeat triggered wave (`4 Skeletons`) -> Permanent `20m` Temple Sanctuary + `3 Crystal` reward.
    4. *Clear the Mossgate Pack*: Defeat `5` Night Monsters near Mossgate Shrine -> `+25 Max HP` + `2 Crystal`.
  - **Finale Mission 5** (*Rekindle Sunken Megalith Circle*): Unlocks once Missions 1–4 complete -> Offer `4 Crystal` + defeat **Megalith Skeleton Champion + Escorts** -> Valley Purified Banner + Victory Summary (world stays endlessly playable!).
- **Night Monster AI (`src/world/monsters.ts`):**
  - Spawns `19:30–05:30` (starting Day 1 at `11:00` AM -> ~2.5 min to sunset) or immediately on Monument Purification activation; fades to dawn ash embers at `06:00`.
  - Up to `14` active pooled monsters (`Skeleton Warrior`, `Skeleton Rogue`, `Skeleton Mage`, `Skeleton Minion`, `Dire Wolf`, `Shadow Spider`, `Night Wasp`) spawning `18m–52m` from hero outside Sanctuary zones (`Village Well 8m`, built Houses `14m–22m`, Campfires `8m`, Lanterns `7m`, Purified Shrines `20m`).
  - Telegraphed windup flash before melee lunges/mage projectiles; knockback impulse + white hit flash + `HitReact` animation on player hit; bursts into `Bones`, `Healing Heart`, or `Ore` on `Death` clip completion.

---

## 6. Verification Plan

1. **Automated Asset & Animation Audit:** Verify every Hero (`6`) and Monster (`7`) `.glb` loads cleanly with `MeshoptDecoder`, binds `Idle/Walk/Run/Attack/Hit/Death` (plus tool sockets `handslot.r` / `Fist.R`), sits flush at `y = 0 ± 0.05m`, and shows zero capes.
2. **Unit Test Suite (`npx tsx --test`):** Add `inventory.test.ts`, `buildingSystem.test.ts`, `missionsAndMonsters.test.ts` and update `controller.test.ts` & `villageStructures.test.ts` for capeless 6-hero validation + updraft boost.
3. **Full End-to-End Headless Browser Verification (`dist/` build):**
   - Clean boot into **Rowan** (`ranger`), toggle through all 6 heroes cleanly, zero `Lyra`/cape refs, zero console/page errors.
   - Chop tree (`Slot 1`) -> falling trunk -> collect `WoodLog`; scythe grass (`Slot 2`) -> collect `Thatch` + visible mowed patch.
   - Place & upgrade Stage 1->3 Cottage (`Slot 4`) -> test Sanctuary ward, `Storage Chest` stash transfer, `Smithy` upgrade, and `R` Rest to Dusk.
   - Test Night Monster spawning, melee & spark-bolt combat (`Slot 3`), knockback, monster death drop, Monument Mission progression, and visual screenshots of all states.
