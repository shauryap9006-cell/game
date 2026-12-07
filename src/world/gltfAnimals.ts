import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { loadSharedGltf } from '../utils/gltfLoader';
import { PERF_FLAGS } from '../core/perfFlags';
import { DisposableBag } from './sharedMesh';

export type GltfLocomotionState = 'idle' | 'walk' | 'run';

export interface NormalizedGltfTemplate {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
  scale: number;
  offset: THREE.Vector3;
  yawOffset: number;
}

export interface GltfAnimatedInstance {
  mount: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<GltfLocomotionState, THREE.AnimationAction>>;
  currentState: GltfLocomotionState | null;
}

function tuneLoadedObject(root: THREE.Object3D, bag: DisposableBag): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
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
    if (mesh.geometry && !mesh.geometry.userData?.sharedCached) bag.add(mesh.geometry);
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const clonedMats: THREE.Material[] = [];
    for (const orig of mats) {
      if (!orig) continue;
      const mat = orig.clone();
      bag.add(mat);
      if (mat instanceof THREE.MeshStandardMaterial) {
        if (!mat.vertexColors) {
          mat.color.multiplyScalar(1.45);
        }
        mat.metalness = Math.min(mat.metalness, 0.04);
        mat.roughness = Math.max(mat.roughness, 0.80);
        mat.envMapIntensity = 0.75;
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

function findClip(clips: THREE.AnimationClip[], names: string[]): THREE.AnimationClip | undefined {
  for (const name of names) {
    const exact = THREE.AnimationClip.findByName(clips, name);
    if (exact) return exact;
  }
  const lowerNames = names.map((n) => n.toLowerCase());
  return clips.find((clip) => lowerNames.some((n) => clip.name.toLowerCase() === n || clip.name.toLowerCase().endsWith('|' + n)));
}

export async function loadNormalizedGltfTemplate(
  loader: GLTFLoader,
  url: string,
  targetExtent: number,
  extentAxis: 'x' | 'y' | 'z',
  yawOffset: number,
  bag: DisposableBag,
  poseClipNames: string[] = ['Idle', 'Idle_2', 'Survey']
): Promise<NormalizedGltfTemplate> {
  const gltf = PERF_FLAGS.opt_ktx2_asset_cache ? await loadSharedGltf(url, loader) : await loader.loadAsync(url);
  const root = gltf.scene;
  tuneLoadedObject(root, bag);

  // Sample first idle pose before measuring Box3 so cm-scaled armatures compute accurate world extents
  const tempMixer = new THREE.AnimationMixer(root);
  const sampleClip = findClip(gltf.animations, poseClipNames) ?? gltf.animations[0];
  if (sampleClip) {
    tempMixer.clipAction(sampleClip).play();
    tempMixer.update(0);
  }
  root.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const refSize = Math.max(0.0005, size[extentAxis]);
  const scale = targetExtent / refSize;
  const offset = new THREE.Vector3(-center.x * scale, -box.min.y * scale, -center.z * scale);

  tempMixer.stopAllAction();
  tempMixer.uncacheRoot(root);

  return {
    scene: root,
    animations: gltf.animations,
    scale,
    offset,
    yawOffset,
  };
}

export function instantiateGltfAnimal(
  tpl: NormalizedGltfTemplate,
  preferEatingIdle: boolean,
  phase: number
): GltfAnimatedInstance {
  const clone = SkeletonUtils.clone(tpl.scene);
  const scaleHolder = new THREE.Group();
  scaleHolder.scale.setScalar(tpl.scale);
  scaleHolder.position.copy(tpl.offset);
  scaleHolder.add(clone);

  const mount = new THREE.Group();
  mount.rotation.y = tpl.yawOffset;
  mount.add(scaleHolder);

  const mixer = new THREE.AnimationMixer(clone);
  const idleClip = preferEatingIdle
    ? findClip(tpl.animations, ['Eating', 'Idle_2', 'Idle'])
    : findClip(tpl.animations, ['Idle', 'Idle_2', 'Eating']);
  const walkClip = findClip(tpl.animations, ['Walk']) ?? tpl.animations[0];
  const runClip = findClip(tpl.animations, ['Gallop', 'Run']) ?? walkClip;
  const fallback = tpl.animations[0];

  const actions: Partial<Record<GltfLocomotionState, THREE.AnimationAction>> = {};
  if (idleClip ?? fallback) actions.idle = mixer.clipAction((idleClip ?? fallback)!);
  if (walkClip ?? fallback) actions.walk = mixer.clipAction((walkClip ?? fallback)!);
  if (runClip ?? fallback) actions.run = mixer.clipAction((runClip ?? fallback)!);

  const initial = actions.idle ?? actions.walk;
  if (initial) {
    initial.time = (phase * 0.37) % Math.max(0.25, initial.getClip().duration);
    initial.play();
  }

  return {
    mount,
    mixer,
    actions,
    currentState: actions.idle ? 'idle' : actions.walk ? 'walk' : null,
  };
}

export function updateGltfLocomotion(
  inst: GltfAnimatedInstance,
  target: GltfLocomotionState,
  speed: number,
  dt: number
): void {
  const nextAction = inst.actions[target] ?? inst.actions.walk ?? inst.actions.idle;
  if (nextAction) {
    if (inst.currentState !== target) {
      const prevAction = inst.currentState ? inst.actions[inst.currentState] : undefined;
      if (prevAction && prevAction !== nextAction) {
        nextAction.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
        prevAction.crossFadeTo(nextAction, 0.24, false);
      } else {
        nextAction.reset().play();
      }
      inst.currentState = target;
    }
    if (target === 'walk') {
      nextAction.timeScale = THREE.MathUtils.clamp(speed / 1.5, 0.65, 1.5);
    } else if (target === 'run') {
      nextAction.timeScale = THREE.MathUtils.clamp(speed / 4.2, 0.85, 1.6);
    } else {
      nextAction.timeScale = 1.0;
    }
  }
  inst.mixer.update(dt);
}
