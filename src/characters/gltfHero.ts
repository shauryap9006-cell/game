import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { HeldItemVisualKind, HeroId } from '../core/types';
import { PERF_FLAGS } from '../core/perfFlags';
import { createConfiguredGltfLoader, loadSharedGltf } from '../utils/gltfLoader';

export type HeroGltfAnimKey =
  | 'idle'
  | 'walk'
  | 'run'
  | 'jump'
  | 'fall'
  | 'roll'
  | 'duck'
  | 'chop'
  | 'slash'
  | 'cast'
  | 'pickup'
  | 'hit'
  | 'death';

export type HeroActionKey = 'chop' | 'slash' | 'cast' | 'pickup' | 'hit' | 'death';

export interface HeroAnimStateInput {
  speed: number;
  vy: number;
  grounded: boolean;
  isSprinting: boolean;
  isGliding: boolean;
  isCrouching: boolean;
  isSwimming?: boolean;
  rollTimer: number;
  slopePitch: number;
  slopeRoll: number;
  landSquash: number;
  justJumped: boolean;
}

interface ExternalHeroConfig {
  url: string;
  targetHeight: number;
  yawOffset: number;
  hiddenNodes: readonly string[];
  toolScale: number;
  toolOffset: [number, number, number];
  toolRotation: [number, number, number];
}

const KAYKIT_HIDDEN_WEAPON_AND_CAPE_NODES: readonly string[] = [
  'Spellbook',
  'Spellbook_open',
  '1H_Wand',
  '2H_Staff',
  'Mage_Cape',
  'Knife',
  'Knife_Offhand',
  '1H_Crossbow',
  '2H_Crossbow',
  'Throwable',
  'Rogue_Cape',
  '1H_Sword',
  '2H_Sword',
  '1H_Sword_Offhand',
  'Badge_Shield',
  'Rectangle_Shield',
  'Round_Shield',
  'Spike_Shield',
  'Knight_Cape',
  '1H_Axe',
  '2H_Axe',
  '1H_Axe_Offhand',
  'Barbarian_Round_Shield',
  'Mug',
  'Barbarian_Cape',
];

export const HERO_CONFIGS: Record<HeroId, ExternalHeroConfig> = {
  ranger: {
    url: '/models/heroes/ranger.glb',
    targetHeight: 1.74,
    yawOffset: Math.PI,
    hiddenNodes: KAYKIT_HIDDEN_WEAPON_AND_CAPE_NODES,
    toolScale: 1.15,
    toolOffset: [0, 0.02, 0],
    toolRotation: [0, 0, 0.52],
  },
  mage: {
    url: '/models/heroes/mage.glb',
    targetHeight: 2.02,
    yawOffset: Math.PI,
    hiddenNodes: KAYKIT_HIDDEN_WEAPON_AND_CAPE_NODES,
    toolScale: 1.15,
    toolOffset: [0, 0.02, 0],
    toolRotation: [0, 0, 0.52],
  },
  knight: {
    url: '/models/heroes/knight.glb',
    targetHeight: 1.88,
    yawOffset: Math.PI,
    hiddenNodes: KAYKIT_HIDDEN_WEAPON_AND_CAPE_NODES,
    toolScale: 1.18,
    toolOffset: [0, 0.02, 0],
    toolRotation: [0, 0, 0.52],
  },
  barbarian: {
    url: '/models/heroes/barbarian.glb',
    targetHeight: 1.88,
    yawOffset: Math.PI,
    hiddenNodes: KAYKIT_HIDDEN_WEAPON_AND_CAPE_NODES,
    toolScale: 1.2,
    toolOffset: [0, 0.02, 0],
    toolRotation: [0, 0, 0.52],
  },
  traveler: {
    url: '/models/heroes/traveler.glb',
    targetHeight: 1.70,
    yawOffset: Math.PI,
    hiddenNodes: [],
    toolScale: 0.011,
    toolOffset: [0, 0.0002, 0],
    toolRotation: [1.35, 0, -0.35],
  },
  mascot: {
    url: '/models/heroes/mascot.glb',
    targetHeight: 1.56,
    yawOffset: Math.PI,
    hiddenNodes: [],
    toolScale: 0.011,
    toolOffset: [0, 0.0002, 0],
    toolRotation: [1.35, 0, 0],
  },
};

const TOOL_URLS: Record<HeldItemVisualKind, string> = {
  axe: '/models/items/axe.glb',
  sword: '/models/items/sword.glb',
  scythe: '/models/items/scythe.glb',
  torch: '/models/items/torch.glb',
  wand: '/models/items/staff_wand.glb',
  hammer: '/models/items/hammer.glb',
};

export interface LoadedGltfHero {
  id: HeroId;
  mount: THREE.Group;
  scaleHolder: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<HeroGltfAnimKey, THREE.AnimationAction>>;
  currentKey: HeroGltfAnimKey | null;
  actionOverride: { key: HeroActionKey; timer: number; duration: number } | null;
  handSocket: THREE.Object3D | null;
  toolGroup: THREE.Group;
  activeToolVisual: HeldItemVisualKind | null;
  groundMinY: number;
  meshes: THREE.Mesh[];
  setToolVisual: (kind: HeldItemVisualKind | null) => void;
  triggerAction: (key: HeroActionKey, duration?: number) => void;
  setFlash: (amount: number) => void;
  dispose: () => void;
}

function findClip(clips: THREE.AnimationClip[], names: readonly string[]): THREE.AnimationClip | undefined {
  for (const name of names) {
    const exact = THREE.AnimationClip.findByName(clips, name);
    if (exact) return exact;
  }
  const lowerNames = names.map((n) => n.toLowerCase());
  return clips.find((clip) => {
    const low = clip.name.toLowerCase();
    return lowerNames.some((n) => low === n || low.endsWith('|' + n));
  });
}

function hideNodesByName(root: THREE.Object3D, hiddenNodes: readonly string[]): void {
  if (hiddenNodes.length === 0) return;
  const hideSet = new Set(hiddenNodes);
  root.traverse((obj) => {
    if (obj.name && hideSet.has(obj.name)) {
      obj.visible = false;
    }
  });
}

function isObjectAndAncestorsVisible(obj: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

function computeVisibleDeformedBounds(root: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry || !isObjectAndAncestorsVisible(mesh)) return;
    const posAttr = mesh.geometry.getAttribute('position');
    if (!posAttr) return;
    for (let i = 0; i < posAttr.count; i++) {
      mesh.getVertexPosition(i, v);
      v.applyMatrix4(mesh.matrixWorld);
      box.expandByPoint(v);
    }
  });
  return box;
}

function configureHeroHierarchy(
  root: THREE.Object3D,
  hiddenNodes: readonly string[],
  bag: Set<{ dispose: () => void }>,
  outMeshes: THREE.Mesh[]
): void {
  hideNodesByName(root, hiddenNodes);
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (!isObjectAndAncestorsVisible(mesh)) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (PERF_FLAGS.opt_draw_batching_culling) {
      mesh.geometry?.computeBoundingSphere();
      if (mesh.geometry?.boundingSphere) {
        mesh.geometry.boundingSphere.radius *= 1.45;
      }
      mesh.frustumCulled = true;
    } else {
      mesh.frustumCulled = false;
    }
    outMeshes.push(mesh);
    if (mesh.geometry && !mesh.geometry.userData?.sharedCached) bag.add(mesh.geometry);

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const clonedMats: THREE.Material[] = [];
    for (const orig of mats) {
      if (!orig) continue;
      const mat = orig.clone();
      bag.add(mat);
      if (mat instanceof THREE.MeshStandardMaterial) {
        if (!mat.vertexColors && !mat.map) {
          mat.color.setRGB(
            Math.min(1, Math.pow(Math.max(0, mat.color.r), 0.66) * 1.22),
            Math.min(1, Math.pow(Math.max(0, mat.color.g), 0.66) * 1.22),
            Math.min(1, Math.pow(Math.max(0, mat.color.b), 0.66) * 1.22)
          );
          if (!/eye|pupil|black/i.test(mat.name)) {
            mat.emissive.copy(mat.color).multiplyScalar(0.14);
            mat.emissiveIntensity = 1.0;
          }
        } else if (mat.map) {
          mat.color.setRGB(1.08, 1.08, 1.08);
        }
        mat.userData.baseEmissive = mat.emissive.getHex();
        mat.userData.baseEmissiveIntensity = mat.emissiveIntensity;
        mat.metalness = Math.min(mat.metalness, 0.06);
        mat.roughness = Math.max(mat.roughness, 0.80);
        mat.envMapIntensity = 0.78;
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

function findHandSocket(root: THREE.Object3D): THREE.Object3D | null {
  for (const name of ['handslotr', 'handslot.r', 'FistR', 'Fist.R', 'handr', 'hand.r']) {
    const found = root.getObjectByName(name);
    if (found) return found;
  }
  return null;
}

const toolTemplateCache = new Map<HeldItemVisualKind, Promise<THREE.Object3D>>();

function getToolTemplate(kind: HeldItemVisualKind): Promise<THREE.Object3D> {
  let pending = toolTemplateCache.get(kind);
  if (!pending) {
    const loader = createConfiguredGltfLoader();
    pending = (PERF_FLAGS.opt_ktx2_asset_cache
      ? loadSharedGltf(TOOL_URLS[kind], loader)
      : loader.loadAsync(TOOL_URLS[kind])
    ).then((gltf) => {
      const box = new THREE.Box3().setFromObject(gltf.scene);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(0.001, size.x, size.y, size.z);
      const norm = 1.0 / maxDim;
      const wrapper = new THREE.Group();
      const inner = new THREE.Group();
      inner.scale.setScalar(norm);
      inner.position.set(0, -box.min.y * norm - 0.18, 0);
      inner.add(gltf.scene);
      wrapper.add(inner);
      wrapper.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = true;
        m.receiveShadow = false;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        const clonedMats: THREE.Material[] = [];
        for (const orig of mats) {
          if (!orig) continue;
          const mat = orig.clone();
          if (mat instanceof THREE.MeshStandardMaterial) {
            mat.metalness = Math.min(mat.metalness, 0.15);
            mat.roughness = Math.max(mat.roughness, 0.72);
            if (kind === 'torch') {
              mat.emissive.setHex(0xff9b38);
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
      return wrapper;
    });
    toolTemplateCache.set(kind, pending);
  }
  return pending;
}

const templateCache = new Map<
  HeroId,
  Promise<{
    scene: THREE.Object3D;
    animations: THREE.AnimationClip[];
    scale: number;
    offset: THREE.Vector3;
    groundMinY: number;
    cfg: ExternalHeroConfig;
  }>
>();

const heroLruOrder: HeroId[] = [];
const MAX_CACHED_HERO_TEMPLATES = 2;

export async function createGltfHeroRig(id: HeroId): Promise<LoadedGltfHero> {
  const touchLru = (heroId: HeroId) => {
    const idx = heroLruOrder.indexOf(heroId);
    if (idx !== -1) heroLruOrder.splice(idx, 1);
    heroLruOrder.push(heroId);
    if (PERF_FLAGS.opt_ktx2_asset_cache && heroLruOrder.length > MAX_CACHED_HERO_TEMPLATES) {
      const oldest = heroLruOrder.shift();
      if (oldest && oldest !== heroId) {
        // Evict normalized wrapper reference without disposing shared GLTF GPU buffers still used by active rigs
        templateCache.delete(oldest);
      }
    }
  };

  let pending = templateCache.get(id);
  if (!pending) {
    const cfg = HERO_CONFIGS[id];
    const loader = createConfiguredGltfLoader();
    const rawLoader = PERF_FLAGS.opt_ktx2_asset_cache
      ? loadSharedGltf(cfg.url, loader)
      : loader.loadAsync(cfg.url);
    pending = rawLoader.then((gltf) => {
      const scene = gltf.scene;
      hideNodesByName(scene, cfg.hiddenNodes);
      const tmpMixer = new THREE.AnimationMixer(scene);
      const sampleClip = findClip(gltf.animations, ['Idle', 'Unarmed_Idle']) ?? gltf.animations[0];
      if (sampleClip) {
        tmpMixer.clipAction(sampleClip).play();
        tmpMixer.update(0);
      }
      scene.updateMatrixWorld(true);
      const box = computeVisibleDeformedBounds(scene);
      if (box.isEmpty()) {
        box.setFromObject(scene);
      }
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const scale = cfg.targetHeight / Math.max(0.0005, size.y);
      const offset = new THREE.Vector3(-center.x * scale, -box.min.y * scale, -center.z * scale);
      tmpMixer.stopAllAction();
      tmpMixer.uncacheRoot(scene);
      return { scene, animations: gltf.animations, scale, offset, groundMinY: box.min.y * scale + offset.y, cfg };
    });
    templateCache.set(id, pending);
  }
  touchLru(id);

  const tpl = await pending;
  const bag = new Set<{ dispose: () => void }>();
  const meshes: THREE.Mesh[] = [];
  const clone = SkeletonUtils.clone(tpl.scene);
  configureHeroHierarchy(clone, tpl.cfg.hiddenNodes, bag, meshes);

  const scaleHolder = new THREE.Group();
  scaleHolder.scale.setScalar(tpl.scale);
  scaleHolder.position.copy(tpl.offset);
  scaleHolder.add(clone);

  const mount = new THREE.Group();
  mount.rotation.y = tpl.cfg.yawOffset;
  mount.add(scaleHolder);

  const handSocket = findHandSocket(clone);
  const toolGroup = new THREE.Group();
  toolGroup.position.set(...tpl.cfg.toolOffset);
  toolGroup.rotation.set(...tpl.cfg.toolRotation);
  toolGroup.scale.setScalar(tpl.cfg.toolScale);
  if (handSocket) {
    handSocket.add(toolGroup);
  } else {
    scaleHolder.add(toolGroup);
  }

  const mixer = new THREE.AnimationMixer(clone);
  const idle = findClip(tpl.animations, ['Idle', 'Unarmed_Idle']);
  const walk = findClip(tpl.animations, ['Walk', 'Walking_A', 'Walking_B']) ?? idle;
  const run = findClip(tpl.animations, ['Run', 'Running_A', 'Running_B']) ?? walk;
  const jump = findClip(tpl.animations, ['Jump', 'Jump_Start', 'Jump_Full_Short', 'Roll']) ?? run;
  const fall = findClip(tpl.animations, ['Jump_Idle', 'Run', 'Running_A']) ?? jump;
  const roll = findClip(tpl.animations, ['Roll', 'Dodge_Forward', 'Duck']) ?? run;
  const duck = findClip(tpl.animations, ['Duck', 'Sit_Floor_Idle', 'Idle']) ?? idle;
  const chop =
    findClip(tpl.animations, ['1H_Melee_Attack_Chop', 'Dagger_Attack', 'Punch', '2H_Melee_Attack_Spin']) ?? run;
  const slash =
    findClip(tpl.animations, ['1H_Melee_Attack_Slice_Diagonal', '1H_Melee_Attack_Slice_Horizontal', 'Dagger_Attack2', 'Punch']) ??
    chop;
  const cast =
    findClip(tpl.animations, ['Spellcast_Shoot', 'Spellcast_Raise', 'Dagger_Attack', 'Punch']) ?? slash;
  const pickup = findClip(tpl.animations, ['PickUp', 'Interact', 'Yes', 'Duck']) ?? idle;
  const hit = findClip(tpl.animations, ['Hit_A', 'RecieveHit', 'HitReact']) ?? idle;
  const death = findClip(tpl.animations, ['Death_A', 'Death']) ?? hit;

  const mapClip = (clip: THREE.AnimationClip | undefined, loopOnce = false): THREE.AnimationAction | undefined => {
    if (!clip) return undefined;
    const act = mixer.clipAction(clip);
    if (loopOnce) {
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
    }
    return act;
  };

  const actions: Partial<Record<HeroGltfAnimKey, THREE.AnimationAction>> = {
    idle: mapClip(idle),
    walk: mapClip(walk),
    run: mapClip(run),
    jump: mapClip(jump),
    fall: mapClip(fall),
    roll: mapClip(roll),
    duck: mapClip(duck),
    chop: mapClip(chop, true),
    slash: mapClip(slash, true),
    cast: mapClip(cast, true),
    pickup: mapClip(pickup, true),
    hit: mapClip(hit, true),
    death: mapClip(death, true),
  };

  if (actions.idle) {
    actions.idle.play();
    mixer.update(0.016);
    clone.updateMatrixWorld(true);
  }

  let currentToolVisual: HeldItemVisualKind | null = null;
  let toolReqSeq = 0;

  const setToolVisual = (kind: HeldItemVisualKind | null) => {
    if (kind === currentToolVisual) return;
    currentToolVisual = kind;
    toolGroup.clear();
    if (!kind) return;
    const seq = ++toolReqSeq;
    void getToolTemplate(kind).then((tplTool) => {
      if (seq !== toolReqSeq || currentToolVisual !== kind) return;
      toolGroup.clear();
      const inst = tplTool.clone(true);
      toolGroup.add(inst);
    });
  };

  const rig: LoadedGltfHero = {
    id,
    mount,
    scaleHolder,
    mixer,
    actions,
    currentKey: actions.idle ? 'idle' : null,
    actionOverride: null,
    handSocket,
    toolGroup,
    get activeToolVisual() {
      return currentToolVisual;
    },
    groundMinY: tpl.groundMinY,
    meshes,
    setToolVisual,
    triggerAction: (key, duration) => {
      const defDur = key === 'death' ? 1.2 : key === 'hit' ? 0.34 : key === 'pickup' ? 0.38 : 0.42;
      rig.actionOverride = { key, timer: duration ?? defDur, duration: duration ?? defDur };
      const act = rig.actions[key];
      if (act) {
        const prev = rig.currentKey ? rig.actions[rig.currentKey] : undefined;
        act.reset().setEffectiveTimeScale(key === 'hit' || key === 'chop' ? 1.35 : 1.15).setEffectiveWeight(1).play();
        if (prev && prev !== act) {
          prev.crossFadeTo(act, 0.08, false);
        }
        rig.currentKey = key;
      }
    },
    setFlash: (amount) => {
      for (let i = 0; i < meshes.length; i++) {
        const rawMat = meshes[i].material;
        const matList: THREE.Material[] = Array.isArray(rawMat) ? rawMat : [rawMat];
        for (const m of matList) {
          if (m instanceof THREE.MeshStandardMaterial) {
            if (amount > 0.01) {
              m.emissive.setHex(0xffffff);
              m.emissiveIntensity = 0.65 * amount;
            } else {
              m.emissive.setHex((m.userData.baseEmissive as number) ?? 0x000000);
              m.emissiveIntensity = (m.userData.baseEmissiveIntensity as number) ?? 0;
            }
          }
        }
      }
    },
    dispose: () => {
      mixer.stopAllAction();
      mixer.uncacheRoot(clone);
      for (const item of bag) item.dispose();
      bag.clear();
    },
  };

  // Preload default starter tool quietly
  setToolVisual('axe');
  return rig;
}

export function stepGltfHero(rig: LoadedGltfHero, dt: number, anim: HeroAnimStateInput): void {
  if (rig.actionOverride) {
    rig.actionOverride.timer -= dt;
    // Slight procedural forward lunge on chop/slash/cast so even quick hits feel weightier
    const p = 1 - Math.max(0, rig.actionOverride.timer / rig.actionOverride.duration);
    if (rig.actionOverride.key === 'chop' || rig.actionOverride.key === 'slash') {
      rig.mount.rotation.x = Math.sin(p * Math.PI) * 0.16;
    } else if (rig.actionOverride.key === 'hit') {
      rig.mount.rotation.x = -Math.sin(p * Math.PI) * 0.2;
    }
    if (rig.actionOverride.timer <= 0) {
      rig.actionOverride = null;
      rig.mount.rotation.x = 0;
    } else {
      rig.mixer.update(dt);
      return;
    }
  } else {
    rig.mount.rotation.x = 0;
  }

  let targetKey: HeroGltfAnimKey = 'idle';
  if (anim.rollTimer > 0) {
    targetKey = 'roll';
  } else if (!anim.grounded) {
    targetKey = anim.vy > 1.2 && !anim.isGliding ? 'jump' : 'fall';
  } else if (anim.isSwimming) {
    targetKey = anim.speed > 0.4 ? 'walk' : 'idle';
  } else if (anim.isCrouching && anim.speed < 0.35) {
    targetKey = 'duck';
  } else if (anim.speed > 6.2 || (anim.isSprinting && anim.speed > 2.0)) {
    targetKey = 'run';
  } else if (anim.speed > 0.25) {
    targetKey = 'walk';
  }

  const nextAction = rig.actions[targetKey] ?? rig.actions.idle;
  if (nextAction) {
    if (rig.currentKey !== targetKey) {
      const prevAction = rig.currentKey ? rig.actions[rig.currentKey] : undefined;
      if (prevAction && prevAction !== nextAction) {
        nextAction.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
        prevAction.crossFadeTo(nextAction, 0.16, false);
      } else {
        nextAction.reset().play();
      }
      rig.currentKey = targetKey;
    }

    if (targetKey === 'walk') {
      nextAction.timeScale = THREE.MathUtils.clamp(anim.speed / 4.2, 0.72, 1.55);
    } else if (targetKey === 'run') {
      nextAction.timeScale = THREE.MathUtils.clamp(anim.speed / 7.8, 0.85, 1.6);
    } else if (targetKey === 'roll') {
      nextAction.timeScale = 1.45;
    } else {
      nextAction.timeScale = 1.0;
    }
  }

  rig.mixer.update(dt);
}
