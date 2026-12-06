import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { SurvivalInventory } from '../core/inventory';
import { BlueprintKind, StashedBuildingHud } from '../core/types';
import { CylinderObstacle } from '../physics/controller';
import { SpatialHash2D } from '../utils/spatialGrid';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { createConfiguredGltfLoader, loadSharedGltf } from '../utils/gltfLoader';
import {
  BLUEPRINT_CATALOG,
  PlacedStructureRecord,
  createSnapSocketsForKind,
  validateBuildingPlacement,
} from './buildingCatalog';
import { DisposableBag } from './sharedMesh';
import { tuneStructureMaterials } from './villageStructures';

interface LoadedStructureInstance {
  record: PlacedStructureRecord;
  mount: THREE.Group;
  light: THREE.PointLight | null;
  lightSpec: { y: number; baseIntensity: number; distance: number } | null;
  flameMesh: THREE.Mesh | null;
}

const MAX_BUILDING_POINT_LIGHTS = 4;

const STRUCTURE_ASSET_PATHS: Record<string, string> = {
  cottage_1: '/models/structures/cottage_s1.glb',
  cottage_2: '/models/structures/cottage_s2.glb',
  cottage_3: '/models/structures/cottage_s3.glb',
  watchtower_1: '/models/structures/watchtower_s1.glb',
  watchtower_2: '/models/structures/watchtower_s2.glb',
  watchtower_3: '/models/structures/watchtower_s3.glb',
  smithy_1: '/models/structures/smithy_s1.glb',
  smithy_2: '/models/structures/smithy_s2.glb',
  smithy_3: '/models/structures/smithy_s3.glb',
  campfire_1: '/models/structures/campfire_lit.glb',
  fence_1: '/models/structures/fence.glb',
  chest_1: '/models/structures/chest.glb',
};

export const VILLAGE_WELL_SANCTUARY = { x: -16, z: 28, radius: 8.5 };

export class BuildingWorldManager {
  public readonly group = new THREE.Group();
  public readonly placed: LoadedStructureInstance[] = [];
  public readonly campfirePositions: THREE.Vector3[] = [];

  private readonly bag = new DisposableBag();
  private readonly templates = new Map<string, THREE.Object3D>();
  private readonly pendingLoads = new Map<string, Promise<void>>();
  private disposed = false;
  private readonly ghostGroup = new THREE.Group();
  private readonly ghostValidMat: THREE.MeshBasicMaterial;
  private readonly ghostInvalidMat: THREE.MeshBasicMaterial;
  private readonly stakeMat: THREE.ShaderMaterial;
  private readonly glassMat: THREE.MeshStandardMaterial;

  private ghostCurrentKind: BlueprintKind | null = null;
  private ghostVisualMesh: THREE.Object3D | null = null;
  public ghostYawOffset = 0;
  public ghostLastValid = false;
  public ghostLastReason: string | null = null;
  public ghostLastX = 0;
  public ghostLastY = 0;
  public ghostLastZ = 0;
  public ghostLastYaw = 0;
  private ghostSnappedOwner?: string;
  private nextBuildingId = 1;
  private readonly placedRecordsCache: PlacedStructureRecord[] = [];
  private readonly shared: SharedPainterlyUniforms;
  private readonly brushes: BrushTextureSet;
  private readonly pooledLights: THREE.PointLight[] = [];

  constructor(scene: THREE.Scene, shared: SharedPainterlyUniforms, brushes: BrushTextureSet) {
    this.shared = shared;
    this.brushes = brushes;
    this.ghostValidMat = this.bag.add(
      new THREE.MeshBasicMaterial({ color: 0x5df28f, transparent: true, opacity: 0.42, depthWrite: false })
    );
    this.ghostInvalidMat = this.bag.add(
      new THREE.MeshBasicMaterial({ color: 0xf25d6b, transparent: true, opacity: 0.24, depthWrite: false })
    );
    this.stakeMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x7a4e2e,
        accentColor: 0xa67346,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.0,
      })
    );
    this.glassMat = this.bag.add(
      new THREE.MeshStandardMaterial({
        color: 0xffe48a,
        emissive: 0xffb347,
        emissiveIntensity: 1.4,
        roughness: 0.35,
      })
    );

    this.ghostGroup.visible = false;
    this.group.add(this.ghostGroup);
    if (PERF_FLAGS.opt_dirty_uploads_anim_warmup) {
      for (let i = 0; i < MAX_BUILDING_POINT_LIGHTS; i++) {
        const pl = new THREE.PointLight(0xffbe5c, 0, 14, 1.6);
        pl.position.set(0, -500, 0);
        this.pooledLights.push(pl);
        this.group.add(pl);
      }
    }
    scene.add(this.group);

    if (typeof window !== 'undefined') {
      void this.preloadAssets();
    }
  }

  private loadTemplateKey(loader: ReturnType<typeof createConfiguredGltfLoader>, key: string, url: string): Promise<void> {
    if (this.templates.has(key)) return Promise.resolve();
    const existing = this.pendingLoads.get(key);
    if (existing) return existing;

    const p = (PERF_FLAGS.opt_ktx2_asset_cache ? loadSharedGltf(url, loader) : loader.loadAsync(url))
      .then((gltf) => {
        if (this.disposed) return;
        const root = gltf.scene;
        const [kindStr, stageStr] = key.split('_');
        const kind = kindStr as BlueprintKind;
        const stage = Number(stageStr);
        const def = BLUEPRINT_CATALOG[kind];
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const scale = def.targetSize / Math.max(0.001, size[def.sizeAxis]);
        const holder = new THREE.Group();
        holder.scale.setScalar(scale);
        holder.position.set(-center.x * scale, -box.min.y * scale - 0.08, -center.z * scale);
        holder.add(root);
        tuneStructureMaterials(holder, this.shared, this.brushes, this.bag, []);
        this.templates.set(key, holder);

        // If any placed structure was upgraded to this stage before the lazy GLB finished, upgrade its visual immediately.
        for (const entry of this.placed) {
          if (entry.record.kind === kind && entry.record.stage === stage) {
            for (let i = entry.mount.children.length - 1; i >= 0; i--) {
              const ch = entry.mount.children[i];
              if (ch !== entry.light) entry.mount.remove(ch);
            }
            const nextVis = this.createVisualForStage(kind, stage);
            entry.mount.add(nextVis.visual);
            entry.flameMesh = nextVis.flameMesh;
          }
        }
        if (this.ghostGroup.visible && this.ghostCurrentKind === kind) {
          this.ghostCurrentKind = null;
        }
      })
      .catch((err) => {
        console.warn(`Failed loading building ${key}:`, err);
      })
      .finally(() => {
        this.pendingLoads.delete(key);
      });
    this.pendingLoads.set(key, p);
    return p;
  }

  private async preloadAssets(): Promise<void> {
    const loader = createConfiguredGltfLoader();
    const entries = Object.entries(STRUCTURE_ASSET_PATHS).filter(([key]) =>
      !PERF_FLAGS.opt_ktx2_asset_cache || key.endsWith('_1')
    );
    await Promise.all(entries.map(([key, url]) => this.loadTemplateKey(loader, key, url)));
  }

  private preloadKindUpgrades(kind: BlueprintKind): void {
    if (!PERF_FLAGS.opt_ktx2_asset_cache) return;
    const loader = createConfiguredGltfLoader();
    for (const s of [2, 3]) {
      const key = `${kind}_${s}`;
      const url = STRUCTURE_ASSET_PATHS[key];
      if (url && !this.templates.has(key)) {
        void this.loadTemplateKey(loader, key, url);
      }
    }
  }

  private createVisualForStage(kind: BlueprintKind, stage: number): { visual: THREE.Object3D; flameMesh: THREE.Mesh | null } {
    if (kind === 'lantern') {
      const grp = new THREE.Group();
      const postGeo = this.bag.add(new THREE.BoxGeometry(0.24, 2.75, 0.24));
      const post = new THREE.Mesh(postGeo, this.stakeMat);
      post.position.y = 1.375;
      post.castShadow = true;
      const armGeo = this.bag.add(new THREE.BoxGeometry(0.85, 0.16, 0.16));
      const arm = new THREE.Mesh(armGeo, this.stakeMat);
      arm.position.set(0.32, 2.65, 0);
      const lampGeo = this.bag.add(new THREE.OctahedronGeometry(0.26, 0));
      const lamp = new THREE.Mesh(lampGeo, this.glassMat);
      lamp.position.set(0.66, 2.38, 0);
      grp.add(post, arm, lamp);
      return { visual: grp, flameMesh: lamp };
    }

    if (stage === 0) {
      const def = BLUEPRINT_CATALOG[kind];
      const grp = new THREE.Group();
      const r = def.colliderRadius;
      const stakeGeo = this.bag.add(new THREE.CylinderGeometry(0.11, 0.13, 1.4, 6));
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
        const stake = new THREE.Mesh(stakeGeo, this.stakeMat);
        stake.position.set(Math.cos(ang) * r * 0.82, 0.7, Math.sin(ang) * r * 0.82);
        stake.castShadow = true;
        grp.add(stake);
      }
      const beamGeo = this.bag.add(new THREE.BoxGeometry(r * 1.45, 0.14, 0.14));
      const b1 = new THREE.Mesh(beamGeo, this.stakeMat);
      b1.position.set(0, 0.2, r * 0.65);
      const b2 = new THREE.Mesh(beamGeo, this.stakeMat);
      b2.position.set(0, 0.2, -r * 0.65);
      grp.add(b1, b2);
      return { visual: grp, flameMesh: null };
    }

    const key = `${kind}_${stage}`;
    const tpl = this.templates.get(key) ?? this.templates.get(`${kind}_1`);
    if (tpl) {
      return { visual: tpl.clone(true), flameMesh: null };
    }

    const fallbackGeo = this.bag.add(new THREE.BoxGeometry(2.6, 2.2, 2.6));
    const fallback = new THREE.Mesh(fallbackGeo, this.stakeMat);
    fallback.position.y = 1.1;
    return { visual: fallback, flameMesh: null };
  }

  public getPlacedRecords(): readonly PlacedStructureRecord[] {
    if (this.placedRecordsCache.length !== this.placed.length) {
      this.placedRecordsCache.length = 0;
      for (let i = 0; i < this.placed.length; i++) {
        this.placedRecordsCache.push(this.placed[i].record);
      }
    }
    return this.placedRecordsCache;
  }

  public updateGhostPreview(
    active: boolean,
    kind: BlueprintKind,
    heroPos: THREE.Vector3,
    heroYaw: number,
    obstacles: readonly CylinderObstacle[],
    obstacleGrid?: SpatialHash2D<CylinderObstacle>
  ): void {
    this.ghostGroup.visible = active;
    if (!active) return;

    if (this.ghostCurrentKind !== kind || !this.ghostVisualMesh) {
      this.ghostGroup.clear();
      this.ghostCurrentKind = kind;
      const previewStage = BLUEPRINT_CATALOG[kind].maxStage === 1 ? 1 : 2;
      if (previewStage > 1) {
        this.preloadKindUpgrades(kind);
      }
      const built = this.createVisualForStage(kind, previewStage);
      built.visual.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.material = this.ghostValidMat;
          m.castShadow = false;
          m.receiveShadow = false;
        }
      });
      this.ghostVisualMesh = built.visual;
      this.ghostGroup.add(built.visual);
    }

    const dist = kind === 'fence' || kind === 'lantern' || kind === 'chest' || kind === 'campfire' ? 3.2 : 5.6;
    const rawX = heroPos.x - Math.sin(heroYaw) * dist;
    const rawZ = heroPos.z - Math.cos(heroYaw) * dist;
    const rawYaw = heroYaw + Math.PI + this.ghostYawOffset;

    const existingRecords = this.getPlacedRecords();
    const check = validateBuildingPlacement(kind, rawX, rawZ, rawYaw, existingRecords, obstacles, obstacleGrid);

    this.ghostLastValid = check.valid;
    this.ghostLastReason = check.reason;
    this.ghostLastX = check.x;
    this.ghostLastY = check.y;
    this.ghostLastZ = check.z;
    this.ghostLastYaw = check.yaw;
    this.ghostSnappedOwner = check.snappedSocketOwnerId;

    this.ghostGroup.position.set(check.x, check.y, check.z);
    this.ghostGroup.rotation.y = check.yaw;

    const mat = check.valid ? this.ghostValidMat : this.ghostInvalidMat;
    this.ghostVisualMesh.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.material = mat;
    });
  }

  public placeActiveGhost(
    kind: BlueprintKind,
    inventory: SurvivalInventory,
    obstacles: CylinderObstacle[],
    obstacleGrid?: SpatialHash2D<CylinderObstacle>
  ): { ok: boolean; message: string } {
    if (!this.ghostLastValid) {
      return { ok: false, message: this.ghostLastReason ?? 'Cannot place here.' };
    }
    const def = BLUEPRINT_CATALOG[kind];
    const initialCost = def.stageCosts[0];
    if (!inventory.spend(initialCost)) {
      return { ok: false, message: `Need ${this.formatCost(initialCost)} to place ${def.name}.` };
    }

    const initialStage = def.maxStage === 1 ? 1 : 0;
    const sanctuaryRadius = def.sanctuaryByStage[initialStage] ?? 0;
    const id = `bld_${this.nextBuildingId++}`;
    const record: PlacedStructureRecord = {
      id,
      kind,
      name: def.name,
      x: this.ghostLastX,
      y: this.ghostLastY,
      z: this.ghostLastZ,
      yaw: this.ghostLastYaw,
      stage: initialStage,
      maxStage: def.maxStage,
      colliderRadius: def.colliderRadius,
      sanctuaryRadius,
      snapSockets: createSnapSocketsForKind(kind, def.colliderRadius),
    };

    if (this.ghostSnappedOwner) {
      const owner = this.placed.find((p) => p.record.id === this.ghostSnappedOwner);
      const freeSock = owner?.record.snapSockets.find((s) => !s.occupiedById);
      if (freeSock) freeSock.occupiedById = id;
    }

    const mount = new THREE.Group();
    mount.position.set(record.x, record.y, record.z);
    mount.rotation.y = record.yaw;
    const built = this.createVisualForStage(kind, initialStage);
    this.preloadKindUpgrades(kind);
    mount.add(built.visual);

    let light: THREE.PointLight | null = null;
    let lightSpec: LoadedStructureInstance['lightSpec'] = null;
    if (sanctuaryRadius > 0 || kind === 'campfire' || kind === 'lantern') {
      const ly = kind === 'lantern' ? 2.4 : 1.8;
      const baseIntensity = initialStage >= 1 ? 2.4 : 0.8;
      const distance = Math.max(8, sanctuaryRadius * 1.4);
      if (PERF_FLAGS.opt_dirty_uploads_anim_warmup) {
        lightSpec = { y: ly, baseIntensity, distance };
      } else {
        light = new THREE.PointLight(0xffbe5c, baseIntensity, distance, 1.6);
        light.position.set(0, ly, 0);
        mount.add(light);
      }
    }
    if (kind === 'campfire') {
      this.campfirePositions.push(new THREE.Vector3(record.x, record.y + 0.35, record.z));
    }

    this.group.add(mount);
    this.placed.push({ record, mount, light, lightSpec, flameMesh: built.flameMesh });
    this.placedRecordsCache.push(record);
    const addedObs = { x: record.x, z: record.z, radius: record.colliderRadius };
    obstacles.push(addedObs);
    obstacleGrid?.insert(addedObs);

    return {
      ok: true,
      message:
        record.stage < record.maxStage
          ? `Placed ${def.name} plot! Press E beside it to build Stage 1/${record.maxStage}.`
          : `Built ${def.name}!`,
    };
  }

  public findNearestUpgradeable(hx: number, hz: number): PlacedStructureRecord | null {
    let best: PlacedStructureRecord | null = null;
    let bestD = Infinity;
    for (const item of this.placed) {
      const r = item.record;
      if (r.stage >= r.maxStage) continue;
      const d = Math.hypot(hx - r.x, hz - r.z);
      if (d < r.colliderRadius + 3.2 && d < bestD) {
        bestD = d;
        best = r;
      }
    }
    return best;
  }

  public upgradeNearestPlot(
    hx: number,
    hz: number,
    inventory: SurvivalInventory
  ): { ok: boolean; completedStage: number; record?: PlacedStructureRecord; message: string } {
    const target = this.findNearestUpgradeable(hx, hz);
    if (!target) return { ok: false, completedStage: 0, message: 'No upgradable plot nearby.' };

    const def = BLUEPRINT_CATALOG[target.kind];
    const nextStage = target.stage + 1;
    const cost = def.stageCosts[nextStage];
    if (!cost) return { ok: false, completedStage: target.stage, message: 'Already max stage.' };
    if (!inventory.spend(cost)) {
      return {
        ok: false,
        completedStage: target.stage,
        message: `Need ${this.formatCost(cost)} for ${target.name} Stage ${nextStage}/${target.maxStage}.`,
      };
    }

    target.stage = nextStage;
    target.sanctuaryRadius = def.sanctuaryByStage[nextStage] ?? target.sanctuaryRadius;

    const entry = this.placed.find((p) => p.record.id === target.id);
    if (entry) {
      for (let i = entry.mount.children.length - 1; i >= 0; i--) {
        const ch = entry.mount.children[i];
        if (ch !== entry.light) entry.mount.remove(ch);
      }
      const nextVis = this.createVisualForStage(target.kind, nextStage);
      entry.mount.add(nextVis.visual);
      entry.flameMesh = nextVis.flameMesh;
      if (entry.light) {
        entry.light.intensity = 1.6 + nextStage * 0.9;
        entry.light.distance = Math.max(10, target.sanctuaryRadius * 1.45);
      }
      if (entry.lightSpec) {
        entry.lightSpec.baseIntensity = 1.6 + nextStage * 0.9;
        entry.lightSpec.distance = Math.max(10, target.sanctuaryRadius * 1.45);
      }
      if (target.stage === target.maxStage && target.kind === 'cottage') {
        this.campfirePositions.push(new THREE.Vector3(target.x, target.y + 3.5, target.z));
      }
    }

    return {
      ok: true,
      completedStage: nextStage,
      record: target,
      message:
        nextStage === target.maxStage
          ? `${target.name} Complete! (${target.sanctuaryRadius}m Safe Sanctuary)`
          : `${target.name} upgraded to Stage ${nextStage}/${target.maxStage}!`,
    };
  }

  public isPointInSanctuary(x: number, z: number, purifiedZones: ReadonlyArray<{ x: number; z: number; radius: number }>): boolean {
    if (Math.hypot(x - VILLAGE_WELL_SANCTUARY.x, z - VILLAGE_WELL_SANCTUARY.z) <= VILLAGE_WELL_SANCTUARY.radius) {
      return true;
    }
    for (let i = 0; i < this.placed.length; i++) {
      const r = this.placed[i].record;
      if (r.sanctuaryRadius > 0 && Math.hypot(x - r.x, z - r.z) <= r.sanctuaryRadius) {
        return true;
      }
    }
    for (let i = 0; i < purifiedZones.length; i++) {
      const pz = purifiedZones[i];
      if (Math.hypot(x - pz.x, z - pz.z) <= pz.radius) {
        return true;
      }
    }
    return false;
  }

  public getNearestStation(hx: number, hz: number): 'chest' | 'smithy' | 'hearth' | null {
    let bestType: 'chest' | 'smithy' | 'hearth' | null = null;
    let bestDist = Infinity;
    for (const item of this.placed) {
      const r = item.record;
      const d = Math.hypot(hx - r.x, hz - r.z);
      if (r.kind === 'chest' && d < r.colliderRadius + 3.0 && d < bestDist) {
        bestDist = d;
        bestType = 'chest';
      } else if (r.kind === 'smithy' && r.stage >= r.maxStage && d < r.colliderRadius + 3.6 && d < bestDist) {
        bestDist = d;
        bestType = 'smithy';
      } else if (
        ((r.kind === 'cottage' && r.stage >= r.maxStage) || r.kind === 'campfire') &&
        d < Math.max(4.8, r.colliderRadius + 2.8) &&
        d < bestDist
      ) {
        bestDist = d;
        bestType = 'hearth';
      }
    }
    return bestType;
  }

  public getLatestHomeSpawn(): { x: number; z: number } {
    for (let i = this.placed.length - 1; i >= 0; i--) {
      const r = this.placed[i].record;
      if (r.kind === 'cottage' && r.stage >= r.maxStage) {
        return { x: r.x + r.colliderRadius + 1.4, z: r.z + 1.2 };
      }
    }
    return { x: 0, z: 26 };
  }

  public getHudSummaries(): StashedBuildingHud[] {
    return this.placed.map(({ record: r }) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      stage: r.stage,
      maxStage: r.maxStage,
      x: r.x,
      z: r.z,
      sanctuaryRadius: r.sanctuaryRadius,
    }));
  }

  public getPromptForHero(hx: number, hz: number): string | null {
    const upg = this.findNearestUpgradeable(hx, hz);
    if (upg) {
      const cost = BLUEPRINT_CATALOG[upg.kind].stageCosts[upg.stage + 1];
      return `Press E to build ${upg.name} (${upg.stage + 1}/${upg.maxStage}: ${this.formatCost(cost ?? {})})`;
    }
    const station = this.getNearestStation(hx, hz);
    if (station === 'chest') return 'Press E / B to open Oak Storage Chest';
    if (station === 'smithy') return 'Press E / B to Forge Weapons & Armor · R Rest';
    if (station === 'hearth') return 'Safe Sanctuary · Press R to Rest until Dawn/Dusk & Heal';
    return null;
  }

  public updateNightLighting(time: number, nightFactor: number, heroPos?: THREE.Vector3): void {
    if (PERF_FLAGS.opt_dirty_uploads_anim_warmup && this.pooledLights.length > 0) {
      const refX = heroPos?.x ?? 0;
      const refZ = heroPos?.z ?? 0;
      const candidates: Array<{ idx: number; dSq: number; p: LoadedStructureInstance }> = [];
      for (let i = 0; i < this.placed.length; i++) {
        const p = this.placed[i];
        if (p.lightSpec) {
          const dx = p.record.x - refX;
          const dz = p.record.z - refZ;
          candidates.push({ idx: i, dSq: dx * dx + dz * dz, p });
        }
      }
      candidates.sort((a, b) => a.dSq - b.dSq);
      for (let slot = 0; slot < this.pooledLights.length; slot++) {
        const pl = this.pooledLights[slot];
        if (slot < candidates.length && candidates[slot].dSq < 65 * 65) {
          const c = candidates[slot];
          const spec = c.p.lightSpec!;
          const flicker = 0.92 + Math.sin(time * 8.4 + c.idx) * 0.08;
          pl.position.set(c.p.record.x, c.p.record.y + spec.y, c.p.record.z);
          pl.distance = spec.distance;
          pl.intensity = (0.8 + nightFactor * 2.8) * flicker;
        } else {
          pl.intensity = 0;
        }
      }
      return;
    }

    for (let i = 0; i < this.placed.length; i++) {
      const p = this.placed[i];
      if (p.light) {
        const flicker = 0.92 + Math.sin(time * 8.4 + i) * 0.08;
        p.light.intensity = (0.8 + nightFactor * 2.8) * flicker;
      }
    }
  }

  public formatCost(cost: Record<string, number | undefined>): string {
    return Object.entries(cost)
      .filter(([, v]) => (v ?? 0) > 0)
      .map(([k, v]) => `${v} ${k[0].toUpperCase()}${k.slice(1)}`)
      .join(' · ');
  }

  public dispose(): void {
    this.disposed = true;
    this.pendingLoads.clear();
    this.bag.dispose();
  }
}
