import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { ResourceKey, TreeCollider } from '../core/types';

const _fallAxis = new THREE.Vector3();
import { ForestPhysicsWorld } from '../physics/world';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { createConfiguredGltfLoader, loadSharedGltf } from '../utils/gltfLoader';
import {
  PLAYABLE_RADIUS,
  WATER_LEVEL,
  WORLD_LANDMARKS,
  getTerrainHeight,
  sampleTerrain,
} from '../utils/noise';
import { SeededRandom } from '../utils/random';
import { DisposableBag, createPleatedLatheGeometry } from './sharedMesh';
import { ForestTrees } from './trees';
import { ForestUndergrowth } from './undergrowth';
import { WorldVfxSystem } from './vfx';

export type DropVisualKind = 'wood' | 'thatch' | 'stone' | 'ore' | 'crystal' | 'bones' | 'heart';

interface DropItem {
  kind: DropVisualKind;
  amount: number;
  body: CANNON.Body;
  mesh: THREE.Group;
  age: number;
  radius: number;
}

interface FallingTrunk {
  mesh: THREE.Group;
  treeId: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  age: number;
  duration: number;
  finished: boolean;
}

interface CutTreeRecord {
  tree: TreeCollider;
  origRadius: number;
  stumpMesh: THREE.Mesh;
  regrowAtDay: number;
}

export interface MineableNode {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  hp: number;
  isOreRich: boolean;
  mesh: THREE.Group;
  mined: boolean;
  regrowAtDay: number;
}

const DROP_URLS: Record<Exclude<DropVisualKind, 'heart'>, string> = {
  wood: '/models/items/wood_log.glb',
  thatch: '/models/items/hay_bundle.glb',
  stone: '/models/items/stone_chunk.glb',
  ore: '/models/items/ore_chunk.glb',
  crystal: '/models/items/crystal.glb',
  bones: '/models/items/bone_shard.glb',
};

const MAX_ACTIVE_DROPS = 48;

export class HarvestingSystem {
  public readonly group = new THREE.Group();
  public readonly mineNodes: MineableNode[] = [];

  private readonly bag = new DisposableBag();
  private readonly trees: ForestTrees;
  private readonly undergrowth: ForestUndergrowth;
  private readonly physics: ForestPhysicsWorld;
  private readonly vfx: WorldVfxSystem;
  private readonly allTrees: TreeCollider[];

  private readonly dropTemplates = new Map<string, THREE.Object3D>();
  private sharedHeartGeo: THREE.OctahedronGeometry | null = null;
  private sharedHeartMat: THREE.MeshStandardMaterial | null = null;
  private readonly activeDrops: DropItem[] = [];
  private readonly fallingTrunks: FallingTrunk[] = [];
  private readonly cutTrees: CutTreeRecord[] = [];
  private readonly stumpGeo: THREE.BufferGeometry;
  private readonly stumpMat: THREE.ShaderMaterial;

  constructor(
    scene: THREE.Scene,
    shared: SharedPainterlyUniforms,
    brushes: BrushTextureSet,
    trees: ForestTrees,
    undergrowth: ForestUndergrowth,
    physics: ForestPhysicsWorld,
    vfx: WorldVfxSystem,
    allTrees: TreeCollider[]
  ) {
    this.trees = trees;
    this.undergrowth = undergrowth;
    this.physics = physics;
    this.vfx = vfx;
    this.allTrees = allTrees;

    this.stumpGeo = this.bag.add(
      createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.56, 0.0),
          new THREE.Vector2(0.45, 0.14),
          new THREE.Vector2(0.39, 0.48),
          new THREE.Vector2(0.37, 0.52),
          new THREE.Vector2(0.0, 0.52),
        ],
        12,
        0.025,
        6
      )
    );
    this.stumpMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x6b4c35,
        accentColor: 0xd1a874,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.7,
        rimStrength: 0.25,
      })
    );

    scene.add(this.group);
    if (typeof window !== 'undefined') {
      void this.preloadTemplatesAndSpawnNodes(shared, brushes);
    }
  }

  private async preloadTemplatesAndSpawnNodes(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): Promise<void> {
    const loader = createConfiguredGltfLoader();
    const entries = Object.entries(DROP_URLS) as Array<[string, string]>;
    await Promise.all(
      entries.map(async ([key, url]) => {
        try {
          const gltf = PERF_FLAGS.opt_ktx2_asset_cache
            ? await loadSharedGltf(url, loader)
            : await loader.loadAsync(url);
          const box = new THREE.Box3().setFromObject(gltf.scene);
          const size = box.getSize(new THREE.Vector3());
          const center = box.getCenter(new THREE.Vector3());
          const maxDim = Math.max(0.001, size.x, size.y, size.z);
          const scale = (key === 'wood' ? 0.85 : 0.62) / maxDim;
          const wrapper = new THREE.Group();
          const holder = new THREE.Group();
          holder.scale.setScalar(scale);
          holder.position.set(-center.x * scale, -box.min.y * scale - 0.12, -center.z * scale);
          holder.add(gltf.scene);
          wrapper.add(holder);
          wrapper.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            m.castShadow = true;
            m.receiveShadow = true;
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            const clonedMats: THREE.Material[] = [];
            for (const orig of mats) {
              if (!orig) continue;
              const mat = orig.clone();
              if (mat instanceof THREE.MeshStandardMaterial) {
                mat.color.multiplyScalar(1.22);
                mat.metalness = Math.min(mat.metalness, 0.12);
                mat.roughness = Math.max(mat.roughness, 0.72);
                if (key === 'crystal' || key === 'ore') {
                  mat.emissive.setHex(key === 'crystal' ? 0xffe066 : 0x56c2ff);
                  mat.emissiveIntensity = 0.45;
                }
              }
              clonedMats.push(mat);
            }
            if (Array.isArray(m.material)) {
              m.material = clonedMats;
            } else if (clonedMats[0]) {
              m.material = clonedMats[0];
            }
          });
          this.dropTemplates.set(key, wrapper);
        } catch (err) {
          console.warn(`Unable to load item template ${key}:`, err);
        }
      })
    );

    this.spawnMineableNodes(shared, brushes);
  }

  private spawnMineableNodes(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const rng = new SeededRandom(82411);
    const stoneTpl = this.dropTemplates.get('stone');
    const oreTpl = this.dropTemplates.get('ore');
    const fallbackGeo = this.bag.add(new THREE.DodecahedronGeometry(0.68, 0));
    const fallbackMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x737c8f,
        accentColor: 0x89d6ff,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.0,
        rimStrength: 0.42,
      })
    );

    // Guarantee starter Stone & Ore nodes right around spawn & trails + outer highlands
    const fixedCoords: Array<[number, number, boolean]> = [
      [-8, 30, false],
      [9, 22, true],
      [-11, 14, false],
      [14, 15, true],
      [-28, 10, false],
      [32, 34, true],
      [-34, -22, false],
      [25, -45, true],
      [62, 18, false],
      [-72, 65, true],
      [98, -44, true],
      [-95, -88, false],
    ];

    const coords = [...fixedCoords];
    for (let t = 0; t < 240 && coords.length < 36; t++) {
      const ang = rng.range(0, Math.PI * 2);
      const dist = rng.range(24, PLAYABLE_RADIUS - 30);
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      const s = sampleTerrain(x, z);
      if (s.height < WATER_LEVEL + 0.5 || s.streamMask > 0.3 || s.pathMask > 0.5) continue;
      if (WORLD_LANDMARKS.some((lm) => Math.hypot(x - lm.x, z - lm.z) < lm.radius + 3)) continue;
      coords.push([x, z, rng.next() < 0.45]);
    }

    coords.forEach(([x, z, ore], idx) => {
      const y = getTerrainHeight(x, z);
      const grp = new THREE.Group();
      grp.position.set(x, y - 0.08, z);
      grp.rotation.y = rng.range(0, Math.PI * 2);

      const chosenTpl = ore ? oreTpl ?? stoneTpl : stoneTpl ?? oreTpl;
      if (chosenTpl) {
        const mesh = chosenTpl.clone(true);
        mesh.scale.setScalar(ore ? 1.85 : 2.15);
        mesh.position.y = 0.25;
        grp.add(mesh);
      } else {
        grp.add(new THREE.Mesh(fallbackGeo, fallbackMat));
      }
      this.group.add(grp);
      this.mineNodes.push({
        id: idx + 1,
        x,
        y,
        z,
        radius: 0.92,
        hp: 3,
        isOreRich: ore,
        mesh: grp,
        mined: false,
        regrowAtDay: 0,
      });
    });
  }

  public spawnDrop(kind: DropVisualKind, amount: number, x: number, y: number, z: number, impulseScale = 1): void {
    if (this.activeDrops.length >= MAX_ACTIVE_DROPS) {
      const oldest = this.activeDrops.shift();
      if (oldest) {
        this.group.remove(oldest.mesh);
        this.physics.removeBody(oldest.body);
      }
    }

    const radius = 0.26;
    const grp = new THREE.Group();
    if (kind === 'heart') {
      if (PERF_FLAGS.opt_dirty_uploads_anim_warmup) {
        if (!this.sharedHeartGeo) this.sharedHeartGeo = this.bag.add(new THREE.OctahedronGeometry(0.24, 1));
        if (!this.sharedHeartMat) {
          this.sharedHeartMat = this.bag.add(
            new THREE.MeshStandardMaterial({
              color: 0xff5470,
              emissive: 0xff2b55,
              emissiveIntensity: 0.65,
              roughness: 0.35,
            })
          );
        }
        grp.add(new THREE.Mesh(this.sharedHeartGeo, this.sharedHeartMat));
      } else {
        const heartGeo = new THREE.OctahedronGeometry(0.24, 1);
        const heartMat = new THREE.MeshStandardMaterial({
          color: 0xff5470,
          emissive: 0xff2b55,
          emissiveIntensity: 0.65,
          roughness: 0.35,
        });
        this.bag.add(heartGeo);
        this.bag.add(heartMat);
        grp.add(new THREE.Mesh(heartGeo, heartMat));
      }
    } else {
      const tpl = this.dropTemplates.get(kind);
      if (tpl) {
        grp.add(tpl.clone(true));
      } else {
        const fallback = new THREE.BoxGeometry(0.38, 0.24, 0.24);
        const fMat = new THREE.MeshStandardMaterial({
          color:
            kind === 'wood'
              ? 0x8f5b34
              : kind === 'thatch'
                ? 0xd6b849
                : kind === 'ore'
                  ? 0x62a8d9
                  : kind === 'crystal'
                    ? 0xffe066
                    : 0x9aa3b2,
        });
        this.bag.add(fallback);
        this.bag.add(fMat);
        grp.add(new THREE.Mesh(fallback, fMat));
      }
    }

    const spawnY = Math.max(y, getTerrainHeight(x, z) + radius + 0.45);
    const ang = Math.random() * Math.PI * 2;
    const body = this.physics.addDynamicBody(new CANNON.Sphere(radius), 2.4, x, spawnY, z);
    body.velocity.set(Math.cos(ang) * 2.6 * impulseScale, 4.2 + Math.random() * 1.4, Math.sin(ang) * 2.6 * impulseScale);
    grp.position.set(x, spawnY, z);
    this.group.add(grp);

    this.activeDrops.push({ kind, amount, body, mesh: grp, age: 0, radius });
  }

  public chopNearestTreeOrRock(
    hx: number,
    hz: number,
    heroYaw: number,
    damage: number,
    dayFloat: number,
    shared: SharedPainterlyUniforms
  ): { hit: boolean; felled: boolean; label: string | null } {
    const fwdX = -Math.sin(heroYaw);
    const fwdZ = -Math.cos(heroYaw);
    const targetX = hx + fwdX * 1.5;
    const targetZ = hz + fwdZ * 1.5;

    // Check Mineable Stone / Ore Nodes first if closer
    let bestRock: MineableNode | null = null;
    let bestRockD = 3.2;
    for (let i = 0; i < this.mineNodes.length; i++) {
      const n = this.mineNodes[i];
      if (n.mined) continue;
      const d = Math.hypot(n.x - targetX, n.z - targetZ);
      if (d < n.radius + 1.85 && d < bestRockD) {
        bestRockD = d;
        bestRock = n;
      }
    }

    let bestTree: TreeCollider | null = null;
    let bestTreeD = 3.5;
    for (let i = 0; i < this.allTrees.length; i++) {
      const tr = this.allTrees[i];
      if (tr.felled) continue;
      // Don't fell the sacred Great Elder Tree landmark!
      if (Math.hypot(tr.x - 0, tr.z + 26) < 2.5) continue;
      const d = Math.hypot(tr.x - targetX, tr.z - targetZ);
      if (d < tr.radius + 2.15 && d < bestTreeD) {
        bestTreeD = d;
        bestTree = tr;
      }
    }

    if (bestRock && (!bestTree || bestRockD <= bestTreeD)) {
      bestRock.hp -= damage;
      this.vfx.spawnMagicBurst(bestRock.x, bestRock.y + 0.7, bestRock.z, 0xc9d7eb, 10, 2.8);
      if (bestRock.hp <= 0) {
        bestRock.mined = true;
        bestRock.mesh.visible = false;
        bestRock.regrowAtDay = dayFloat + 3.0;
        this.spawnDrop('stone', 2, bestRock.x, bestRock.y + 0.5, bestRock.z);
        this.spawnDrop('stone', 2, bestRock.x + 0.3, bestRock.y + 0.6, bestRock.z - 0.2);
        if (bestRock.isOreRich) {
          this.spawnDrop('ore', 2, bestRock.x - 0.2, bestRock.y + 0.7, bestRock.z + 0.2);
        }
        return { hit: true, felled: true, label: bestRock.isOreRich ? 'Mined Stone & Iron Ore!' : 'Mined Stone Boulders!' };
      }
      return { hit: true, felled: false, label: null };
    }

    if (bestTree) {
      const curHp = bestTree.hp ?? 3;
      bestTree.hp = curHp - damage;
      shared.uShakePos.value.set(bestTree.x, bestTree.y, bestTree.z);
      shared.uShakeStrength.value = 1.0;

      if (PERF_FLAGS.feat_anim_chopping_contact) {
        const hitDx = bestTree.x - hx;
        const hitDz = bestTree.z - hz;
        const hitLen = Math.hypot(hitDx, hitDz) || 1;
        const nX = -hitDx / hitLen;
        const nZ = -hitDz / hitLen;
        const contactX = bestTree.x + nX * (bestTree.radius * 0.9);
        const contactZ = bestTree.z + nZ * (bestTree.radius * 0.9);
        // Directional bark-chip splatter from axe contact point + canopy leaf rustle burst
        this.vfx.spawnMagicBurst(contactX, bestTree.y + 1.05, contactZ, 0xd49a58, 16, 4.2);
        this.vfx.spawnMagicBurst(bestTree.x, bestTree.y + 3.2, bestTree.z, 0x8de874, 10, 4.5);
      } else {
        this.vfx.spawnMagicBurst(bestTree.x, bestTree.y + 1.4, bestTree.z, 0xa8f084, 12, 3.2);
      }

      if (bestTree.hp <= 0) {
        bestTree.felled = true;
        const origRadius = bestTree.radius;
        // Shrink collision radius to small stump size
        bestTree.radius = 0.58;
        const hidden = this.trees.hideTreeInstance(bestTree.id);

        const stump = new THREE.Mesh(this.stumpGeo, this.stumpMat);
        stump.position.set(bestTree.x, bestTree.y - 0.04, bestTree.z);
        stump.scale.setScalar(Math.max(0.75, origRadius * 1.1));
        stump.castShadow = true;
        stump.receiveShadow = true;
        this.group.add(stump);
        this.cutTrees.push({ tree: bestTree, origRadius, stumpMesh: stump, regrowAtDay: dayFloat + 3.0 });

        let dx = bestTree.x - hx;
        let dz = bestTree.z - hz;
        const dLen = Math.hypot(dx, dz) || 1;
        dx /= dLen;
        dz /= dLen;

        if (hidden) {
          const trunkGroup = new THREE.Group();
          const mesh = new THREE.Mesh(hidden.trunkGeo, hidden.barkMat);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          // Apply local scale from instanced matrix without double-translating
          const pos = new THREE.Vector3();
          const quat = new THREE.Quaternion();
          const scl = new THREE.Vector3();
          hidden.trunkMatrix.decompose(pos, quat, scl);
          mesh.quaternion.copy(quat);
          mesh.scale.copy(scl);
          trunkGroup.add(mesh);
          trunkGroup.position.set(bestTree.x, bestTree.y, bestTree.z);
          this.group.add(trunkGroup);

          this.fallingTrunks.push({
            mesh: trunkGroup,
            treeId: bestTree.id,
            x: bestTree.x,
            y: bestTree.y,
            z: bestTree.z,
            dirX: dx,
            dirZ: dz,
            age: 0,
            duration: PERF_FLAGS.feat_anim_chopping_contact ? 1.28 : 0.95,
            finished: false,
          });
        } else {
          for (let k = 0; k < 3; k++) {
            this.spawnDrop('wood', 3, bestTree.x + dx * (1.2 + k * 0.8), bestTree.y + 0.6, bestTree.z + dz * (1.2 + k * 0.8));
          }
        }
        return { hit: true, felled: true, label: 'Timber! Collect rolling logs!' };
      }
      return { hit: true, felled: false, label: null };
    }

    return { hit: false, felled: false, label: null };
  }

  public scytheGrass(hx: number, hz: number, heroYaw: number, dayFloat: number): number {
    const cx = hx - Math.sin(heroYaw) * 1.95;
    const cz = hz - Math.cos(heroYaw) * 1.95;
    const cutCount = this.undergrowth.mowGrassPatch(cx, cz, 2.8, dayFloat);
    if (cutCount <= 0) return 0;

    const gy = getTerrainHeight(cx, cz);
    this.vfx.spawnMagicBurst(cx, gy + 0.45, cz, 0x8fe662, 16, 3.8);
    for (let i = 0; i < cutCount; i++) {
      this.spawnDrop('thatch', 2, cx + (Math.random() - 0.5) * 1.4, gy + 0.5, cz + (Math.random() - 0.5) * 1.4, 0.9);
    }
    return cutCount;
  }

  public update(
    dt: number,
    heroPos: THREE.Vector3,
    dayFloat: number,
    onCollect: (kind: DropVisualKind, amount: number) => void
  ): void {
    // 1. Tip over felling trees with gravity angular acceleration + trunk bounce before log shatter
    for (let i = this.fallingTrunks.length - 1; i >= 0; i--) {
      const f = this.fallingTrunks[i];
      f.age += dt;
      const t = Math.min(1, f.age / f.duration);
      let angle: number;
      if (PERF_FLAGS.feat_anim_chopping_contact) {
        if (t < 0.84) {
          const ft = t / 0.84;
          // Gravity angular acceleration (creaking hinge release -> fast swing into ground)
          angle = (ft * ft * ft * 0.72 + ft * ft * 0.28) * (Math.PI * 0.485);
        } else {
          // Ground impact damped bounce (+0.038 rad rebound settling cleanly onto earth)
          const bt = (t - 0.84) / 0.16;
          angle = (Math.PI * 0.485) - Math.sin(bt * Math.PI) * (1 - bt) * 0.045;
        }
      } else {
        angle = (t * t) * (Math.PI * 0.47);
      }
      // Tilt around horizontal axis perpendicular to fall direction
      _fallAxis.set(f.dirZ, 0, -f.dirX).normalize();
      f.mesh.setRotationFromAxisAngle(_fallAxis, angle);

      if (t >= 1 && !f.finished) {
        f.finished = true;
        this.group.remove(f.mesh);
        this.fallingTrunks.splice(i, 1);

        const landX = f.x + f.dirX * 3.0;
        const landZ = f.z + f.dirZ * 3.0;
        const landY = getTerrainHeight(landX, landZ);
        this.vfx.spawnMagicBurst(landX, landY + 0.4, landZ, 0xc49c62, 18, 4.2);

        for (let l = 0; l < 3; l++) {
          const frac = 1.6 + l * 1.45;
          const lx = f.x + f.dirX * frac;
          const lz = f.z + f.dirZ * frac;
          this.spawnDrop('wood', 3, lx, getTerrainHeight(lx, lz) + 0.5, lz, 0.65);
        }
      }
    }

    // 2. Step cannon-es drops & magnetic auto-collect when hero steps close
    for (let i = this.activeDrops.length - 1; i >= 0; i--) {
      const d = this.activeDrops[i];
      d.age += dt;
      const isSleeping = PERF_FLAGS.opt_height_spatial_worker && d.body.sleepState === CANNON.Body.SLEEPING;
      if (!isSleeping) {
        this.physics.resolveTerrainContact(d.body, d.radius, dt);
      }

      const dx = heroPos.x - d.body.position.x;
      const dz = heroPos.z - d.body.position.z;
      const dist = Math.hypot(dx, dz);

      if (d.age > 0.45 && dist < 3.0) {
        // Magnetic glide toward hero pocket
        const inv = 1 / Math.max(0.05, dist);
        d.body.wakeUp();
        d.body.velocity.set(dx * inv * 9.5, Math.max(0.8, (heroPos.y + 0.8 - d.body.position.y) * 5.0), dz * inv * 9.5);
        if (dist < 1.05) {
          this.group.remove(d.mesh);
          this.physics.removeBody(d.body);
          this.activeDrops.splice(i, 1);
          onCollect(d.kind, d.amount);
          continue;
        }
      }

      if (!isSleeping || d.kind === 'crystal' || d.kind === 'heart') {
        d.mesh.position.set(d.body.position.x, d.body.position.y, d.body.position.z);
        if (d.kind === 'crystal' || d.kind === 'heart') {
          d.mesh.rotation.y += dt * 2.8;
        } else {
          d.mesh.quaternion.set(d.body.quaternion.x, d.body.quaternion.y, d.body.quaternion.z, d.body.quaternion.w);
        }
      }
    }

    // 3. Regrow felled trees & mined nodes after 3 in-game days
    if (dayFloat > 0) {
      for (let i = this.cutTrees.length - 1; i >= 0; i--) {
        const ct = this.cutTrees[i];
        if (dayFloat >= ct.regrowAtDay) {
          this.group.remove(ct.stumpMesh);
          ct.tree.felled = false;
          ct.tree.hp = 3;
          ct.tree.radius = ct.origRadius;
          this.trees.restoreTreeInstance(ct.tree.id);
          this.cutTrees.splice(i, 1);
        }
      }
      for (let i = 0; i < this.mineNodes.length; i++) {
        const n = this.mineNodes[i];
        if (n.mined && dayFloat >= n.regrowAtDay) {
          n.mined = false;
          n.hp = 3;
          n.mesh.visible = true;
        }
      }
    }
  }

  public mapCollectKeyToResource(kind: DropVisualKind): ResourceKey | null {
    return kind === 'heart' ? null : kind;
  }

  public dispose(): void {
    for (const d of this.activeDrops) {
      this.physics.removeBody(d.body);
    }
    this.activeDrops.length = 0;
    this.bag.dispose();
  }
}
