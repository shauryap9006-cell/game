import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { HeldItemVisualKind, HeroId, SitPhase } from '../core/types';
import { PERF_FLAGS } from '../core/perfFlags';
import { createConfiguredGltfLoader, loadSharedGltf } from '../utils/gltfLoader';
import { getWalkableHeight } from '../utils/noise';
import { clamp, damp, wrapAngle } from '../utils/random';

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
  | 'death'
  | 'benchSitDown'
  | 'benchSitIdle'
  | 'benchStandUp'
  | 'groundSitDown'
  | 'groundSitIdle'
  | 'groundStandUp';

export type HeroActionKey = 'chop' | 'slash' | 'cast' | 'pickup' | 'hit' | 'death';

export interface HeroAnimStateInput {
  speed: number;
  vy: number;
  grounded: boolean;
  isSprinting: boolean;
  isGliding: boolean;
  isCrouching: boolean;
  isSwimming?: boolean;
  hitStop?: boolean;
  sitPhase?: SitPhase;
  sitKind?: 'ground' | 'bench' | 'log' | 'pier' | 'step';
  seatTopY?: number;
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

export interface HeroLegChain {
  upper: THREE.Object3D;
  lower: THREE.Object3D;
  foot: THREE.Object3D;
  isSiblingFoot: boolean;
  restFootHeight: number;
  restFootLocalPos: THREE.Vector3;
  pinActive: boolean;
  pinX: number;
  pinZ: number;
  wasStance: boolean;
  lastStanceSlideM: number;
}

export interface HeroLocomotionRigState {
  pelvisBone: THREE.Object3D | null;
  spineBone: THREE.Object3D | null;
  restPelvisLocalY: number;
  leftLeg: HeroLegChain | null;
  rightLeg: HeroLegChain | null;
  isQuaternius: boolean;
  gaitPhi: number;
  prevSpeed: number;
  prevYaw: number;
  leanPitch: number;
  bankRoll: number;
  pelvisDrop: number;
  lastAppliedPelvisDeltaLocal: number;
  lastAppliedFootDeltaL: THREE.Vector3;
  lastAppliedFootDeltaR: THREE.Vector3;
  ikBlend: number;
  pendingFootstep: boolean;
  maxRecentSlideM: number;
  breathAction: THREE.AnimationAction | null;
  sitUndersideOffsetY: number;
  hasNativeGroundSit: boolean;
}

export interface LoadedGltfHero {
  id: HeroId;
  mount: THREE.Group;
  scaleHolder: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<HeroGltfAnimKey, THREE.AnimationAction>>;
  lowerActions: Partial<Record<'idle' | 'walk' | 'run', THREE.AnimationAction>>;
  upperActions: Partial<Record<'chop' | 'slash' | 'cast', THREE.AnimationAction>>;
  currentKey: HeroGltfAnimKey | null;
  currentLowerKey: 'idle' | 'walk' | 'run' | null;
  actionOverride: { key: HeroActionKey; timer: number; duration: number } | null;
  upperActionOverride: { key: 'chop' | 'slash' | 'cast'; timer: number; duration: number } | null;
  handSocket: THREE.Object3D | null;
  toolGroup: THREE.Group;
  activeToolVisual: HeldItemVisualKind | null;
  groundMinY: number;
  meshes: THREE.Mesh[];
  locomotion: HeroLocomotionRigState;
  setToolVisual: (kind: HeldItemVisualKind | null) => void;
  triggerAction: (key: HeroActionKey, duration?: number) => void;
  setFlash: (amount: number) => void;
  dispose: () => void;
}

const KAYKIT_UPPER_BONES = new Set([
  'spine',
  'chest',
  'head',
  'upperarml',
  'lowerarml',
  'wristl',
  'handl',
  'handslotl',
  'upperarmr',
  'lowerarmr',
  'wristr',
  'handr',
  'handslotr',
]);

const QUATERNIUS_UPPER_BONES = new Set([
  'abdomen',
  'torso',
  'neck',
  'head',
  'shoulderl',
  'upperarml',
  'lowerarml',
  'fistl',
  'fist1l',
  'fist2l',
  'thumb1l',
  'thumb2l',
  'shoulderr',
  'upperarmr',
  'lowerarmr',
  'fistr',
  'fist1r',
  'fist2r',
  'thumb1r',
  'thumb2r',
]);

function filterClipByBones(
  clip: THREE.AnimationClip,
  suffix: string,
  boneSet: Set<string>,
  keepMatches: boolean
): THREE.AnimationClip {
  const cloned = clip.clone();
  cloned.name = `${clip.name}_${suffix}`;
  cloned.tracks = cloned.tracks.filter((track) => {
    const dotIdx = track.name.indexOf('.');
    const rawBone = dotIdx >= 0 ? track.name.slice(0, dotIdx) : track.name;
    const matched = boneSet.has(rawBone.toLowerCase());
    return keepMatches ? matched : !matched;
  });
  return cloned;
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

function findFirstObject(root: THREE.Object3D, names: readonly string[]): THREE.Object3D | null {
  for (const n of names) {
    const obj = root.getObjectByName(n);
    if (obj) return obj;
  }
  return null;
}

function buildLegChain(
  root: THREE.Object3D,
  upperNames: readonly string[],
  lowerNames: readonly string[],
  footNames: readonly string[]
): HeroLegChain | null {
  const upper = findFirstObject(root, upperNames);
  const lower = findFirstObject(root, lowerNames);
  const foot = findFirstObject(root, footNames);
  if (!upper || !lower || !foot) return null;
  const footWp = new THREE.Vector3();
  const rootWp = new THREE.Vector3();
  foot.getWorldPosition(footWp);
  root.getWorldPosition(rootWp);
  return {
    upper,
    lower,
    foot,
    isSiblingFoot: foot.parent !== lower,
    restFootHeight: Math.max(0.02, footWp.y - rootWp.y),
    restFootLocalPos: foot.position.clone(),
    pinActive: false,
    pinX: 0,
    pinZ: 0,
    wasStance: false,
    lastStanceSlideM: 0,
  };
}

function createAdditiveBreathClip(spineBoneName: string): THREE.AnimationClip {
  const times = [0, 1.4, 2.8];
  const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0));
  const qIn = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.032, 0, 0));
  const rotTrack = new THREE.QuaternionKeyframeTrack(
    `${spineBoneName}.quaternion`,
    times,
    [q0.x, q0.y, q0.z, q0.w, qIn.x, qIn.y, qIn.z, qIn.w, q0.x, q0.y, q0.z, q0.w]
  );
  const clip = new THREE.AnimationClip('AdditiveBreath', 2.8, [rotTrack]);
  return THREE.AnimationUtils.makeClipAdditive(clip);
}

interface SynthesizedSitClips {
  benchDown: THREE.AnimationClip;
  benchIdle: THREE.AnimationClip;
  benchUp: THREE.AnimationClip;
  groundDown: THREE.AnimationClip;
  groundIdle: THREE.AnimationClip;
  groundUp: THREE.AnimationClip;
  sitUndersideOffsetY: number;
}

function buildProceduralSitClips(
  mount: THREE.Object3D,
  clone: THREE.Object3D,
  pelvisBone: THREE.Object3D | null,
  spineBone: THREE.Object3D | null,
  leftLeg: HeroLegChain | null,
  rightLeg: HeroLegChain | null
): SynthesizedSitClips {
  mount.updateMatrixWorld(true);
  const cloneQ = new THREE.Quaternion();
  clone.getWorldQuaternion(cloneQ);
  const rightW = new THREE.Vector3(1, 0, 0).applyQuaternion(cloneQ).normalize();
  const upW = new THREE.Vector3(0, 1, 0).applyQuaternion(cloneQ).normalize();

  const headBone = findFirstObject(clone, ['head', 'Head']);
  const armL = findFirstObject(clone, ['upperarml', 'UpperArmL']);
  const armR = findFirstObject(clone, ['upperarmr', 'UpperArmR']);
  const forearmL = findFirstObject(clone, ['lowerarml', 'LowerArmL']);
  const forearmR = findFirstObject(clone, ['lowerarmr', 'LowerArmR']);

  const boneList: THREE.Object3D[] = [];
  const pushUnique = (o: THREE.Object3D | null) => {
    if (o && !boneList.includes(o)) boneList.push(o);
  };
  pushUnique(pelvisBone);
  pushUnique(spineBone);
  pushUnique(headBone);
  if (leftLeg) {
    pushUnique(leftLeg.upper);
    pushUnique(leftLeg.lower);
    pushUnique(leftLeg.foot);
  }
  if (rightLeg) {
    pushUnique(rightLeg.upper);
    pushUnique(rightLeg.lower);
    pushUnique(rightLeg.foot);
  }
  pushUnique(armL);
  pushUnique(forearmL);
  pushUnique(armR);
  pushUnique(forearmR);

  // Snapshot standing Idle transforms so every bone is cleanly restored when sampling ends
  const idlePos = new Map<THREE.Object3D, THREE.Vector3>();
  const idleQuat = new Map<THREE.Object3D, THREE.Quaternion>();
  for (const b of boneList) {
    idlePos.set(b, b.position.clone());
    idleQuat.set(b, b.quaternion.clone());
  }

  const restoreIdle = () => {
    for (const b of boneList) {
      b.position.copy(idlePos.get(b)!);
      b.quaternion.copy(idleQuat.get(b)!);
    }
    mount.updateMatrixWorld(true);
  };

  const vTmp0 = new THREE.Vector3();
  const vTmp1 = new THREE.Vector3();
  const vTmp2 = new THREE.Vector3();
  const qTmpP = new THREE.Quaternion();
  const qTmpPInv = new THREE.Quaternion();
  const qDelta = new THREE.Quaternion();

  clone.getWorldPosition(vTmp0);
  const rootWorldY = vTmp0.y;
  let standingHipY = 0.72;
  let shinLen = 0.34;
  if (leftLeg) {
    leftLeg.upper.getWorldPosition(vTmp1);
    standingHipY = Math.max(0.24, vTmp1.y - rootWorldY);
    leftLeg.lower.getWorldPosition(vTmp1);
    leftLeg.foot.getWorldPosition(vTmp2);
    shinLen = Math.max(0.18, vTmp1.distanceTo(vTmp2));
  }

  const rotBoneWorld = (b: THREE.Object3D | null, axis: THREE.Vector3, angle: number) => {
    if (!b) return;
    qDelta.setFromAxisAngle(axis, angle);
    if (b.parent) {
      b.parent.getWorldQuaternion(qTmpP);
      qTmpPInv.copy(qTmpP).invert();
      b.quaternion.premultiply(qTmpP).premultiply(qDelta).premultiply(qTmpPInv);
    } else {
      b.quaternion.premultiply(qDelta);
    }
  };

  const moveBoneWorldDelta = (b: THREE.Object3D | null, dx: number, dy: number, dz: number) => {
    if (!b || !b.parent) return;
    b.updateMatrixWorld(true);
    b.getWorldPosition(vTmp1);
    vTmp2.set(vTmp1.x + dx, vTmp1.y + dy, vTmp1.z + dz);
    b.parent.worldToLocal(vTmp2);
    b.position.copy(vTmp2);
  };

  const snapSiblingFootBelowKnee = (leg: HeroLegChain | null, verticalRatio: number, fwdShift: number) => {
    if (!leg || !leg.isSiblingFoot || !leg.foot.parent) return;
    mount.updateMatrixWorld(true);
    leg.lower.getWorldPosition(vTmp1);
    leg.foot.getWorldPosition(vTmp2);
    const fwdW = new THREE.Vector3(0, 0, 1).applyQuaternion(cloneQ).normalize();
    const targetY = Math.max(rootWorldY + leg.restFootHeight, vTmp1.y - shinLen * verticalRatio);
    const desiredW = new THREE.Vector3(
      vTmp1.x + fwdW.x * fwdShift,
      targetY,
      vTmp1.z + fwdW.z * fwdShift
    );
    leg.foot.parent.worldToLocal(desiredW);
    leg.foot.position.copy(desiredW);
  };

  const samplePose = (): { pos: Map<THREE.Object3D, THREE.Vector3>; quat: Map<THREE.Object3D, THREE.Quaternion> } => {
    const pos = new Map<THREE.Object3D, THREE.Vector3>();
    const quat = new Map<THREE.Object3D, THREE.Quaternion>();
    for (const b of boneList) {
      pos.set(b, b.position.clone());
      quat.set(b, b.quaternion.clone());
    }
    return { pos, quat };
  };

  // --- Pose 1: Bench Sit (90-degree knees, hips aligned to underside above seat plank) ---
  restoreIdle();
  const benchDrop = standingHipY > 0.56 ? -(standingHipY - 0.56) : 0;
  const sitUndersideOffsetY = clamp(standingHipY + benchDrop - 0.085, 0.16, 0.54);
  if (Math.abs(benchDrop) > 0.002) {
    moveBoneWorldDelta(pelvisBone, 0, benchDrop, 0);
  }
  if (leftLeg) {
    rotBoneWorld(leftLeg.upper, rightW, -1.48);
    rotBoneWorld(leftLeg.upper, upW, 0.09);
  }
  if (rightLeg) {
    rotBoneWorld(rightLeg.upper, rightW, -1.48);
    rotBoneWorld(rightLeg.upper, upW, -0.09);
  }
  mount.updateMatrixWorld(true);
  if (leftLeg) rotBoneWorld(leftLeg.lower, rightW, 1.54);
  if (rightLeg) rotBoneWorld(rightLeg.lower, rightW, 1.54);
  mount.updateMatrixWorld(true);
  snapSiblingFootBelowKnee(leftLeg, 0.92, 0.04);
  snapSiblingFootBelowKnee(rightLeg, 0.92, 0.04);
  rotBoneWorld(spineBone, rightW, -0.04);
  rotBoneWorld(headBone, rightW, 0.04);
  rotBoneWorld(armL, rightW, -0.36);
  rotBoneWorld(armR, rightW, -0.36);
  mount.updateMatrixWorld(true);
  rotBoneWorld(forearmL, rightW, -0.52);
  rotBoneWorld(forearmR, rightW, -0.52);
  const benchPoseA = samplePose();

  // Gentle idle weight & look variation for bench loop midpoint
  rotBoneWorld(spineBone, rightW, -0.025);
  rotBoneWorld(headBone, upW, 0.07);
  const benchPoseB = samplePose();

  // --- Pose 2: Ground Sit (pelvis seated cleanly on dirt, extended V-legs with relaxed bent knees) ---
  restoreIdle();
  const groundDrop = standingHipY > 0.18 ? -(standingHipY - 0.15) : -0.10;
  moveBoneWorldDelta(pelvisBone, 0, groundDrop, 0);
  if (leftLeg) {
    rotBoneWorld(leftLeg.upper, rightW, -1.44);
    rotBoneWorld(leftLeg.upper, upW, 0.22);
  }
  if (rightLeg) {
    rotBoneWorld(rightLeg.upper, rightW, -1.44);
    rotBoneWorld(rightLeg.upper, upW, -0.22);
  }
  mount.updateMatrixWorld(true);
  if (leftLeg) rotBoneWorld(leftLeg.lower, rightW, 0.34);
  if (rightLeg) rotBoneWorld(rightLeg.lower, rightW, 0.34);
  mount.updateMatrixWorld(true);
  snapSiblingFootBelowKnee(leftLeg, 0.32, shinLen * 0.9);
  snapSiblingFootBelowKnee(rightLeg, 0.32, shinLen * 0.9);
  rotBoneWorld(spineBone, rightW, -0.06);
  rotBoneWorld(headBone, rightW, 0.06);
  rotBoneWorld(armL, rightW, -0.30);
  rotBoneWorld(armR, rightW, -0.30);
  mount.updateMatrixWorld(true);
  rotBoneWorld(forearmL, rightW, -0.56);
  rotBoneWorld(forearmR, rightW, -0.56);
  const groundPoseA = samplePose();

  rotBoneWorld(spineBone, rightW, -0.025);
  rotBoneWorld(headBone, upW, -0.07);
  const groundPoseB = samplePose();

  const idlePose = { pos: idlePos, quat: idleQuat };
  restoreIdle();

  const buildClipFromPoses = (
    name: string,
    times: number[],
    poses: Array<{ pos: Map<THREE.Object3D, THREE.Vector3>; quat: Map<THREE.Object3D, THREE.Quaternion> }>
  ): THREE.AnimationClip => {
    const tracks: THREE.KeyframeTrack[] = [];
    for (const b of boneList) {
      if (!b.name) continue;
      if (b === pelvisBone || (leftLeg?.isSiblingFoot && b === leftLeg.foot) || (rightLeg?.isSiblingFoot && b === rightLeg.foot)) {
        const pVals: number[] = [];
        for (const p of poses) {
          const pv = p.pos.get(b)!;
          pVals.push(pv.x, pv.y, pv.z);
        }
        tracks.push(new THREE.VectorKeyframeTrack(`${b.name}.position`, times, pVals));
      }
      const qVals: number[] = [];
      for (const p of poses) {
        const qv = p.quat.get(b)!;
        qVals.push(qv.x, qv.y, qv.z, qv.w);
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, times, qVals));
    }
    return new THREE.AnimationClip(name, times[times.length - 1], tracks);
  };

  return {
    benchDown: buildClipFromPoses('BenchSitDown', [0, 0.48], [idlePose, benchPoseA]),
    benchIdle: buildClipFromPoses('BenchSitIdle', [0, 1.8, 3.6], [benchPoseA, benchPoseB, benchPoseA]),
    benchUp: buildClipFromPoses('BenchStandUp', [0, 0.40], [benchPoseA, idlePose]),
    groundDown: buildClipFromPoses('GroundSitDown', [0, 0.50], [idlePose, groundPoseA]),
    groundIdle: buildClipFromPoses('GroundSitIdle', [0, 1.8, 3.6], [groundPoseA, groundPoseB, groundPoseA]),
    groundUp: buildClipFromPoses('GroundStandUp', [0, 0.42], [groundPoseA, idlePose]),
    sitUndersideOffsetY,
  };
}

const _ikTmpA = new THREE.Vector3();
const _ikTmpB = new THREE.Vector3();
const _ikTmpC = new THREE.Vector3();
const _ikDirCur = new THREE.Vector3();
const _ikDirDes = new THREE.Vector3();
const _ikAxis = new THREE.Vector3();
const _ikTargetW = new THREE.Vector3();
const _ikKneeW = new THREE.Vector3();
const _ikUpperW = new THREE.Vector3();
const _ikLowerW = new THREE.Vector3();
const _ikFootW = new THREE.Vector3();
const _ikParentQ = new THREE.Quaternion();
const _ikDeltaQ = new THREE.Quaternion();
const _ikTargetDeltaQ = new THREE.Quaternion();
const _ikEvalL = new THREE.Vector3();
const _ikEvalR = new THREE.Vector3();
const _ikFwdCopy = new THREE.Vector3();
const _ikSibCurW = new THREE.Vector3();
const _ikPelvisW = new THREE.Vector3();
const _ikPelvisDesiredW = new THREE.Vector3();

function solveTwoBoneLegIK(
  leg: HeroLegChain,
  targetWorld: THREE.Vector3,
  poleFwdWorld: THREE.Vector3,
  blend: number
): void {
  if (blend <= 0.005 || !leg.upper.parent || !leg.lower.parent) return;

  leg.upper.updateMatrixWorld(true);
  leg.upper.getWorldPosition(_ikUpperW);
  leg.lower.getWorldPosition(_ikLowerW);
  leg.foot.getWorldPosition(_ikFootW);

  const l1 = _ikUpperW.distanceTo(_ikLowerW);
  const l2 = leg.isSiblingFoot
    ? Math.max(0.06, _ikLowerW.distanceTo(_ikFootW))
    : Math.max(0.06, _ikLowerW.distanceTo(_ikFootW));
  if (l1 < 0.02 || l2 < 0.02) return;

  _ikTmpA.copy(targetWorld).sub(_ikUpperW);
  const maxReach = (l1 + l2) * 0.992;
  const minReach = Math.max(0.05, Math.abs(l1 - l2) + 0.025);
  let dist = _ikTmpA.length();
  if (dist < 1e-4) return;
  const clampedDist = clamp(dist, minReach, maxReach);
  _ikTmpA.multiplyScalar(clampedDist / dist);
  dist = clampedDist;

  // Law of cosines interior hip bend angle towards forward pole
  const cosAngle = clamp((l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), -1, 1);
  const hipBend = Math.acos(cosAngle);

  _ikDirDes.copy(_ikTmpA).divideScalar(dist); // unit hip->target
  // Build forward-facing orthogonal bend vector inside the leg sagittal plane
  _ikTmpB.copy(poleFwdWorld).addScaledVector(_ikDirDes, -poleFwdWorld.dot(_ikDirDes));
  if (_ikTmpB.lengthSq() < 1e-4) {
    _ikTmpB.set(0, 0, 1);
  }
  _ikTmpB.normalize();

  // Compute desired world knee position
  _ikKneeW
    .copy(_ikUpperW)
    .addScaledVector(_ikDirDes, Math.cos(hipBend) * l1)
    .addScaledVector(_ikTmpB, Math.sin(hipBend) * l1);

  // Rotate upper leg quaternion to aim at _ikKneeW
  _ikDirCur.copy(_ikLowerW).sub(_ikUpperW);
  const curLenU = _ikDirCur.length();
  if (curLenU > 1e-4) {
    _ikDirCur.multiplyScalar(1 / curLenU);
    _ikTmpC.copy(_ikKneeW).sub(_ikUpperW).normalize();
    _ikDeltaQ.setFromUnitVectors(_ikDirCur, _ikTmpC);
    if (blend < 0.999) {
      _ikTargetDeltaQ.identity().slerp(_ikDeltaQ, blend);
    } else {
      _ikTargetDeltaQ.copy(_ikDeltaQ);
    }
    leg.upper.parent.getWorldQuaternion(_ikParentQ);
    _ikAxis.set(0, 0, 0);
    leg.upper.quaternion.premultiply(_ikParentQ).premultiply(_ikTargetDeltaQ).premultiply(_ikParentQ.invert());
  }

  // Rotate lower leg quaternion (for child foot rigs) to aim shin towards targetWorld
  if (!leg.isSiblingFoot) {
    leg.upper.updateMatrixWorld(true);
    leg.lower.getWorldPosition(_ikLowerW);
    leg.foot.getWorldPosition(_ikFootW);
    _ikDirCur.copy(_ikFootW).sub(_ikLowerW);
    const curLenL = _ikDirCur.length();
    _ikTmpC.copy(targetWorld).sub(_ikLowerW);
    const desLenL = _ikTmpC.length();
    if (curLenL > 1e-4 && desLenL > 1e-4) {
      _ikDirCur.multiplyScalar(1 / curLenL);
      _ikTmpC.multiplyScalar(1 / desLenL);
      _ikDeltaQ.setFromUnitVectors(_ikDirCur, _ikTmpC);
      if (blend < 0.999) {
        _ikTargetDeltaQ.identity().slerp(_ikDeltaQ, blend);
      } else {
        _ikTargetDeltaQ.copy(_ikDeltaQ);
      }
      leg.lower.parent.getWorldQuaternion(_ikParentQ);
      leg.lower.quaternion.premultiply(_ikParentQ).premultiply(_ikTargetDeltaQ).premultiply(_ikParentQ.invert());
    }
  }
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

  const isQuaternius = id === 'traveler' || id === 'mascot';
  const upperSet = isQuaternius ? QUATERNIUS_UPPER_BONES : KAYKIT_UPPER_BONES;
  const nativeSitIdleClip = findClip(tpl.animations, ['Sit_Floor_Idle']);

  const lowerActions: Partial<Record<'idle' | 'walk' | 'run', THREE.AnimationAction>> = {};
  const upperActions: Partial<Record<'chop' | 'slash' | 'cast', THREE.AnimationAction>> = {};
  if (PERF_FLAGS.feat_anim_chopping_contact) {
    if (idle) lowerActions.idle = mapClip(filterClipByBones(idle, 'lower', upperSet, false));
    if (walk) lowerActions.walk = mapClip(filterClipByBones(walk, 'lower', upperSet, false));
    if (run) lowerActions.run = mapClip(filterClipByBones(run, 'lower', upperSet, false));
    if (chop) upperActions.chop = mapClip(filterClipByBones(chop, 'upper', upperSet, true), true);
    if (slash) upperActions.slash = mapClip(filterClipByBones(slash, 'upper', upperSet, true), true);
    if (cast) upperActions.cast = mapClip(filterClipByBones(cast, 'upper', upperSet, true), true);
  }

  if (actions.idle) {
    actions.idle.play();
    mixer.update(0.016);
    clone.updateMatrixWorld(true);
  }

  const pelvisBone = findFirstObject(clone, isQuaternius ? ['Body', 'Hips'] : ['hips', 'Hips']);
  const spineBone = findFirstObject(clone, isQuaternius ? ['Torso', 'Abdomen'] : ['chest', 'spine', 'Torso']);
  const restPelvisLocalY = pelvisBone ? pelvisBone.position.y : 0;
  const leftLeg = buildLegChain(
    clone,
    ['upperlegl', 'UpperLegL'],
    ['lowerlegl', 'LowerLegL'],
    ['footl', 'FootL']
  );
  const rightLeg = buildLegChain(
    clone,
    ['upperlegr', 'UpperLegR'],
    ['lowerlegr', 'LowerLegR'],
    ['footr', 'FootR']
  );

  let sitUndersideOffsetY = 0.42;
  if (PERF_FLAGS.feat_anim_smart_sitting) {
    const sitClips = buildProceduralSitClips(mount, clone, pelvisBone, spineBone, leftLeg, rightLeg);
    sitUndersideOffsetY = sitClips.sitUndersideOffsetY;
    actions.benchSitDown = mapClip(sitClips.benchDown, true);
    actions.benchSitIdle = mapClip(sitClips.benchIdle);
    actions.benchStandUp = mapClip(sitClips.benchUp, true);
    if (nativeSitIdleClip) {
      actions.groundSitIdle = mapClip(nativeSitIdleClip);
      actions.groundSitDown = mapClip(sitClips.groundDown, true);
      actions.groundStandUp = mapClip(sitClips.groundUp, true);
    } else {
      actions.groundSitDown = mapClip(sitClips.groundDown, true);
      actions.groundSitIdle = mapClip(sitClips.groundIdle);
      actions.groundStandUp = mapClip(sitClips.groundUp, true);
    }
    if (actions.idle) {
      actions.idle.reset().setEffectiveWeight(1).play();
      mixer.update(0.016);
      clone.updateMatrixWorld(true);
    }
  }

  let breathAction: THREE.AnimationAction | null = null;
  if (PERF_FLAGS.feat_anim_locomotion_ik && spineBone) {
    const breathClip = createAdditiveBreathClip(spineBone.name);
    breathAction = mixer.clipAction(breathClip, clone, THREE.AdditiveAnimationBlendMode);
    breathAction.setEffectiveWeight(0.55);
    breathAction.play();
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
    lowerActions,
    upperActions,
    currentKey: actions.idle ? 'idle' : null,
    currentLowerKey: null,
    actionOverride: null,
    upperActionOverride: null,
    handSocket,
    toolGroup,
    get activeToolVisual() {
      return currentToolVisual;
    },
    groundMinY: tpl.groundMinY,
    meshes,
    locomotion: {
      pelvisBone,
      spineBone,
      restPelvisLocalY,
      leftLeg,
      rightLeg,
      isQuaternius,
      gaitPhi: 0,
      prevSpeed: 0,
      prevYaw: 0,
      leanPitch: 0,
      bankRoll: 0,
      pelvisDrop: 0,
      lastAppliedPelvisDeltaLocal: 0,
      lastAppliedFootDeltaL: new THREE.Vector3(),
      lastAppliedFootDeltaR: new THREE.Vector3(),
      ikBlend: 1,
      pendingFootstep: false,
      maxRecentSlideM: 0,
      breathAction,
      sitUndersideOffsetY,
      hasNativeGroundSit: Boolean(nativeSitIdleClip),
    },
    setToolVisual,
    triggerAction: (key, duration) => {
      const useMasked =
        PERF_FLAGS.feat_anim_chopping_contact &&
        (key === 'chop' || key === 'slash' || key === 'cast') &&
        upperActions[key] !== undefined;
      if (useMasked) {
        const maskKey = key as 'chop' | 'slash' | 'cast';
        const upAct = upperActions[maskKey]!;
        const targetDur = duration ?? (maskKey === 'chop' ? 0.56 : 0.46);
        const clipDur = Math.max(0.1, upAct.getClip().duration);
        rig.upperActionOverride = { key: maskKey, timer: targetDur, duration: targetDur };

        // Pause full-body base track so lower-body IK + upper-body chop compose cleanly at full amplitude
        if (rig.currentKey && rig.actions[rig.currentKey]) {
          rig.actions[rig.currentKey]!.setEffectiveWeight(0);
          rig.actions[rig.currentKey]!.stop();
        }
        upAct.reset().setEffectiveTimeScale(clipDur / targetDur).setEffectiveWeight(1).play();
        const lowerKey: 'idle' | 'walk' | 'run' =
          rig.currentKey === 'run' ? 'run' : rig.currentKey === 'walk' ? 'walk' : 'idle';
        const lowAct = rig.lowerActions[lowerKey] ?? rig.lowerActions.idle;
        if (lowAct) {
          lowAct.reset().setEffectiveWeight(1).play();
          lowAct.time = rig.locomotion.gaitPhi * Math.max(0.1, lowAct.getClip().duration);
          rig.currentLowerKey = lowerKey;
        }
        return;
      }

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

export function stepGltfHero(
  rig: LoadedGltfHero,
  dt: number,
  anim: HeroAnimStateInput,
  worldPos?: THREE.Vector3,
  heroYaw = 0
): void {
  const useLocomotionIK = PERF_FLAGS.feat_anim_locomotion_ik;
  const loco = rig.locomotion;
  loco.pendingFootstep = false;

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
  } else if (!useLocomotionIK) {
    rig.mount.rotation.x = 0;
  }

  if (!useLocomotionIK) {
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
    return;
  }

  // Advanced phase-synced locomotion + turn banking/pitch + 2-bone stance-locked Leg IK
  const isSitClipPhase =
    PERF_FLAGS.feat_anim_smart_sitting &&
    (anim.sitPhase === 'sitDown' || anim.sitPhase === 'sitIdle' || anim.sitPhase === 'standUp');
  const isBenchSit = isSitClipPhase && anim.sitKind !== undefined && anim.sitKind !== 'ground';

  let targetKey: HeroGltfAnimKey = 'idle';
  if (isSitClipPhase) {
    if (isBenchSit) {
      targetKey =
        anim.sitPhase === 'sitDown'
          ? 'benchSitDown'
          : anim.sitPhase === 'sitIdle'
            ? 'benchSitIdle'
            : 'benchStandUp';
    } else if (loco.hasNativeGroundSit) {
      // KayKit ships native Sit_Floor_Idle; smoothly crossfade Idle <-> Sit_Floor_Idle without intermediate legs-out clip
      targetKey = anim.sitPhase === 'standUp' ? 'idle' : 'groundSitIdle';
    } else {
      targetKey =
        anim.sitPhase === 'sitDown'
          ? 'groundSitDown'
          : anim.sitPhase === 'sitIdle'
            ? 'groundSitIdle'
            : 'groundStandUp';
    }
  } else if (anim.rollTimer > 0) {
    targetKey = 'roll';
  } else if (!anim.grounded) {
    targetKey = anim.vy > 1.2 && !anim.isGliding ? 'jump' : 'fall';
  } else if (anim.isSwimming) {
    targetKey = anim.speed > 0.4 ? 'walk' : 'idle';
  } else if (anim.isCrouching && anim.speed < 0.35) {
    targetKey = 'duck';
  } else if (anim.speed > 3.6 || (anim.isSprinting && anim.speed > 1.8)) {
    targetKey = 'run';
  } else if (anim.speed > 0.22) {
    targetKey = 'walk';
  }

  // Track contralateral stance phase offset per rig family (KayKit run offset +0.18, Quaternius symmetric 0.04)
  const runPhaseOffset = loco.isQuaternius ? 0.04 : 0.18;
  const animDt = anim.hitStop ? dt * 0.06 : dt;

  if (rig.upperActionOverride) {
    rig.upperActionOverride.timer -= animDt;
    const upperKey = rig.upperActionOverride.key;
    const p = 1 - Math.max(0, rig.upperActionOverride.timer / rig.upperActionOverride.duration);
    const lowTarget: 'idle' | 'walk' | 'run' =
      targetKey === 'run' ? 'run' : targetKey === 'walk' ? 'walk' : 'idle';
    const lowAct = rig.lowerActions[lowTarget] ?? rig.lowerActions.idle;
    if (lowAct) {
      if (rig.currentLowerKey !== lowTarget) {
        const prevLow = rig.currentLowerKey ? rig.lowerActions[rig.currentLowerKey] : undefined;
        lowAct.reset().setEffectiveWeight(1).play();
        if (prevLow && prevLow !== lowAct) {
          prevLow.crossFadeTo(lowAct, 0.14, false);
        }
        rig.currentLowerKey = lowTarget;
      }
      lowAct.timeScale =
        lowTarget === 'walk'
          ? clamp(anim.speed / 1.9, 0.85, 1.65)
          : lowTarget === 'run'
            ? clamp(anim.speed / 3.95, 0.95, 1.85)
            : 1.0;
    }

    const upAct = rig.upperActions[upperKey];
    if (upAct) {
      upAct.timeScale = Math.max(0.1, upAct.getClip().duration) / rig.upperActionOverride.duration;
    }

    if (rig.upperActionOverride.timer <= 0) {
      if (upAct) upAct.stop();
      if (rig.currentLowerKey && rig.lowerActions[rig.currentLowerKey]) {
        rig.lowerActions[rig.currentLowerKey]!.stop();
      }
      rig.currentLowerKey = null;
      rig.upperActionOverride = null;
      const restoreAct = rig.actions[targetKey] ?? rig.actions.idle;
      if (restoreAct) {
        restoreAct.reset().setEffectiveWeight(1).play();
        if (targetKey === 'walk' || targetKey === 'run') {
          restoreAct.time = loco.gaitPhi * Math.max(0.1, restoreAct.getClip().duration);
        }
        rig.currentKey = targetKey;
      }
    }
    rig.locomotion.leanPitch = Math.sin(p * Math.PI) * (upperKey === 'chop' ? 0.14 : 0.08);
  }

  const nextAction = !rig.upperActionOverride ? (rig.actions[targetKey] ?? rig.actions.idle) : undefined;
  if (nextAction) {
    if (rig.currentKey !== targetKey) {
      const prevAction = rig.currentKey ? rig.actions[rig.currentKey] : undefined;
      if (prevAction && prevAction !== nextAction) {
        const wasLocomotion = rig.currentKey === 'walk' || rig.currentKey === 'run';
        const isLocomotion = targetKey === 'walk' || targetKey === 'run';
        nextAction.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
        if (wasLocomotion && isLocomotion) {
          const targetDur = Math.max(0.1, nextAction.getClip().duration);
          const shiftedPhi = (((loco.gaitPhi + (targetKey === 'run' ? runPhaseOffset : -runPhaseOffset)) % 1) + 1) % 1;
          nextAction.time = shiftedPhi * targetDur;
        }
        const wasSitToStand =
          rig.currentKey === 'benchStandUp' ||
          rig.currentKey === 'groundStandUp' ||
          (rig.currentKey === 'groundSitIdle' && targetKey === 'idle');
        const fadeSec = isSitClipPhase
          ? (anim.sitPhase === 'sitIdle' ? 0.10 : anim.sitPhase === 'sitDown' && loco.hasNativeGroundSit && !isBenchSit ? 0.36 : anim.sitPhase === 'standUp' && loco.hasNativeGroundSit && !isBenchSit ? 0.30 : 0.16)
          : wasSitToStand
            ? 0.22
            : targetKey === 'idle'
              ? 0.22
              : 0.15;
        prevAction.crossFadeTo(nextAction, fadeSec, false);
      } else {
        nextAction.reset().play();
      }
      rig.currentKey = targetKey;
    }

    if (targetKey === 'walk') {
      // Cruise walk calibrated ~2.5 m/s so feet match clip cadence without speed-skating
      nextAction.timeScale = clamp(anim.speed / 1.9, 0.85, 1.65);
    } else if (targetKey === 'run') {
      nextAction.timeScale = clamp(anim.speed / 3.95, 0.95, 1.85);
    } else if (targetKey === 'roll') {
      nextAction.timeScale = 1.45;
    } else {
      nextAction.timeScale = 1.0;
    }
  }

  // Secondary additive breathing scales slightly heavier on stop/idle and softens during high sprints
  if (loco.breathAction) {
    const breathWeight = isSitClipPhase ? 0.35 : targetKey === 'idle' ? 0.65 : targetKey === 'duck' ? 0.45 : 0.22;
    loco.breathAction.setEffectiveWeight(breathWeight);
    loco.breathAction.timeScale = anim.speed > 4.0 ? 1.45 : 1.0;
  }

  // Undo previous frame procedural bone deltas before mixer.update(dt) so clip hip bounce & foot tracks compose cleanly
  if (loco.pelvisBone) {
    loco.pelvisBone.position.y -= loco.lastAppliedPelvisDeltaLocal;
    loco.lastAppliedPelvisDeltaLocal = 0;
  }
  if (loco.leftLeg?.isSiblingFoot) {
    loco.leftLeg.foot.position.sub(loco.lastAppliedFootDeltaL);
    loco.lastAppliedFootDeltaL.set(0, 0, 0);
  }
  if (loco.rightLeg?.isSiblingFoot) {
    loco.rightLeg.foot.position.sub(loco.lastAppliedFootDeltaR);
    loco.lastAppliedFootDeltaR.set(0, 0, 0);
  }

  rig.mixer.update(animDt);

  // Align seated mount elevation cleanly to seat plank height (prevents hovering or clipping into benches/piers)
  let targetMountY = 0;
  if (isBenchSit && (anim.sitPhase === 'sitDown' || anim.sitPhase === 'sitIdle') && anim.seatTopY !== undefined && worldPos) {
    targetMountY = clamp((anim.seatTopY - worldPos.y) - loco.sitUndersideOffsetY, -0.56, 0.36);
  }
  rig.mount.position.y = damp(rig.mount.position.y, targetMountY, 14, dt);

  // Secondary momentum lean: forward pitch on acceleration, banking inward during sharp turns
  const accelHoriz = (anim.speed - loco.prevSpeed) / Math.max(0.008, dt);
  loco.prevSpeed = anim.speed;
  const yawDelta = wrapAngle(heroYaw - loco.prevYaw);
  loco.prevYaw = heroYaw;
  const turnRate = yawDelta / Math.max(0.008, dt);

  const desiredLeanPitch = isSitClipPhase
    ? 0
    : rig.upperActionOverride
      ? loco.leanPitch
      : anim.grounded && !anim.isSwimming && anim.rollTimer <= 0
        ? clamp(accelHoriz * 0.012 + (targetKey === 'run' ? 0.085 : 0.025) * clamp(anim.speed / 7.2, 0, 1), -0.10, 0.16)
        : 0;
  const desiredBankRoll =
    !isSitClipPhase && anim.grounded && !anim.isSwimming && anim.speed > 1.5
      ? clamp(turnRate * 0.036 * clamp(anim.speed / 6.0, 0, 1), -0.18, 0.18)
      : 0;

  loco.leanPitch = damp(loco.leanPitch, desiredLeanPitch, 10, dt);
  loco.bankRoll = damp(loco.bankRoll, desiredBankRoll, 9, dt);
  rig.mount.rotation.x = loco.leanPitch;
  rig.mount.rotation.z = loco.bankRoll;

  // Update normalized cyclic phase + trigger footsteps on true stance transitions
  const activeLocoAct = rig.upperActionOverride
    ? (rig.currentLowerKey ? rig.lowerActions[rig.currentLowerKey] : undefined)
    : nextAction;
  if ((targetKey === 'walk' || targetKey === 'run') && activeLocoAct) {
    const clipDur = Math.max(0.1, activeLocoAct.getClip().duration);
    loco.gaitPhi = (((activeLocoAct.time / clipDur) % 1) + 1) % 1;
  }

  const shouldIK =
    worldPos !== undefined &&
    anim.grounded &&
    !anim.isSwimming &&
    !anim.isCrouching &&
    !isSitClipPhase &&
    anim.rollTimer <= 0 &&
    !anim.isGliding;
  loco.ikBlend = damp(loco.ikBlend, shouldIK ? 1 : 0, shouldIK ? 16 : 22, dt);

  if (!worldPos || loco.ikBlend <= 0.01 || (!loco.leftLeg && !loco.rightLeg)) {
    if (loco.leftLeg) loco.leftLeg.pinActive = false;
    if (loco.rightLeg) loco.rightLeg.pinActive = false;
    return;
  }

  rig.mount.updateMatrixWorld(true);
  const rootY = worldPos.y;
  const fwdWorld = _ikTmpA.set(-Math.sin(heroYaw), 0, -Math.cos(heroYaw)).normalize();
  const stanceThresh = loco.isQuaternius ? 0.11 : 0.19;

  const evalFoot = (leg: HeroLegChain | null, outTarget: THREE.Vector3): number | null => {
    if (!leg) return null;
    leg.foot.getWorldPosition(_ikFootW);
    const localH = _ikFootW.y - rootY;
    const isStanceNow = localH <= stanceThresh && anim.speed > 0.25;

    if (isStanceNow && !leg.wasStance) {
      loco.pendingFootstep = true;
      leg.pinActive = true;
      leg.pinX = _ikFootW.x;
      leg.pinZ = _ikFootW.z;
    } else if (!isStanceNow || anim.speed <= 0.25) {
      leg.pinActive = false;
    }
    leg.wasStance = isStanceNow;

    let targetX = _ikFootW.x;
    let targetZ = _ikFootW.z;
    if (leg.pinActive) {
      const slideD = Math.hypot(leg.pinX - _ikFootW.x, leg.pinZ - _ikFootW.z);
      const pinStrength = slideD < 0.36 ? 0.96 : clamp((0.58 - slideD) / 0.22, 0, 0.96);
      if (pinStrength > 0.01) {
        targetX = THREE.MathUtils.lerp(_ikFootW.x, leg.pinX, pinStrength);
        targetZ = THREE.MathUtils.lerp(_ikFootW.z, leg.pinZ, pinStrength);
        if (slideD < 0.36) {
          const residual = Math.hypot(targetX - leg.pinX, targetZ - leg.pinZ);
          leg.lastStanceSlideM = residual;
          if (residual > loco.maxRecentSlideM) loco.maxRecentSlideM = residual;
        }
      } else {
        leg.pinActive = false;
      }
    }

    const groundUnderFoot = getWalkableHeight(targetX, targetZ);
    const stepOffset = Math.max(0, localH - leg.restFootHeight);
    const targetY = groundUnderFoot + leg.restFootHeight + stepOffset * (isStanceNow ? 0.15 : 1.0);
    outTarget.set(targetX, targetY, targetZ);
    return targetY;
  };

  const lTargetY = evalFoot(loco.leftLeg, _ikEvalL);
  const rTargetY = evalFoot(loco.rightLeg, _ikEvalR);

  // Drop pelvis cleanly using true parent worldToLocal so scale factors (e.g. 0.01/100 in Quaternius FBX) never overshoot
  let neededDrop = 0;
  if (lTargetY !== null) neededDrop = Math.min(neededDrop, lTargetY - loco.leftLeg!.restFootHeight - rootY);
  if (rTargetY !== null) neededDrop = Math.min(neededDrop, rTargetY - loco.rightLeg!.restFootHeight - rootY);
  neededDrop = clamp(neededDrop, -0.24, 0.02);
  loco.pelvisDrop = damp(loco.pelvisDrop, neededDrop, 16, dt);

  if (loco.pelvisBone && loco.pelvisBone.parent && Math.abs(loco.pelvisDrop) > 0.002) {
    loco.pelvisBone.updateMatrixWorld(true);
    loco.pelvisBone.getWorldPosition(_ikPelvisW);
    _ikPelvisDesiredW.set(_ikPelvisW.x, _ikPelvisW.y + loco.pelvisDrop, _ikPelvisW.z);
    loco.pelvisBone.parent.worldToLocal(_ikPelvisDesiredW);
    const localDelta = clamp(_ikPelvisDesiredW.y - loco.pelvisBone.position.y, -0.35 / Math.max(0.005, rig.scaleHolder.scale.y), 0.35 / Math.max(0.005, rig.scaleHolder.scale.y));
    loco.pelvisBone.position.y += localDelta;
    loco.lastAppliedPelvisDeltaLocal = localDelta;
  }

  _ikFwdCopy.set(fwdWorld.x, 0, fwdWorld.z);
  const applySiblingFootTarget = (
    leg: HeroLegChain,
    targetW: THREE.Vector3,
    outAppliedDelta: THREE.Vector3
  ) => {
    if (!leg.foot.parent) return;
    leg.foot.parent.updateMatrixWorld(true);
    leg.foot.getWorldPosition(_ikSibCurW);
    const dx = clamp((targetW.x - _ikSibCurW.x) * loco.ikBlend, -0.28, 0.28);
    const dy = clamp((targetW.y - _ikSibCurW.y) * loco.ikBlend, -0.24, 0.24);
    const dz = clamp((targetW.z - _ikSibCurW.z) * loco.ikBlend, -0.28, 0.28);
    _ikPelvisDesiredW.set(_ikSibCurW.x + dx, _ikSibCurW.y + dy, _ikSibCurW.z + dz);
    leg.foot.parent.worldToLocal(_ikPelvisDesiredW);
    outAppliedDelta.copy(_ikPelvisDesiredW).sub(leg.foot.position);
    leg.foot.position.add(outAppliedDelta);
  };

  if (loco.leftLeg && lTargetY !== null) {
    solveTwoBoneLegIK(loco.leftLeg, _ikEvalL, _ikFwdCopy, loco.ikBlend);
    if (loco.leftLeg.isSiblingFoot) {
      applySiblingFootTarget(loco.leftLeg, _ikEvalL, loco.lastAppliedFootDeltaL);
    }
  }
  if (loco.rightLeg && rTargetY !== null) {
    solveTwoBoneLegIK(loco.rightLeg, _ikEvalR, _ikFwdCopy, loco.ikBlend);
    if (loco.rightLeg.isSiblingFoot) {
      applySiblingFootTarget(loco.rightLeg, _ikEvalR, loco.lastAppliedFootDeltaR);
    }
  }
}
