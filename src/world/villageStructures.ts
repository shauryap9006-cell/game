import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { createConfiguredGltfLoader, loadSharedGltf } from '../utils/gltfLoader';
import { getTerrainHeight } from '../utils/noise';
import { StaticCylinderCollider } from './landmarks';
import { DisposableBag } from './sharedMesh';

export type VillageStructureKind =
  | 'inn'
  | 'smithy'
  | 'tower'
  | 'gazebo'
  | 'well'
  | 'shrine'
  | 'temple_s1'
  | 'temple_s3'
  | 'castle_keep'
  | 'crypt_shrine';

export interface VillageStructureSpec {
  id: string;
  kind: VillageStructureKind;
  name: string;
  x: number;
  z: number;
  targetSize: number;
  sizeAxis: 'x' | 'y' | 'z';
  targetYawFacing: [number, number];
  colliderRadius: number;
  colliderHeight: number;
  treeClearRadius: number;
  floorClearRadius: number;
  lanternOffset?: [number, number, number];
  lanternScale?: number;
}

/**
 * Curated open-meadow & trailside positions for the online CC0 village structures.
 * Exported as a single source of truth for Landmarks, Trees clearings, and Undergrowth masks.
 */
export const VILLAGE_STRUCTURE_SITES: readonly VillageStructureSpec[] = [
  {
    id: 'village_inn',
    kind: 'inn',
    name: 'Meadowbrook Inn',
    x: -26,
    z: 20,
    targetSize: 10.6,
    sizeAxis: 'x',
    targetYawFacing: [-16, 28],
    colliderRadius: 4.5,
    colliderHeight: 8.5,
    treeClearRadius: 11.5,
    floorClearRadius: 4.7,
    lanternOffset: [0, 3.3, 4.4],
    lanternScale: 1.5,
  },
  {
    id: 'village_well',
    kind: 'well',
    name: 'Sunlit Wishing Well',
    x: -16,
    z: 28,
    targetSize: 3.35,
    sizeAxis: 'y',
    targetYawFacing: [0, 26],
    colliderRadius: 1.25,
    colliderHeight: 3.3,
    treeClearRadius: 5.5,
    floorClearRadius: 1.4,
    lanternOffset: [0, 2.2, 0],
    lanternScale: 0.9,
  },
  {
    id: 'village_smithy',
    kind: 'smithy',
    name: 'Amberleaf Smithy',
    x: 20,
    z: 42,
    targetSize: 7.4,
    sizeAxis: 'y',
    targetYawFacing: [2, 34],
    colliderRadius: 3.6,
    colliderHeight: 7.2,
    treeClearRadius: 10.0,
    floorClearRadius: 3.9,
    lanternOffset: [1.8, 2.5, 2.2],
    lanternScale: 1.35,
  },
  {
    id: 'meadow_gazebo',
    kind: 'gazebo',
    name: 'Creekside Gazebo',
    x: 18,
    z: 8,
    targetSize: 5.4,
    sizeAxis: 'x',
    targetYawFacing: [28, 6],
    colliderRadius: 2.3,
    colliderHeight: 4.8,
    treeClearRadius: 8.0,
    floorClearRadius: 2.6,
    lanternOffset: [0, 3.0, 0],
    lanternScale: 1.35,
  },
  {
    id: 'emerald_tower',
    kind: 'tower',
    name: 'Emerald Lookout Tower',
    x: 26,
    z: -62,
    targetSize: 13.0,
    sizeAxis: 'y',
    targetYawFacing: [4, -52],
    colliderRadius: 2.8,
    colliderHeight: 12.8,
    treeClearRadius: 9.5,
    floorClearRadius: 2.9,
    lanternOffset: [0, 2.9, 2.3],
    lanternScale: 1.25,
  },
  {
    id: 'sakura_trail_shrine',
    kind: 'shrine',
    name: 'Wayside Candle Shrine',
    x: 107,
    z: 81,
    targetSize: 2.35,
    sizeAxis: 'y',
    targetYawFacing: [112, 84],
    colliderRadius: 0.85,
    colliderHeight: 2.3,
    treeClearRadius: 4.5,
    floorClearRadius: 1.0,
    lanternOffset: [0, 1.85, 0],
    lanternScale: 1.15,
  },
  {
    id: 'lavender_trail_shrine',
    kind: 'shrine',
    name: 'Wayside Candle Shrine',
    x: -91,
    z: 95,
    targetSize: 2.35,
    sizeAxis: 'y',
    targetYawFacing: [-96, 98],
    colliderRadius: 0.85,
    colliderHeight: 2.3,
    treeClearRadius: 4.5,
    floorClearRadius: 1.0,
    lanternOffset: [0, 1.85, 0],
    lanternScale: 1.15,
  },
  {
    id: 'highland_trail_shrine',
    kind: 'shrine',
    name: 'Wayside Candle Shrine',
    x: 13,
    z: -118,
    targetSize: 2.35,
    sizeAxis: 'y',
    targetYawFacing: [8, -120],
    colliderRadius: 0.85,
    colliderHeight: 2.3,
    treeClearRadius: 4.5,
    floorClearRadius: 1.0,
    lanternOffset: [0, 1.85, 0],
    lanternScale: 1.15,
  },
];

const MODEL_URLS: Record<VillageStructureKind, string> = {
  inn: '/models/structures/inn.glb',
  smithy: '/models/structures/smithy.glb',
  tower: '/models/structures/tower.glb',
  gazebo: '/models/structures/gazebo.glb',
  well: '/models/structures/well.glb',
  shrine: '/models/structures/shrine.glb',
  temple_s1: '/models/structures/temple_s1.glb',
  temple_s3: '/models/structures/temple_s3.glb',
  castle_keep: '/models/structures/castle_keep.glb',
  crypt_shrine: '/models/structures/crypt_shrine.glb',
};

// Local +Z faces door/front in standard Blender Y-up GLB exports of these Quaternius buildings
const KIND_YAW_OFFSET: Record<VillageStructureKind, number> = {
  inn: 0,
  smithy: 0,
  tower: 0,
  gazebo: 0,
  well: 0,
  shrine: 0,
  temple_s1: 0,
  temple_s3: 0,
  castle_keep: 0,
  crypt_shrine: 0,
};

export const MONUMENT_STRUCTURE_SITES: readonly VillageStructureSpec[] = [
  {
    id: 'sunstone_temple',
    kind: 'temple_s1',
    name: 'Sunstone Temple Ruin',
    x: 118,
    z: -68,
    targetSize: 10.2,
    sizeAxis: 'x',
    targetYawFacing: [40, -18],
    colliderRadius: 4.4,
    colliderHeight: 8.0,
    treeClearRadius: 12.0,
    floorClearRadius: 5.0,
    lanternOffset: [0, 3.8, 4.0],
    lanternScale: 1.6,
  },
  {
    id: 'ironcrest_bastion',
    kind: 'castle_keep',
    name: 'Ironcrest Castle Bastion',
    x: -128,
    z: -110,
    targetSize: 12.4,
    sizeAxis: 'x',
    targetYawFacing: [-46, -64],
    colliderRadius: 5.2,
    colliderHeight: 11.0,
    treeClearRadius: 16.0,
    floorClearRadius: 6.0,
    lanternOffset: [0, 4.2, 4.8],
    lanternScale: 1.75,
  },
  {
    id: 'mossgate_crypt',
    kind: 'crypt_shrine',
    name: 'Mossgate Crypt Shrine',
    x: 96,
    z: 158,
    targetSize: 9.0,
    sizeAxis: 'x',
    targetYawFacing: [20, 42],
    colliderRadius: 3.8,
    colliderHeight: 7.5,
    treeClearRadius: 11.5,
    floorClearRadius: 4.5,
    lanternOffset: [0, 3.2, 3.6],
    lanternScale: 1.5,
  },
];

function liftLinearToPainterlyHex(col: THREE.Color): { baseHex: number; accentHex: number } {
  const r = THREE.MathUtils.clamp(Math.pow(Math.max(0.001, col.r), 0.56) * 1.12, 0.06, 0.96);
  const g = THREE.MathUtils.clamp(Math.pow(Math.max(0.001, col.g), 0.56) * 1.12, 0.06, 0.96);
  const b = THREE.MathUtils.clamp(Math.pow(Math.max(0.001, col.b), 0.56) * 1.12, 0.06, 0.96);
  const lifted = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
  const accent = lifted.clone().offsetHSL(0.015, -0.04, 0.10);
  return { baseHex: lifted.getHex(), accentHex: accent.getHex() };
}

export function tuneStructureMaterials(
  root: THREE.Object3D,
  shared: SharedPainterlyUniforms,
  brushes: BrushTextureSet,
  bag: DisposableBag,
  nightMats: Array<{ mat: THREE.MeshStandardMaterial; baseEmissive: number; nightBoost: number; siteId?: string }>,
  siteId?: string
): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (mesh.geometry && !mesh.geometry.userData?.sharedCached) bag.add(mesh.geometry);

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const clonedMats: THREE.Material[] = [];
    for (const orig of mats) {
      if (!orig) continue;
      if (orig instanceof THREE.MeshStandardMaterial && !orig.map) {
        const { baseHex, accentHex } = liftLinearToPainterlyHex(orig.color);
        const isWarmLight = /window|glass|candle|flame/i.test(orig.name);
        const pMat = createPainterlySurfaceMaterial(shared, {
          baseColor: isWarmLight ? 0xffe49e : baseHex,
          accentColor: isWarmLight ? 0xffffff : accentHex,
          emissiveColor: isWarmLight ? (/candle|flame/i.test(orig.name) ? 0xffb845 : 0xffd27a) : 0x000000,
          emissiveStrength: isWarmLight ? 0.52 : 0.0,
          nightEmissiveBoost: isWarmLight ? 2.4 : 0.0,
          brushMap: brushes.impastoMap,
          brushScale: 0.72,
          strokeContrast: 0.34,
          rimStrength: 0.36,
        });
        bag.add(pMat);
        clonedMats.push(pMat);
        continue;
      }

      const mat = orig.clone();
      bag.add(mat);
      if (mat instanceof THREE.MeshStandardMaterial) {
        mat.color.setRGB(1.18, 1.18, 1.18);
        mat.metalness = Math.min(mat.metalness, 0.05);
        mat.roughness = Math.max(mat.roughness, 0.84);
        mat.envMapIntensity = 0.78;
        mat.emissive.setHex(0xfff4d8);
        mat.emissiveIntensity = 0.08;
        if (/window|glass|candle|flame/i.test(mat.name)) {
          mat.emissive.setHex(0xffb845);
          const baseEmissive = 0.85;
          mat.emissiveIntensity = baseEmissive + shared.uNightFactor.value * 1.4;
          nightMats.push({ mat, baseEmissive, nightBoost: 1.5, siteId });
        }
        mat.needsUpdate = true;
      }
      clonedMats.push(mat);
    }
    if (Array.isArray(mesh.material)) {
      mesh.material = clonedMats;
    } else if (clonedMats[0]) {
      mesh.material = clonedMats[0];
    }
  });
}

export class VillageStructuresManager {
  private readonly nightEmissiveMats: Array<{
    mat: THREE.MeshStandardMaterial;
    baseEmissive: number;
    nightBoost: number;
    siteId?: string;
  }> = [];
  private readonly structureMounts = new Map<string, THREE.Group>();
  private readonly modelCache = new Map<VillageStructureKind, THREE.Object3D>();
  private readonly pendingModelLoads = new Map<VillageStructureKind, Promise<void>>();
  private readonly pendingSwaps = new Map<string, VillageStructureKind>();
  private disposed = false;
  private sharedRef?: SharedPainterlyUniforms;
  private brushesRef?: BrushTextureSet;
  private bagRef?: DisposableBag;

  constructor(
    group: THREE.Group,
    staticColliders: StaticCylinderCollider[],
    shared: SharedPainterlyUniforms,
    brushes: BrushTextureSet,
    bag: DisposableBag,
    addHalo: (parent: THREE.Object3D, x: number, y: number, z: number, scale: number) => void
  ) {
    this.sharedRef = shared;
    this.brushesRef = brushes;
    this.bagRef = bag;
    const allSites = [...VILLAGE_STRUCTURE_SITES, ...MONUMENT_STRUCTURE_SITES];
    // Synchronously register colliders immediately so WorldScene physics & HeroController include them at startup
    for (const site of allSites) {
      const baseY = getTerrainHeight(site.x, site.z);
      staticColliders.push({
        x: site.x,
        y: baseY,
        z: site.z,
        radius: site.colliderRadius,
        height: site.colliderHeight,
      });
    }

    if (typeof window === 'undefined') return;
    void this.loadAll(group, shared, brushes, bag, addHalo, allSites);
  }

  public getMountNodes(): Iterable<THREE.Group> {
    return this.structureMounts.values();
  }

  private async loadAll(
    group: THREE.Group,
    shared: SharedPainterlyUniforms,
    brushes: BrushTextureSet,
    bag: DisposableBag,
    addHalo: (parent: THREE.Object3D, x: number, y: number, z: number, scale: number) => void,
    allSites: readonly VillageStructureSpec[]
  ): Promise<void> {
    const loader = createConfiguredGltfLoader();
    const kinds: VillageStructureKind[] = [
      'inn',
      'smithy',
      'tower',
      'gazebo',
      'well',
      'shrine',
      'temple_s1',
      ...(PERF_FLAGS.opt_ktx2_asset_cache ? [] : (['temple_s3'] as VillageStructureKind[])),
      'castle_keep',
      'crypt_shrine',
    ];

    await Promise.all(
      kinds.map(async (kind) => {
        try {
          const gltf = PERF_FLAGS.opt_ktx2_asset_cache
            ? await loadSharedGltf(MODEL_URLS[kind], loader)
            : await loader.loadAsync(MODEL_URLS[kind]);
          this.modelCache.set(kind, gltf.scene);
        } catch (err) {
          console.warn(`Unable to load structure ${kind}:`, err);
        }
      })
    );

    for (const site of allSites) {
      const mount = this.instantiateSite(site, site.kind, shared, brushes, bag, addHalo);
      if (!mount) continue;
      this.structureMounts.set(site.id, mount);
      group.add(mount);
    }
  }

  private instantiateSite(
    site: VillageStructureSpec,
    kind: VillageStructureKind,
    shared: SharedPainterlyUniforms,
    brushes: BrushTextureSet,
    bag: DisposableBag,
    addHalo?: (parent: THREE.Object3D, x: number, y: number, z: number, scale: number) => void
  ): THREE.Group | null {
    const template = this.modelCache.get(kind);
    if (!template) return null;

    const clone = template.clone(true);
    tuneStructureMaterials(clone, shared, brushes, bag, this.nightEmissiveMats, site.id);
    clone.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(clone);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const refDim = Math.max(0.0005, size[site.sizeAxis]);
    const scale = site.targetSize / refDim;

    const scaleHolder = new THREE.Group();
    scaleHolder.scale.setScalar(scale);
    scaleHolder.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    scaleHolder.add(clone);

    const mount = new THREE.Group();
    const groundY = getTerrainHeight(site.x, site.z);
    mount.position.set(site.x, groundY - 0.18, site.z);

    const yawToTarget = Math.atan2(site.targetYawFacing[0] - site.x, site.targetYawFacing[1] - site.z);
    mount.rotation.y = yawToTarget + KIND_YAW_OFFSET[kind];
    mount.add(scaleHolder);

    if (addHalo && site.lanternOffset) {
      addHalo(mount, site.lanternOffset[0], site.lanternOffset[1], site.lanternOffset[2], site.lanternScale ?? 1.2);
    }
    scaleHolder.updateMatrixWorld(true);
    scaleHolder.traverse((obj) => {
      obj.matrixAutoUpdate = false;
    });
    mount.matrixAutoUpdate = false;
    mount.updateMatrix();
    return mount;
  }

  /** Visually upgrades a restored monument (e.g. Sunstone Temple Ruin -> Temple Tier 3). */
  public swapStructureKind(siteId: string, newKind: VillageStructureKind): void {
    if (this.disposed) return;
    const mount = this.structureMounts.get(siteId);
    const site = MONUMENT_STRUCTURE_SITES.find((s) => s.id === siteId) ?? VILLAGE_STRUCTURE_SITES.find((s) => s.id === siteId);
    if (!mount || !site || !this.sharedRef || !this.brushesRef || !this.bagRef) return;

    this.pendingSwaps.set(siteId, newKind);
    const template = this.modelCache.get(newKind);
    if (!template) {
      if (PERF_FLAGS.opt_ktx2_asset_cache) {
        let pending = this.pendingModelLoads.get(newKind);
        if (!pending) {
          const loader = createConfiguredGltfLoader();
          pending = loadSharedGltf(MODEL_URLS[newKind], loader)
            .then((gltf) => {
              if (!this.disposed) {
                this.modelCache.set(newKind, gltf.scene);
              }
            })
            .catch((err) => {
              console.warn(`Unable to load swapped structure ${newKind}:`, err);
            })
            .finally(() => {
              this.pendingModelLoads.delete(newKind);
            });
          this.pendingModelLoads.set(newKind, pending);
        }
        void pending.then(() => {
          if (!this.disposed && this.pendingSwaps.get(siteId) === newKind && this.modelCache.has(newKind)) {
            this.swapStructureKind(siteId, newKind);
          }
        });
      }
      return;
    }

    this.pendingSwaps.delete(siteId);
    for (let i = this.nightEmissiveMats.length - 1; i >= 0; i--) {
      if (this.nightEmissiveMats[i].siteId === siteId) {
        this.nightEmissiveMats.splice(i, 1);
      }
    }

    const clone = template.clone(true);
    tuneStructureMaterials(clone, this.sharedRef, this.brushesRef, this.bagRef, this.nightEmissiveMats, siteId);
    clone.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(clone);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = site.targetSize / Math.max(0.0005, size[site.sizeAxis]);
    const scaleHolder = new THREE.Group();
    scaleHolder.scale.setScalar(scale);
    scaleHolder.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    scaleHolder.add(clone);

    mount.clear();
    mount.add(scaleHolder);
    scaleHolder.updateMatrixWorld(true);
    scaleHolder.traverse((obj) => {
      obj.matrixAutoUpdate = false;
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.pendingModelLoads.clear();
    this.pendingSwaps.clear();
    this.nightEmissiveMats.length = 0;
  }

  public update(nightFactor: number): void {
    for (let i = 0; i < this.nightEmissiveMats.length; i++) {
      const entry = this.nightEmissiveMats[i];
      entry.mat.emissiveIntensity = entry.baseEmissive + nightFactor * entry.nightBoost;
    }
  }
}
