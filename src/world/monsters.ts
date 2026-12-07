import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import { CylinderObstacle } from '../physics/controller';
import { createConfiguredGltfLoader, loadSharedGltf } from '../utils/gltfLoader';
import { PLAYABLE_RADIUS, WATER_LEVEL, getWalkableHeight, sampleTerrain } from '../utils/noise';
import { damp, wrapAngle } from '../utils/random';
import { SpatialHash2D } from '../utils/spatialGrid';

const _nearMonsterObstacles: CylinderObstacle[] = [];
import { MonsterSpecies, PurifiedSanctuary } from './missions';
import { VILLAGE_WELL_SANCTUARY } from './buildingSystem';
import { PlacedStructureRecord } from './buildingCatalog';
import { DisposableBag } from './sharedMesh';
import { WorldVfxSystem } from './vfx';
import { DropVisualKind } from './harvesting';

interface MonsterConfig {
  url: string;
  targetSize: number;
  sizeAxis: 'x' | 'y' | 'z';
  yawOffset: number;
  maxHp: number;
  speed: number;
  attackRange: number;
  damage: number;
  flyHeight: number;
  ranged: boolean;
  heldWeaponUrl?: string;
}

const MONSTER_CONFIGS: Record<MonsterSpecies, MonsterConfig> = {
  skeleton_warrior: {
    url: '/models/monsters/skeleton_warrior.glb',
    targetSize: 1.85,
    sizeAxis: 'y',
    yawOffset: Math.PI,
    maxHp: 90,
    speed: 4.3,
    attackRange: 2.1,
    damage: 16,
    flyHeight: 0,
    ranged: false,
    heldWeaponUrl: '/models/items/sword.glb',
  },
  skeleton_rogue: {
    url: '/models/monsters/skeleton_rogue.glb',
    targetSize: 1.78,
    sizeAxis: 'y',
    yawOffset: Math.PI,
    maxHp: 68,
    speed: 5.5,
    attackRange: 1.9,
    damage: 13,
    flyHeight: 0,
    ranged: false,
    heldWeaponUrl: '/models/items/axe.glb',
  },
  skeleton_mage: {
    url: '/models/monsters/skeleton_mage.glb',
    targetSize: 1.88,
    sizeAxis: 'y',
    yawOffset: Math.PI,
    maxHp: 82,
    speed: 3.6,
    attackRange: 13.5,
    damage: 15,
    flyHeight: 0,
    ranged: true,
    heldWeaponUrl: '/models/items/staff_wand.glb',
  },
  skeleton_minion: {
    url: '/models/monsters/skeleton_minion.glb',
    targetSize: 1.65,
    sizeAxis: 'y',
    yawOffset: Math.PI,
    maxHp: 56,
    speed: 4.8,
    attackRange: 1.85,
    damage: 11,
    flyHeight: 0,
    ranged: false,
  },
  wolf: {
    url: '/models/monsters/wolf.glb',
    targetSize: 1.55,
    sizeAxis: 'z',
    yawOffset: Math.PI,
    maxHp: 74,
    speed: 6.1,
    attackRange: 2.0,
    damage: 14,
    flyHeight: 0,
    ranged: false,
  },
  spider: {
    url: '/models/monsters/spider.glb',
    targetSize: 1.55,
    sizeAxis: 'z',
    yawOffset: Math.PI,
    maxHp: 64,
    speed: 5.2,
    attackRange: 1.9,
    damage: 12,
    flyHeight: 0,
    ranged: false,
  },
  wasp: {
    url: '/models/monsters/wasp.glb',
    targetSize: 1.35,
    sizeAxis: 'z',
    yawOffset: Math.PI,
    maxHp: 52,
    speed: 5.6,
    attackRange: 2.0,
    damage: 11,
    flyHeight: 1.35,
    ranged: false,
  },
};

type MonsterAnimKey = 'idle' | 'walk' | 'run' | 'attack' | 'hit' | 'death';

interface MonsterTemplate {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
  scale: number;
  offset: THREE.Vector3;
  cfg: MonsterConfig;
}

export interface ActiveMonster {
  id: number;
  species: MonsterSpecies;
  mount: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<MonsterAnimKey, THREE.AnimationAction>>;
  currentAnim: MonsterAnimKey | null;
  meshes: THREE.Mesh[];
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  kvx: number;
  kvz: number;
  attackCooldown: number;
  windupTimer: number;
  windupCommitted: boolean;
  hitFlashTimer: number;
  actionTimer: number;
  isDying: boolean;
  deathTimer: number;
  missionId: string | null;
  animAccum?: number;
}

interface ProjectileBolt {
  fromHero: boolean;
  mesh: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  damage: number;
  life: number;
}

export function isNightSpawnWindow(hour: number): boolean {
  const h = ((hour % 24) + 24) % 24;
  return h >= 19.5 || h < 5.5;
}

export function isDawnBurnWindow(hour: number): boolean {
  const h = ((hour % 24) + 24) % 24;
  return h >= 6.0 && h < 19.0;
}

function findClip(clips: THREE.AnimationClip[], names: readonly string[]): THREE.AnimationClip | undefined {
  for (const name of names) {
    const exact = THREE.AnimationClip.findByName(clips, name);
    if (exact) return exact;
  }
  const lower = names.map((n) => n.toLowerCase());
  return clips.find((c) => {
    const low = c.name.toLowerCase();
    return lower.some((n) => low === n || low.endsWith('|' + n));
  });
}

export class MonsterManager {
  public readonly group = new THREE.Group();
  public readonly active: ActiveMonster[] = [];
  private readonly bolts: ProjectileBolt[] = [];

  private readonly bag = new DisposableBag();
  private animTick = 0;
  private readonly templates = new Map<MonsterSpecies, MonsterTemplate>();
  private readonly weaponTemplates = new Map<string, THREE.Object3D>();
  private readonly heroBoltGeo: THREE.BufferGeometry;
  private readonly heroBoltMat: THREE.MeshBasicMaterial;
  private readonly enemyBoltMat: THREE.MeshBasicMaterial;
  private readonly vfx: WorldVfxSystem;

  private spawnTimer = 2.0;
  private nextMonsterId = 1;
  private readonly maxNaturalMonsters = 10;
  private readonly maxTotalMonsters = 14;

  constructor(scene: THREE.Scene, vfx: WorldVfxSystem) {
    this.vfx = vfx;
    this.heroBoltGeo = this.bag.add(new THREE.OctahedronGeometry(0.18, 1));
    this.heroBoltMat = this.bag.add(new THREE.MeshBasicMaterial({ color: 0xffd25a }));
    this.enemyBoltMat = this.bag.add(new THREE.MeshBasicMaterial({ color: 0xc263ff }));
    scene.add(this.group);

    if (typeof window !== 'undefined') {
      void this.preloadAll();
    }
  }

  private async preloadAll(): Promise<void> {
    const loader = createConfiguredGltfLoader();
    const weaponUrls = ['/models/items/sword.glb', '/models/items/axe.glb', '/models/items/staff_wand.glb'];
    await Promise.all(
      weaponUrls.map(async (url) => {
        try {
          const gltf = PERF_FLAGS.opt_ktx2_asset_cache
            ? await loadSharedGltf(url, loader)
            : await loader.loadAsync(url);
          const box = new THREE.Box3().setFromObject(gltf.scene);
          const size = box.getSize(new THREE.Vector3());
          const center = box.getCenter(new THREE.Vector3());
          const scale = 1.0 / Math.max(0.001, size.x, size.y, size.z);
          const wrap = new THREE.Group();
          const inner = new THREE.Group();
          inner.scale.setScalar(scale);
          inner.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
          inner.add(gltf.scene);
          wrap.add(inner);
          this.weaponTemplates.set(url, wrap);
        } catch (err) {
          console.warn(`Unable to load monster weapon ${url}:`, err);
        }
      })
    );

    const speciesList = Object.keys(MONSTER_CONFIGS) as MonsterSpecies[];
    await Promise.all(
      speciesList.map(async (sp) => {
        try {
          const cfg = MONSTER_CONFIGS[sp];
          const gltf = PERF_FLAGS.opt_ktx2_asset_cache
            ? await loadSharedGltf(cfg.url, loader)
            : await loader.loadAsync(cfg.url);
          const root = gltf.scene;
          const tmpMixer = new THREE.AnimationMixer(root);
          const pose = findClip(gltf.animations, ['Idle', 'Idle_Combat', 'Spider_Idle', 'Wasp_Flying']) ?? gltf.animations[0];
          if (pose) {
            tmpMixer.clipAction(pose).play();
            tmpMixer.update(0);
          }
          root.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(root);
          const size = box.getSize(new THREE.Vector3());
          const center = box.getCenter(new THREE.Vector3());
          const scale = cfg.targetSize / Math.max(0.001, size[cfg.sizeAxis]);
          const offset = new THREE.Vector3(-center.x * scale, -box.min.y * scale, -center.z * scale);
          tmpMixer.stopAllAction();
          tmpMixer.uncacheRoot(root);
          this.templates.set(sp, { scene: root, animations: gltf.animations, scale, offset, cfg });
        } catch (err) {
          console.warn(`Failed loading monster ${sp}:`, err);
        }
      })
    );
  }

  public spawnMonster(species: MonsterSpecies, x: number, z: number, missionId: string | null = null): ActiveMonster | null {
    if (this.active.length >= this.maxTotalMonsters && !missionId) return null;
    const tpl = this.templates.get(species);
    const cfg = MONSTER_CONFIGS[species];
    if (!tpl) return null;

    const clone = SkeletonUtils.clone(tpl.scene);
    const meshes: THREE.Mesh[] = [];
    clone.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      if (PERF_FLAGS.opt_draw_batching_culling) {
        m.geometry?.computeBoundingSphere();
        if (m.geometry?.boundingSphere) {
          m.geometry.boundingSphere.radius *= 1.45;
        }
        m.frustumCulled = true;
      } else {
        m.frustumCulled = false;
      }
      meshes.push(m);
      const origMats = Array.isArray(m.material) ? m.material : [m.material];
      const cloned: THREE.Material[] = [];
      for (const om of origMats) {
        if (!om) continue;
        const mat = om.clone();
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.color.multiplyScalar(1.18);
          mat.metalness = Math.min(mat.metalness, 0.12);
          mat.roughness = Math.max(mat.roughness, 0.78);
          mat.userData.baseEmissive = mat.emissive.getHex();
          mat.userData.baseEmissiveIntensity = mat.emissiveIntensity;
        }
        cloned.push(mat);
      }
      m.material = Array.isArray(m.material) ? cloned : cloned[0];
    });

    if (cfg.heldWeaponUrl) {
      const wTpl = this.weaponTemplates.get(cfg.heldWeaponUrl);
      const sock =
        clone.getObjectByName('handslotr') ??
        clone.getObjectByName('handslot.r') ??
        clone.getObjectByName('handr') ??
        clone.getObjectByName('hand.r');
      if (wTpl && sock) {
        const wInst = wTpl.clone(true);
        wInst.scale.setScalar(0.92);
        wInst.position.set(0, 0.02, 0);
        wInst.rotation.set(0, 0, 0.48);
        sock.add(wInst);
      }
    }

    const scaleHolder = new THREE.Group();
    scaleHolder.scale.setScalar(tpl.scale);
    scaleHolder.position.copy(tpl.offset);
    scaleHolder.add(clone);

    const mount = new THREE.Group();
    mount.rotation.y = cfg.yawOffset;
    const holder = new THREE.Group();
    holder.add(mount);
    mount.add(scaleHolder);

    const y = getWalkableHeight(x, z) + cfg.flyHeight;
    holder.position.set(x, y, z);
    this.group.add(holder);

    const mixer = new THREE.AnimationMixer(clone);
    const clips = tpl.animations;
    const idleClip = findClip(clips, ['Idle_Combat', 'Idle', 'Spider_Idle', 'Wasp_Flying']) ?? clips[0];
    const walkClip = findClip(clips, ['Walking_D_Skeletons', 'Walking_A', 'Walk', 'Spider_Walk', 'Wasp_Flying']) ?? idleClip;
    const runClip = findClip(clips, ['Running_A', 'Gallop', 'Run', 'Spider_Walk', 'Wasp_Flying']) ?? walkClip;
    const atkClip =
      findClip(clips, ['1H_Melee_Attack_Chop', '1H_Melee_Attack_Slice_Diagonal', 'Spellcast_Shoot', 'Attack', 'Spider_Attack', 'Wasp_Attack']) ??
      runClip;
    const hitClip = findClip(clips, ['Hit_A', 'Idle_HitReact_Left']) ?? idleClip;
    const deathClip = findClip(clips, ['Death_A', 'Death', 'Spider_Death', 'Wasp_Death']) ?? hitClip;

    const actions: Partial<Record<MonsterAnimKey, THREE.AnimationAction>> = {};
    const mk = (k: MonsterAnimKey, c: THREE.AnimationClip | undefined, once = false) => {
      if (!c) return;
      const act = mixer.clipAction(c);
      if (once) {
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = true;
      }
      actions[k] = act;
    };
    mk('idle', idleClip);
    mk('walk', walkClip);
    mk('run', runClip);
    mk('attack', atkClip, true);
    mk('hit', hitClip, true);
    mk('death', deathClip, true);

    actions.idle?.play();

    const monster: ActiveMonster = {
      id: this.nextMonsterId++,
      species,
      mount: holder,
      mixer,
      actions,
      currentAnim: 'idle',
      meshes,
      x,
      y,
      z,
      yaw: 0,
      hp: cfg.maxHp,
      maxHp: cfg.maxHp,
      kvx: 0,
      kvz: 0,
      attackCooldown: 0.9,
      windupTimer: 0,
      windupCommitted: false,
      hitFlashTimer: 0,
      actionTimer: 0,
      isDying: false,
      deathTimer: 0,
      missionId,
    };
    this.active.push(monster);
    this.vfx.spawnMagicBurst(x, y + 0.9, z, 0x9b59ff, 12, 3.2);
    return monster;
  }

  public spawnTrialWave(
    missionId: string,
    cx: number,
    cz: number,
    specs: ReadonlyArray<{ species: MonsterSpecies; count: number }>
  ): void {
    // Clear any leftover mobs for the same mission before re-spawning
    for (let i = this.active.length - 1; i >= 0; i--) {
      if (this.active[i].missionId === missionId) {
        this.releaseMonsterResources(this.active[i]);
        this.group.remove(this.active[i].mount);
        this.active.splice(i, 1);
      }
    }

    let angleIdx = 0;
    const total = specs.reduce((s, e) => s + e.count, 0);
    for (const sp of specs) {
      for (let k = 0; k < sp.count; k++) {
        const ang = (angleIdx / Math.max(1, total)) * Math.PI * 2;
        angleIdx++;
        const rad = 11.5 + (angleIdx % 2) * 3.0;
        const mx = cx + Math.cos(ang) * rad;
        const mz = cz + Math.sin(ang) * rad;
        this.spawnMonster(sp.species, mx, mz, missionId);
      }
    }
  }

  public fireHeroBolt(origin: THREE.Vector3, yaw: number, damage: number): void {
    const mesh = new THREE.Mesh(this.heroBoltGeo, this.heroBoltMat);
    const sx = origin.x - Math.sin(yaw) * 0.65;
    const sy = origin.y + 1.25;
    const sz = origin.z - Math.cos(yaw) * 0.65;
    mesh.position.set(sx, sy, sz);
    this.group.add(mesh);

    const speed = 18.0;
    this.bolts.push({
      fromHero: true,
      mesh,
      x: sx,
      y: sy,
      z: sz,
      vx: -Math.sin(yaw) * speed,
      vy: 0,
      vz: -Math.cos(yaw) * speed,
      damage,
      life: 1.5,
    });
  }

  public handleHeroMeleeSwing(
    hx: number,
    hz: number,
    heroYaw: number,
    reach: number,
    damage: number,
    wideSweep = false
  ): number {
    const fwdX = -Math.sin(heroYaw);
    const fwdZ = -Math.cos(heroYaw);
    let hits = 0;
    for (let i = 0; i < this.active.length; i++) {
      const m = this.active[i];
      if (m.isDying) continue;
      const dx = m.x - hx;
      const dz = m.z - hz;
      const d = Math.hypot(dx, dz);
      if (d > reach + 0.85) continue;
      const dot = d > 0.05 ? (dx / d) * fwdX + (dz / d) * fwdZ : 1;
      if (wideSweep ? dot > -0.25 : dot > 0.05 || d < 1.35) {
        this.damageMonster(m, damage, dx, dz);
        hits++;
      }
    }
    return hits;
  }

  private damageMonster(m: ActiveMonster, damage: number, pushX: number, pushZ: number): void {
    m.hp -= damage;
    m.hitFlashTimer = 0.22;
    m.windupTimer = 0;
    const pLen = Math.hypot(pushX, pushZ) || 1;
    m.kvx = (pushX / pLen) * 9.5;
    m.kvz = (pushZ / pLen) * 9.5;
    this.vfx.spawnMagicBurst(m.x, m.y + 0.9, m.z, 0xffe478, 12, 3.4);

    if (m.hp <= 0) {
      m.isDying = true;
      m.deathTimer = 0.9;
      this.playMonsterAnim(m, 'death');
    } else {
      m.actionTimer = 0.32;
      this.playMonsterAnim(m, 'hit');
    }
  }

  private playMonsterAnim(m: ActiveMonster, key: MonsterAnimKey): void {
    if (m.currentAnim === key && key !== 'attack' && key !== 'hit') return;
    const next = m.actions[key] ?? m.actions.idle;
    if (!next) return;
    const prev = m.currentAnim ? m.actions[m.currentAnim] : undefined;
    next.reset().setEffectiveTimeScale(key === 'hit' ? 1.4 : 1.0).setEffectiveWeight(1).play();
    if (prev && prev !== next) {
      prev.crossFadeTo(next, 0.14, false);
    }
    m.currentAnim = key;
  }

  private isBlockedBySanctuary(
    x: number,
    z: number,
    buildings: readonly PlacedStructureRecord[],
    purified: readonly PurifiedSanctuary[]
  ): { blocked: boolean; pushX: number; pushZ: number } {
    const checkZone = (zx: number, zz: number, r: number) => {
      if (r <= 0) return null;
      const dx = x - zx;
      const dz = z - zz;
      const d = Math.hypot(dx, dz);
      if (d < r + 1.0) {
        const inv = 1 / Math.max(0.05, d);
        return { blocked: true, pushX: dx * inv, pushZ: dz * inv };
      }
      return null;
    };

    const well = checkZone(VILLAGE_WELL_SANCTUARY.x, VILLAGE_WELL_SANCTUARY.z, VILLAGE_WELL_SANCTUARY.radius);
    if (well) return well;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const hit = checkZone(b.x, b.z, b.sanctuaryRadius);
      if (hit) return hit;
    }
    for (let i = 0; i < purified.length; i++) {
      const p = purified[i];
      const hit = checkZone(p.x, p.z, p.radius);
      if (hit) return hit;
    }
    return { blocked: false, pushX: 0, pushZ: 0 };
  }

  private releaseMonsterResources(m: ActiveMonster): void {
    if (!PERF_FLAGS.opt_dirty_uploads_anim_warmup) return;
    m.mixer.stopAllAction();
    m.mixer.uncacheRoot(m.mixer.getRoot());
    for (let k = 0; k < m.meshes.length; k++) {
      const raw = m.meshes[k].material;
      if (Array.isArray(raw)) {
        for (const mt of raw) mt.dispose();
      } else if (raw) {
        raw.dispose();
      }
    }
  }

  public clearAllOnRespawn(): void {
    for (let i = this.active.length - 1; i >= 0; i--) {
      this.releaseMonsterResources(this.active[i]);
      this.group.remove(this.active[i].mount);
      this.active.splice(i, 1);
    }
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      this.group.remove(this.bolts[i].mesh);
      this.bolts.splice(i, 1);
    }
  }

  public update(
    dt: number,
    timeOfDay: number,
    heroPos: THREE.Vector3,
    heroDodging: boolean,
    obstacles: readonly CylinderObstacle[],
    buildings: readonly PlacedStructureRecord[],
    purified: readonly PurifiedSanctuary[],
    callbacks: {
      onHeroHit: (dmg: number, attackerX: number, attackerZ: number) => void;
      onDropLoot: (kind: DropVisualKind, amount: number, x: number, y: number, z: number) => void;
      onMissionKill: (missionId: string) => void;
      onMonsterAttackSound: (ranged: boolean) => void;
    },
    obstacleGrid?: SpatialHash2D<CylinderObstacle>
  ): void {
    const nightActive = isNightSpawnWindow(timeOfDay);
    const dawnBurn = isDawnBurnWindow(timeOfDay);

    // 1. Natural Night Roamer Spawning (19:30 -> 05:30)
    if (nightActive) {
      this.spawnTimer -= dt;
      const naturalCount = this.active.filter((m) => !m.missionId).length;
      const heroSafe = this.isBlockedBySanctuary(heroPos.x, heroPos.z, buildings, purified).blocked;
      if (this.spawnTimer <= 0 && naturalCount < this.maxNaturalMonsters && !heroSafe && this.templates.size > 0) {
        this.spawnTimer = 5.2;
        const pool: MonsterSpecies[] = [
          'skeleton_warrior',
          'skeleton_minion',
          'skeleton_rogue',
          'skeleton_mage',
          'wolf',
          'spider',
          'wasp',
        ];
        const pick = pool[Math.floor(Math.random() * pool.length)];
        for (let tries = 0; tries < 6; tries++) {
          const ang = Math.random() * Math.PI * 2;
          const rad = 20 + Math.random() * 24;
          const sx = heroPos.x + Math.cos(ang) * rad;
          const sz = heroPos.z + Math.sin(ang) * rad;
          if (Math.hypot(sx, sz) > PLAYABLE_RADIUS - 22) continue;
          const s = sampleTerrain(sx, sz);
          if (s.height < WATER_LEVEL + 0.35 || s.streamMask > 0.3) continue;
          if (this.isBlockedBySanctuary(sx, sz, buildings, purified).blocked) continue;
          this.spawnMonster(pick, sx, sz, null);
          break;
        }
      }
    } else if (dawnBurn) {
      // Natural night monsters vanish gently at dawn
      for (let i = this.active.length - 1; i >= 0; i--) {
        const m = this.active[i];
        if (!m.missionId && !m.isDying) {
          m.isDying = true;
          m.deathTimer = 0.65;
          this.vfx.spawnMagicBurst(m.x, m.y + 0.9, m.z, 0xffe49e, 14, 3.6);
          this.playMonsterAnim(m, 'death');
        }
      }
    }

    // 2. Step Active Projectiles (Hero spark bolts + Skeleton Mage orbs)
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.life -= dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      b.mesh.position.set(b.x, b.y, b.z);
      b.mesh.rotation.y += dt * 9;

      let expired = b.life <= 0 || b.y < getWalkableHeight(b.x, b.z) - 0.1;
      if (!expired && b.fromHero) {
        for (let k = 0; k < this.active.length; k++) {
          const m = this.active[k];
          if (m.isDying) continue;
          if (Math.hypot(m.x - b.x, m.z - b.z) < 1.15 && Math.abs(m.y + 0.9 - b.y) < 1.4) {
            this.damageMonster(m, b.damage, b.vx, b.vz);
            expired = true;
            break;
          }
        }
      } else if (!expired && !b.fromHero) {
        if (!heroDodging && Math.hypot(heroPos.x - b.x, heroPos.z - b.z) < 0.85 && Math.abs(heroPos.y + 0.9 - b.y) < 1.35) {
          callbacks.onHeroHit(b.damage, b.x - b.vx, b.z - b.vz);
          expired = true;
        }
      }

      if (expired) {
        this.group.remove(b.mesh);
        this.bolts.splice(i, 1);
      }
    }

    // 3. Step All Active Monsters
    const useDirtyAnim = PERF_FLAGS.opt_dirty_uploads_anim_warmup;
    this.animTick++;
    const animTick = this.animTick;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const m = this.active[i];
      const cfg = MONSTER_CONFIGS[m.species];
      const mDx = m.x - heroPos.x;
      const mDz = m.z - heroPos.z;
      const mDistSq = mDx * mDx + mDz * mDz;
      if (useDirtyAnim && mDistSq > 35 * 35) {
        m.animAccum = (m.animAccum ?? 0) + dt;
        if (((i + animTick) & 1) === 0) {
          m.mixer.update(m.animAccum);
          m.animAccum = 0;
        }
      } else {
        m.animAccum = 0;
        m.mixer.update(dt);
      }

      // Visual flash update (white when damaged, crimson glow when telegraphing attack)
      if (m.hitFlashTimer > 0) {
        m.hitFlashTimer = Math.max(0, m.hitFlashTimer - dt);
        this.setMonsterEmissive(m, 0xffffff, 0.85 * (m.hitFlashTimer / 0.22));
      } else if (m.windupTimer > 0) {
        this.setMonsterEmissive(m, 0xff2e3d, 0.72);
      } else {
        this.setMonsterEmissive(m, 0, 0);
      }

      if (m.isDying) {
        m.deathTimer -= dt;
        m.x += m.kvx * dt;
        m.z += m.kvz * dt;
        m.kvx *= 0.85;
        m.kvz *= 0.85;
        m.mount.position.set(m.x, getWalkableHeight(m.x, m.z) + cfg.flyHeight, m.z);
        if (m.deathTimer <= 0) {
          this.releaseMonsterResources(m);
          this.group.remove(m.mount);
          this.active.splice(i, 1);
          this.vfx.spawnMagicBurst(m.x, m.y + 0.7, m.z, 0xd8c9ff, 12, 3.0);
          callbacks.onDropLoot('bones', 1, m.x, m.y + 0.4, m.z);
          if (Math.random() < 0.42) {
            callbacks.onDropLoot(Math.random() < 0.4 ? 'heart' : 'ore', 1, m.x + 0.3, m.y + 0.5, m.z - 0.2);
          }
          if (m.missionId) {
            callbacks.onMissionKill(m.missionId);
          }
        }
        continue;
      }

      // Apply knockback decay
      if (Math.abs(m.kvx) > 0.05 || Math.abs(m.kvz) > 0.05) {
        m.x += m.kvx * dt;
        m.z += m.kvz * dt;
        m.kvx *= Math.pow(0.03, dt);
        m.kvz *= Math.pow(0.03, dt);
      }

      if (m.actionTimer > 0) {
        m.actionTimer -= dt;
      }
      if (m.attackCooldown > 0) {
        m.attackCooldown -= dt;
      }

      const dx = heroPos.x - m.x;
      const dz = heroPos.z - m.z;
      const dist = Math.hypot(dx, dz);
      const targetYaw = Math.atan2(-dx, -dz);
      m.yaw = wrapAngle(m.yaw + wrapAngle(targetYaw - m.yaw) * (1 - Math.exp(-8.5 * dt)));
      m.mount.rotation.y = m.yaw;

      const sancCheck = this.isBlockedBySanctuary(m.x, m.z, buildings, purified);
      if (sancCheck.blocked) {
        // Repel cleanly from illuminated Sanctuary boundaries
        m.x += sancCheck.pushX * cfg.speed * 1.35 * dt;
        m.z += sancCheck.pushZ * cfg.speed * 1.35 * dt;
        m.windupTimer = 0;
        if (m.actionTimer <= 0) this.playMonsterAnim(m, 'idle');
      } else if (m.windupTimer > 0) {
        m.windupTimer -= dt;
        if (m.windupTimer <= 0 && !m.windupCommitted) {
          m.windupCommitted = true;
          if (cfg.ranged) {
            callbacks.onMonsterAttackSound(true);
            const bolt = new THREE.Mesh(this.heroBoltGeo, this.enemyBoltMat);
            const bx = m.x;
            const by = m.y + 1.25;
            const bz = m.z;
            bolt.position.set(bx, by, bz);
            this.group.add(bolt);
            const bDirX = heroPos.x - bx;
            const bDirY = heroPos.y + 0.9 - by;
            const bDirZ = heroPos.z - bz;
            const bLen = Math.hypot(bDirX, bDirY, bDirZ) || 1;
            const spd = 10.5;
            this.bolts.push({
              fromHero: false,
              mesh: bolt,
              x: bx,
              y: by,
              z: bz,
              vx: (bDirX / bLen) * spd,
              vy: (bDirY / bLen) * spd,
              vz: (bDirZ / bLen) * spd,
              damage: cfg.damage,
              life: 2.2,
            });
          } else if (dist <= cfg.attackRange + 0.95 && !heroDodging) {
            callbacks.onMonsterAttackSound(false);
            callbacks.onHeroHit(cfg.damage, m.x, m.z);
          }
          m.attackCooldown = cfg.ranged ? 2.4 : 1.65;
        }
      } else if (dist <= cfg.attackRange && m.attackCooldown <= 0 && m.actionTimer <= 0) {
        // Begin telegraphed attack strike
        m.windupTimer = 0.42;
        m.windupCommitted = false;
        m.actionTimer = 0.65;
        this.playMonsterAnim(m, 'attack');
      } else if (dist > cfg.attackRange * 0.85 && m.actionTimer <= 0) {
        // Pursue hero cleanly while steering gently around trees/fences
        const inv = 1 / Math.max(0.1, dist);
        let nx = m.x + dx * inv * cfg.speed * dt;
        let nz = m.z + dz * inv * cfg.speed * dt;

        // Avoid stepping inside Sanctuary if hero stands right inside edge
        if (!this.isBlockedBySanctuary(nx, nz, buildings, purified).blocked) {
          const nearObs =
            PERF_FLAGS.opt_height_spatial_worker && obstacleGrid
              ? obstacleGrid.queryRadius(nx, nz, 4.5, _nearMonsterObstacles)
              : obstacles;
          for (let k = 0; k < nearObs.length; k++) {
            const ob = nearObs[k];
            const odx = nx - ob.x;
            const odz = nz - ob.z;
            const minD = ob.radius + 0.55;
            const dSq = odx * odx + odz * odz;
            if (dSq < minD * minD && dSq > 1e-4) {
              const d = Math.sqrt(dSq);
              const push = minD - d;
              nx += (odx / d) * push;
              nz += (odz / d) * push;
            }
          }
          const ny = getWalkableHeight(nx, nz);
          if (ny > WATER_LEVEL + 0.05 || cfg.flyHeight > 0) {
            m.x = nx;
            m.z = nz;
          }
        }
        this.playMonsterAnim(m, cfg.speed >= 5.0 ? 'run' : 'walk');
      } else if (m.actionTimer <= 0) {
        this.playMonsterAnim(m, 'idle');
      }

      const groundY = getWalkableHeight(m.x, m.z) + cfg.flyHeight;
      m.y = damp(m.y, groundY, 12, dt);
      m.mount.position.set(m.x, m.y, m.z);
    }
  }

  private setMonsterEmissive(m: ActiveMonster, hex: number, intensity: number): void {
    for (let i = 0; i < m.meshes.length; i++) {
      const raw = m.meshes[i].material;
      const mats: THREE.Material[] = Array.isArray(raw) ? raw : [raw];
      for (const mat of mats) {
        if (mat instanceof THREE.MeshStandardMaterial) {
          if (intensity > 0.01) {
            mat.emissive.setHex(hex);
            mat.emissiveIntensity = intensity;
          } else {
            mat.emissive.setHex((mat.userData.baseEmissive as number) ?? 0x000000);
            mat.emissiveIntensity = (mat.userData.baseEmissiveIntensity as number) ?? 0;
          }
        }
      }
    }
  }

  public getDebugAudit(): Array<{ species: MonsterSpecies; clips: string[] }> {
    const out: Array<{ species: MonsterSpecies; clips: string[] }> = [];
    for (const [species, tpl] of this.templates) {
      out.push({ species, clips: tpl.animations.map((a) => a.name) });
    }
    return out;
  }

  public dispose(): void {
    this.clearAllOnRespawn();
    this.bag.dispose();
  }
}
