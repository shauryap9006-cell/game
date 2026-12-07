import * as THREE from 'three';
import { HeroAnimState, HeroCharacter, createIdleAnimState } from '../characters/hero';
import { SurvivalInventory } from '../core/inventory';
import { PERF_FLAGS } from '../core/perfFlags';
import { GameSettings, HeroId, LoadingProgress, QualityPreset, SmartSeatAnchor, TreeCollider } from '../core/types';
import { WindSystem } from '../core/wind';
import { CylinderObstacle } from '../physics/controller';
import { ForestPhysicsWorld } from '../physics/world';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { BrushTextureSet } from '../textures/brushAtlas';
import { WORLD_LANDMARKS, getWalkableHeight } from '../utils/noise';
import { SpatialHash2D } from '../utils/spatialGrid';
import { WoodlandAnimals } from '../world/animals';
import { BuildingWorldManager } from '../world/buildingSystem';
import { HarvestingSystem } from '../world/harvesting';
import { CollectibleOrb, ForestLandmarks } from '../world/landmarks';
import { LivingParticlesSystem } from '../world/leaves';
import { MissionManager } from '../world/missions';
import { MonsterManager } from '../world/monsters';
import { SkyAndLighting } from '../world/sky';
import { PaintedTerrain } from '../world/terrain';
import { ForestTrees } from '../world/trees';
import { ForestUndergrowth } from '../world/undergrowth';
import { WorldVfxSystem } from '../world/vfx';
import { VILLAGE_STRUCTURE_SITES } from '../world/villageStructures';
import { PaintedWaterSystem } from '../world/water';

export interface WorldUpdateParams {
  dt: number;
  simTime: number;
  dayFloat: number;
  timeOfDay: number;
  windStrength: number;
  autoDayCycle: boolean;
  dayCycleRate: number;
  leafPhysics: boolean;
  isPlaying: boolean;
  heroDodging: boolean;
  cameraPos: THREE.Vector3;
  heroPos: THREE.Vector3;
  heroVel: THREE.Vector3;
  heroYaw: number;
  inUpdraft?: boolean;
  heroAnim?: HeroAnimState;
  inventory: SurvivalInventory;
  onHeroHit: (dmg: number, attackerX: number, attackerZ: number) => void;
  onCollectPickup: (kind: string, amount: number) => void;
  onMissionCompleteToast: (msg: string) => void;
  onMonsterAttackSound: (ranged: boolean) => void;
}

export interface WorldUpdateResult {
  timeOfDayDelta: number;
  footstepHit: boolean;
  newlyCollectedOrb: CollectibleOrb | null;
  orbsCollected: number;
  newlyDiscoveredLandmarkName: string | null;
}

const FIXED_DT = 1 / 60;

/**
 * Owns all procedural 3D world layers, GLB hero & monster rigs, harvesting physics,
 * staged building plots, monument missions, and unified Title/Gameplay updates.
 */
export class WorldScene {
  public sky!: SkyAndLighting;
  public terrain!: PaintedTerrain;
  public water!: PaintedWaterSystem;
  public trees!: ForestTrees;
  public landmarks!: ForestLandmarks;
  public undergrowth!: ForestUndergrowth;
  public animals!: WoodlandAnimals;
  public particles!: LivingParticlesSystem;
  public vfx!: WorldVfxSystem;
  public hero!: HeroCharacter;
  public physics!: ForestPhysicsWorld;
  public harvesting!: HarvestingSystem;
  public buildings!: BuildingWorldManager;
  public missions!: MissionManager;
  public monsters!: MonsterManager;

  public allTrees: TreeCollider[] = [];
  public obstacles: CylinderObstacle[] = [];
  public smartSeats: SmartSeatAnchor[] = [];
  public readonly treeGrid = new SpatialHash2D<TreeCollider>(32);
  public readonly obstacleGrid = new SpatialHash2D<CylinderObstacle>(32);
  public readonly discoveredLandmarks = new Set<string>(['elder_tree']);

  private readonly _zeroVel = new THREE.Vector3();
  private readonly _nearShakeTrees: TreeCollider[] = [];

  public async build(
    scene: THREE.Scene,
    shared: SharedPainterlyUniforms,
    brushes: BrushTextureSet,
    isSoftwareGl: boolean,
    initialHeroPos: THREE.Vector3,
    initialYaw: number,
    initialHeroId: HeroId,
    onProgress: (p: LoadingProgress) => void,
    isDisposed: () => boolean
  ): Promise<boolean> {
    const yieldFrame = () => new Promise<void>((resolve) => window.setTimeout(resolve, 16));

    onProgress({ percent: 26, stage: 'Sculpting rolling valleys, footpaths & sunlit sky...' });
    await yieldFrame();
    if (isDisposed()) return false;
    this.sky = new SkyAndLighting(scene, shared, brushes, isSoftwareGl);
    this.terrain = new PaintedTerrain(scene, shared, brushes);
    this.water = new PaintedWaterSystem(scene, shared, brushes);

    onProgress({ percent: 46, stage: 'Growing seven woodland species & painted leaf canopies...' });
    await yieldFrame();
    if (isDisposed()) return false;
    this.trees = new ForestTrees(scene, shared, brushes);

    onProgress({ percent: 65, stage: 'Raising ancient monuments, meadows, wildflowers & wildlife...' });
    await yieldFrame();
    if (isDisposed()) return false;
    this.landmarks = new ForestLandmarks(scene, shared, brushes);
    this.undergrowth = new ForestUndergrowth(scene, shared, brushes);
    this.animals = new WoodlandAnimals(scene, shared, brushes);

    onProgress({ percent: 82, stage: 'Waking heroes, crafting stations & night guardians...' });
    await yieldFrame();
    if (isDisposed()) return false;

    this.allTrees = [...this.trees.colliders, this.landmarks.elderTreeCollider];
    this.smartSeats = PERF_FLAGS.feat_anim_smart_sitting
      ? [...this.landmarks.smartSeats, ...this.water.smartSeats]
      : [];
    this.obstacles = [
      ...this.allTrees.map((t) => ({ x: t.x, z: t.z, radius: t.radius })),
      ...this.landmarks.staticColliders.map((c) => ({ x: c.x, z: c.z, radius: c.radius })),
      ...this.undergrowth.rockColliders.map((r) => ({ x: r.x, z: r.z, radius: r.radius })),
    ];
    this.treeGrid.rebuild(this.allTrees);
    this.obstacleGrid.rebuild(this.obstacles);

    this.physics = new ForestPhysicsWorld(scene, shared, brushes);
    for (const c of this.allTrees) {
      this.physics.addStaticCylinder(c.x, c.y, c.z, c.radius, 8);
    }

    this.particles = new LivingParticlesSystem(scene, shared, brushes, this.allTrees);
    this.vfx = new WorldVfxSystem(scene, brushes, this.landmarks.campfirePositions);

    this.harvesting = new HarvestingSystem(
      scene,
      shared,
      brushes,
      this.trees,
      this.undergrowth,
      this.physics,
      this.vfx,
      this.allTrees
    );
    this.buildings = new BuildingWorldManager(scene, shared, brushes);
    this.missions = new MissionManager();
    this.monsters = new MonsterManager(scene, this.vfx);

    this.hero = new HeroCharacter(scene, initialHeroId);
    await this.hero.whenReady();
    this.hero.update(FIXED_DT, 0, initialHeroPos, initialYaw, createIdleAnimState(), 0, initialHeroPos.y, false);

    if (typeof document !== 'undefined') {
      document.body.dataset.heroActive = this.hero.displayedHeroId;
    }

    return true;
  }

  public setGrassDensity(preset: QualityPreset): void {
    if (!this.undergrowth) return;
    const ratio: Record<QualityPreset, number> = {
      low: 0.45,
      medium: 0.72,
      high: 1.0,
      ultra: 1.0,
    };
    this.undergrowth.setGrassDensity(ratio[preset]);
  }

  public setHeroModel(id: HeroId): void {
    this.hero?.setHeroModel(id, (activeId) => {
      if (typeof document !== 'undefined') {
        document.body.dataset.heroActive = activeId;
      }
    });
  }

  public syncSkyAndHero(
    timeOfDay: number,
    scene: THREE.Scene,
    shared: SharedPainterlyUniforms,
    cameraPos: THREE.Vector3,
    heroPos: THREE.Vector3
  ): void {
    this.sky.update(timeOfDay, cameraPos, heroPos, scene);
    shared.uHeroPos.value.copy(heroPos);
    if (PERF_FLAGS.opt_meshopt_foliage_lods) {
      this.trees.updateLOD(cameraPos);
    }
  }

  public updateSimulation(
    scene: THREE.Scene,
    shared: SharedPainterlyUniforms,
    wind: WindSystem,
    settings: GameSettings,
    params: WorldUpdateParams
  ): WorldUpdateResult {
    shared.uTime.value = params.simTime;
    wind.update(params.dt, params.windStrength);
    shared.uWindDir.value.copy(wind.direction);
    shared.uWindStrength.value = wind.currentStrength;
    shared.uHeroPos.value.copy(params.heroPos);
    if (shared.uShakeStrength.value > 0.001) {
      shared.uShakeStrength.value = Math.max(0, shared.uShakeStrength.value - params.dt * 1.15);
    }

    const timeOfDayDelta = params.autoDayCycle ? params.dt * params.dayCycleRate : 0;
    const anim = params.heroAnim ?? createIdleAnimState();
    const groundY = params.isPlaying ? getWalkableHeight(params.heroPos.x, params.heroPos.z) : params.heroPos.y;
    const footstepHit = this.hero.update(
      params.dt,
      params.simTime,
      params.heroPos,
      params.heroYaw,
      anim,
      shared.uNightFactor.value,
      groundY,
      params.inventory.hasCharm
    );

    if (!params.isPlaying) {
      this.sky.update(settings.timeOfDay, params.cameraPos, params.heroPos, scene);
    }
    if (PERF_FLAGS.opt_meshopt_foliage_lods) {
      this.trees.updateLOD(params.cameraPos);
    }

    this.water.update(params.simTime, params.cameraPos);
    const orbRes = this.landmarks.update(
      params.simTime,
      params.dt,
      wind.currentStrength,
      params.heroPos,
      params.cameraPos,
      shared.uNightFactor.value
    );
    this.buildings.updateNightLighting(params.simTime, shared.uNightFactor.value, params.heroPos);

    let newlyDiscoveredLandmarkName: string | null = null;
    if (params.isPlaying) {
      this.undergrowth.update(params.heroPos.x, params.heroPos.z, params.dayFloat);
      for (const lm of WORLD_LANDMARKS) {
        if (!this.discoveredLandmarks.has(lm.id) && Math.hypot(params.heroPos.x - lm.x, params.heroPos.z - lm.z) < lm.radius + 8) {
          this.discoveredLandmarks.add(lm.id);
          newlyDiscoveredLandmarkName = lm.name;
          this.vfx.spawnMagicBurst(lm.x, params.heroPos.y + 1.4, lm.z, 0xffe478, 26, 6.2);
        }
      }

      const buildingRecords = this.buildings.getPlacedRecords();
      this.harvesting.update(params.dt, params.heroPos, params.dayFloat, (kind, amount) => {
        params.onCollectPickup(kind, amount);
      });

      this.monsters.update(
        params.dt,
        params.timeOfDay,
        params.heroPos,
        params.heroDodging,
        this.obstacles,
        buildingRecords,
        this.missions.purifiedSanctuaries,
        {
          onHeroHit: params.onHeroHit,
          onDropLoot: (kind, amount, x, y, z) => this.harvesting.spawnDrop(kind, amount, x, y, z),
          onMissionKill: (missionId) => {
            const done = this.missions.onWaveMonsterDefeated(missionId, params.inventory, () => {
              this.landmarks.villageStructures.swapStructureKind('sunstone_temple', 'temple_s3');
            });
            if (done) {
              params.onMissionCompleteToast(`Mission Complete: ${done.title}!`);
            }
          },
          onMonsterAttackSound: params.onMonsterAttackSound,
        },
        this.obstacleGrid
      );
    }

    const horizSpeed = params.isPlaying ? Math.hypot(params.heroVel.x, params.heroVel.z) : 0;
    this.animals.update(params.dt, params.simTime, params.heroPos, horizSpeed);

    this.particles.update(
      params.dt,
      params.simTime,
      wind,
      params.heroPos,
      params.isPlaying ? params.heroVel : this._zeroVel,
      params.cameraPos,
      params.leafPhysics
    );
    this.vfx.update(
      params.dt,
      params.simTime,
      params.heroPos,
      params.isPlaying ? params.heroVel : this._zeroVel,
      params.heroYaw,
      Boolean(params.heroAnim?.isGliding),
      Boolean(params.inUpdraft),
      Boolean(params.heroAnim?.isSprinting)
    );

    return {
      timeOfDayDelta,
      footstepHit,
      newlyCollectedOrb: orbRes.newlyCollected,
      orbsCollected: orbRes.collectedCount,
      newlyDiscoveredLandmarkName,
    };
  }

  public syncObstacleRadiiForFelledTrees(): void {
    // Keep obstacle lookup radii synchronized after tree felling by rebuilding once on tree cut
    const baseTrees = this.allTrees.map((t) => ({ x: t.x, z: t.z, radius: t.radius }));
    const staticCols = this.landmarks.staticColliders.map((c) => ({ x: c.x, z: c.z, radius: c.radius }));
    const rocks = this.undergrowth.rockColliders.map((r) => ({ x: r.x, z: r.z, radius: r.radius }));
    const builtCols = this.buildings.placed.map((p) => ({ x: p.record.x, z: p.record.z, radius: p.record.colliderRadius }));
    this.obstacles = [...baseTrees, ...staticCols, ...rocks, ...builtCols];
    this.treeGrid.rebuild(this.allTrees);
    this.obstacleGrid.rebuild(this.obstacles);
  }

  public triggerTreeShake(shared: SharedPainterlyUniforms, tree: TreeCollider): void {
    tree.shakeCooldown = 2.0;
    shared.uShakePos.value.set(tree.x, tree.y, tree.z);
    shared.uShakeStrength.value = 1.0;
    this.particles.burstFromTree(tree);
    this.vfx.spawnMagicBurst(tree.x, tree.y + 1.5, tree.z, 0x9ef58c, 16, 4.5);
  }

  public findNearestShakeableTree(hx: number, hz: number): TreeCollider | null {
    let best: TreeCollider | null = null;
    let bestDistSq = 4.6 * 4.6;
    const candidates = PERF_FLAGS.opt_height_spatial_worker
      ? this.treeGrid.queryRadius(hx, hz, 6.0, this._nearShakeTrees)
      : this.allTrees;
    for (let i = 0; i < candidates.length; i++) {
      const tr = candidates[i];
      if (tr.felled) continue;
      const dx = tr.x - hx;
      const dz = tr.z - hz;
      const pad = tr.radius + 3.2;
      const dSq = dx * dx + dz * dz;
      if (dSq < pad * pad && dSq < bestDistSq) {
        bestDistSq = dSq;
        best = tr;
      }
    }
    return best;
  }

  public findNearestSmartSeat(hx: number, hz: number, maxDist = 2.8): SmartSeatAnchor | null {
    if (!PERF_FLAGS.feat_anim_smart_sitting) return null;
    let best: SmartSeatAnchor | null = null;
    let bestD = maxDist * maxDist;
    for (let i = 0; i < this.smartSeats.length; i++) {
      const s = this.smartSeats[i];
      const dSq = (s.x - hx) * (s.x - hx) + (s.z - hz) * (s.z - hz);
      if (dSq < bestD) {
        bestD = dSq;
        best = s;
      }
    }
    return best;
  }

  public getNearbyPrompt(hx: number, hz: number): string | null {
    const bldPrompt = this.buildings?.getPromptForHero(hx, hz);
    if (bldPrompt) return bldPrompt;

    const missPrompt = this.missions?.getPromptForHero(hx, hz);
    if (missPrompt) return missPrompt;

    const seat = this.findNearestSmartSeat(hx, hz);
    if (seat) {
      return `Press E to Sit · ${seat.label}`;
    }

    if (this.findNearestShakeableTree(hx, hz)) {
      return 'Left-Click / F Chop Tree · E Shake Leaves';
    }
    for (const lm of WORLD_LANDMARKS) {
      if (Math.hypot(hx - lm.x, hz - lm.z) < lm.radius + 5) {
        return lm.name;
      }
    }
    for (const st of VILLAGE_STRUCTURE_SITES) {
      if (Math.hypot(hx - st.x, hz - st.z) < st.colliderRadius + 5.5) {
        return st.name;
      }
    }
    return null;
  }

  public dispose(): void {
    this.sky?.dispose();
    this.terrain?.dispose();
    this.water?.dispose();
    this.trees?.dispose();
    this.landmarks?.dispose();
    this.undergrowth?.dispose();
    this.animals?.dispose();
    this.particles?.dispose();
    this.vfx?.dispose();
    this.harvesting?.dispose();
    this.buildings?.dispose();
    this.monsters?.dispose();
    this.hero?.dispose();
    this.physics?.dispose();
  }
}
