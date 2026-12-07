import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import { BiomeId } from '../core/types';
import { createConfiguredGltfLoader } from '../utils/gltfLoader';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createInkOutlineMaterial, createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { WATER_LEVEL, getTerrainHeight } from '../utils/noise';
import { SeededRandom, clamp, damp, wrapAngle } from '../utils/random';
import { consolidatePivotWithVertexAccent, consolidateStaticMeshesByMaterial } from './batchUtils';
import { AnimalBrainState, AnimalSpecies, WORLD_WILDLIFE_PLACEMENTS, stepAnimalBrain } from './animalBrain';
import {
  MammalBuildPalette,
  buildDetailedDeer,
  buildDetailedFox,
  buildDetailedRabbit,
  buildDetailedSheep,
  createMammalGeoCache,
} from './animalMammals';
import {
  GltfAnimatedInstance,
  instantiateGltfAnimal,
  loadNormalizedGltfTemplate,
  updateGltfLocomotion,
} from './gltfAnimals';
import { DisposableBag, createPleatedLatheGeometry, createTaperedTubeGeometry } from './sharedMesh';

interface AnimalActor {
  brain: AnimalBrainState;
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  earL?: THREE.Object3D;
  earR?: THREE.Object3D;
  tail?: THREE.Object3D;
  legs?: THREE.Object3D[];
  wingL?: THREE.Object3D;
  wingR?: THREE.Object3D;
  isDrake?: boolean;
  hasAntlers?: boolean;
  preferEatingIdle?: boolean;
  gltfRig?: GltfAnimatedInstance;
  animAccum?: number;
}

interface GltfSkyFlier {
  root: THREE.Group;
  mixer: THREE.AnimationMixer;
  animAccum?: number;
  homeX: number;
  homeZ: number;
  rx: number;
  rz: number;
  alt: number;
  speed: number;
  phase: number;
  x: number;
  z: number;
  yaw: number;
}

type SongbirdPlumage = 'bluebird' | 'goldfinch' | 'sakura';

interface SongbirdActor {
  mode: 'fly' | 'hop';
  plumage: SongbirdPlumage;
  homeX: number;
  homeZ: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  orbitRx: number;
  orbitRz: number;
  orbitSpeed: number;
  altitude: number;
  phase: number;
  hopTimer: number;
  targetX: number;
  targetZ: number;
  hopPhase: number;
  speed: number;
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  wingL: THREE.Group;
  wingR: THREE.Group;
  tail: THREE.Group;
  legs: THREE.Object3D[];
}

interface CachedBirdGeos {
  duck: {
    body: THREE.BufferGeometry;
    breast: THREE.BufferGeometry;
    neck: THREE.BufferGeometry;
    collarRing: THREE.BufferGeometry;
    head: THREE.BufferGeometry;
    beak: THREE.BufferGeometry;
    beakNail: THREE.BufferGeometry;
    wingL: THREE.BufferGeometry;
    wingR: THREE.BufferGeometry;
    speculumL: THREE.BufferGeometry;
    speculumR: THREE.BufferGeometry;
    tail: THREE.BufferGeometry;
    tailCurl: THREE.BufferGeometry;
    eye: THREE.BufferGeometry;
    catchlight: THREE.BufferGeometry;
  };
  swan: {
    body: THREE.BufferGeometry;
    breast: THREE.BufferGeometry;
    neck: THREE.BufferGeometry;
    head: THREE.BufferGeometry;
    lores: THREE.BufferGeometry;
    knob: THREE.BufferGeometry;
    beak: THREE.BufferGeometry;
    beakTip: THREE.BufferGeometry;
    wingL: THREE.BufferGeometry;
    wingR: THREE.BufferGeometry;
    tail: THREE.BufferGeometry;
    eye: THREE.BufferGeometry;
    catchlight: THREE.BufferGeometry;
  };
  songbird: {
    body: THREE.BufferGeometry;
    breast: THREE.BufferGeometry;
    nape: THREE.BufferGeometry;
    head: THREE.BufferGeometry;
    crest: THREE.BufferGeometry;
    beak: THREE.BufferGeometry;
    wingL: THREE.BufferGeometry;
    wingR: THREE.BufferGeometry;
    tail: THREE.BufferGeometry;
    leg: THREE.BufferGeometry;
    eye: THREE.BufferGeometry;
    catchlight: THREE.BufferGeometry;
  };
}

type AddOutlinedFn = (
  p: THREE.Object3D,
  g: THREE.BufferGeometry,
  m: THREE.Material,
  pos: [number, number, number],
  rot?: [number, number, number],
  scale?: [number, number, number],
  outline?: boolean
) => THREE.Mesh;

function safePow(base: number, exp: number): number {
  return Math.pow(Math.max(0, base), exp);
}

function mergeNormalizedGeos(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized: THREE.BufferGeometry[] = [];
  for (const part of parts) {
    const g = part.index ? part.toNonIndexed() : part.clone();
    g.deleteAttribute('tangent');
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
    }
    part.dispose();
    normalized.push(g);
  }
  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) g.dispose();
  if (!merged) {
    return new THREE.BufferGeometry();
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Closed, cambered 3D feather blade extending along +Z from (0,0,0) to (0,0,length).
 * Outward-wound with welded seam normals and strictly non-negative power bases.
 */
function createFeatherBladeGeo(
  length: number,
  width: number,
  thickness: number,
  archY: number,
  tipTaper = 0.35
): THREE.BufferGeometry {
  const uSegs = 6;
  const vSegs = 6;
  const ringVerts = vSegs + 1;
  const vertCount = (uSegs + 1) * ringVerts;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let i = 0; i <= uSegs; i++) {
    const t = i / uSegs;
    const z = t * length;
    const s = Math.sin(t * Math.PI);
    const profile = (0.14 + 0.86 * safePow(s, 0.72)) * (1 - t * tipTaper);
    const halfW = width * 0.5 * profile;
    const halfH = thickness * 0.5 * (0.26 + 0.74 * safePow(s, 0.65)) * (1 - t * 0.35);
    const camberY = s * archY;

    for (let j = 0; j <= vSegs; j++) {
      const u = j / vSegs;
      const theta = u * Math.PI * 2;
      const idx = i * ringVerts + j;
      positions[idx * 3] = Math.cos(theta) * halfW;
      positions[idx * 3 + 1] = camberY + Math.sin(theta) * halfH;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = t;
    }
  }

  for (let i = 0; i < uSegs; i++) {
    for (let j = 0; j < vSegs; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);
      indices.push(a, d, b, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const norm = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i <= uSegs; i++) {
    const first = i * ringVerts;
    const last = first + vSegs;
    const nx = norm.getX(first) + norm.getX(last);
    const ny = norm.getY(first) + norm.getY(last);
    const nz = norm.getZ(first) + norm.getZ(last);
    const len = Math.hypot(nx, ny, nz) || 1;
    norm.setXYZ(first, nx / len, ny / len, nz / len);
    norm.setXYZ(last, nx / len, ny / len, nz / len);
  }
  norm.needsUpdate = true;
  return geo;
}

function transformAndCollect(
  geo: THREE.BufferGeometry,
  pos: [number, number, number],
  rot: [number, number, number]
): THREE.BufferGeometry {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
  m.compose(new THREE.Vector3(pos[0], pos[1], pos[2]), q, new THREE.Vector3(1, 1, 1));
  geo.applyMatrix4(m);
  return geo;
}

function createFanTailGeo(
  featherCount: number,
  length: number,
  width: number,
  thickness: number,
  spreadRad: number,
  archY: number
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const half = Math.max(1, featherCount - 1) * 0.5;
  for (let i = 0; i < featherCount; i++) {
    const norm = featherCount > 1 ? (i - half) / half : 0;
    const edgeDrop = Math.abs(norm);
    const fLen = length * (1 - edgeDrop * 0.14);
    const feather = createFeatherBladeGeo(fLen, width, thickness, archY, 0.38);
    transformAndCollect(
      feather,
      [norm * width * 0.42, -edgeDrop * 0.008, edgeDrop * 0.012],
      [-0.04 * (1 - edgeDrop), norm * spreadRad, -norm * 0.14]
    );
    parts.push(feather);
  }
  return mergeNormalizedGeos(parts);
}

function createFoldedSwanWingGeo(side: -1 | 1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const covert = createTaperedTubeGeometry(
    [
      new THREE.Vector3(0, -0.02, -0.02),
      new THREE.Vector3(side * 0.048, 0.055, 0.15),
      new THREE.Vector3(side * 0.055, 0.105, 0.34),
      new THREE.Vector3(side * 0.015, 0.075, 0.52),
    ],
    12,
    12,
    (t, theta) => Math.sin(t * Math.PI * 0.85 + 0.25) * 0.090 * (1 - 0.38 * Math.abs(Math.sin(theta))),
    1.5
  );
  parts.push(covert);

  // Arched busked secondary flight feathers (mute-swan silhouette)
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const blade = createFeatherBladeGeo(0.25 + t * 0.045, 0.094, 0.024, 0.056, 0.44);
    transformAndCollect(
      blade,
      [side * (0.045 - t * 0.012), 0.045 + Math.sin(t * Math.PI) * 0.058, 0.12 + t * 0.078],
      [-0.34 - t * 0.07, -side * (0.06 + t * 0.04), side * (0.24 - t * 0.04)]
    );
    parts.push(blade);
  }

  // Tapered primary flight feathers overlapping toward stern
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const blade = createFeatherBladeGeo(0.35 + t * 0.035, 0.072, 0.018, 0.036, 0.65);
    transformAndCollect(
      blade,
      [side * (0.040 - t * 0.018), 0.025 + t * 0.024, 0.26 + t * 0.068],
      [-0.14 - t * 0.04, -side * (0.12 + t * 0.04), side * 0.16]
    );
    parts.push(blade);
  }

  return mergeNormalizedGeos(parts);
}

function createFoldedDuckWingGeo(side: -1 | 1): { wing: THREE.BufferGeometry; speculum: THREE.BufferGeometry } {
  const parts: THREE.BufferGeometry[] = [];
  const covert = createTaperedTubeGeometry(
    [
      new THREE.Vector3(0, -0.01, -0.02),
      new THREE.Vector3(side * 0.046, 0.022, 0.11),
      new THREE.Vector3(side * 0.036, 0.035, 0.25),
      new THREE.Vector3(side * 0.008, 0.024, 0.36),
    ],
    10,
    10,
    (t, theta) => Math.sin(t * Math.PI * 0.84 + 0.24) * 0.064 * (1 - 0.36 * Math.abs(Math.sin(theta))),
    1.4
  );
  parts.push(covert);

  for (let i = 0; i < 4; i++) {
    const t = i / 3;
    const sec = createFeatherBladeGeo(0.18 + t * 0.025, 0.062, 0.016, 0.022, 0.42);
    transformAndCollect(
      sec,
      [side * (0.042 - t * 0.008), 0.012 + t * 0.012, 0.09 + t * 0.055],
      [-0.08 - t * 0.03, -side * (0.07 + t * 0.04), side * 0.22]
    );
    parts.push(sec);
  }

  for (let i = 0; i < 4; i++) {
    const t = i / 3;
    const pri = createFeatherBladeGeo(0.24 + t * 0.03, 0.050, 0.014, 0.016, 0.62);
    transformAndCollect(
      pri,
      [side * (0.034 - t * 0.012), 0.006 + t * 0.015, 0.18 + t * 0.052],
      [-0.04, -side * (0.14 + t * 0.04), side * 0.15]
    );
    parts.push(pri);
  }

  // Iridescent Mallard speculum feather band peeking along folded secondaries
  const specParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const t = i / 2;
    const bar = createFeatherBladeGeo(0.115, 0.042, 0.012, 0.012, 0.3);
    transformAndCollect(
      bar,
      [side * (0.052 - t * 0.005), 0.014 + t * 0.008, 0.13 + t * 0.040],
      [-0.07, -side * 0.08, side * 0.20]
    );
    specParts.push(bar);
  }

  return {
    wing: mergeNormalizedGeos(parts),
    speculum: mergeNormalizedGeos(specParts),
  };
}

function createFlappingSongbirdWingGeo(side: -1 | 1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const arm = createTaperedTubeGeometry(
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(side * 0.085, 0.014, 0.012),
      new THREE.Vector3(side * 0.175, 0.006, 0.045),
    ],
    8,
    8,
    (t) => THREE.MathUtils.lerp(0.022, 0.007, safePow(t, 0.8)),
    1.0
  );
  parts.push(arm);

  // Secondary inner wing feathers
  for (let i = 0; i < 4; i++) {
    const t = i / 3;
    const sec = createFeatherBladeGeo(0.115 + t * 0.015, 0.034, 0.009, 0.012, 0.35);
    transformAndCollect(
      sec,
      [side * (0.025 + t * 0.070), 0.008 - t * 0.002, 0.008 + t * 0.012],
      [-0.05, side * (0.14 + t * 0.24), 0]
    );
    parts.push(sec);
  }

  // Swept primary flight feathers fanning outward & backward
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const pri = createFeatherBladeGeo(0.125 + (1 - t) * 0.018, 0.028, 0.008, 0.010, 0.58);
    transformAndCollect(
      pri,
      [side * (0.102 + t * 0.068), 0.007 - t * 0.003, 0.022 + t * 0.022],
      [-0.04 + t * 0.02, side * (0.48 + t * 0.44), 0]
    );
    parts.push(pri);
  }

  return mergeNormalizedGeos(parts);
}

/**
 * Living Hand-Painted Woodland Wildlife with shared per-species cached geometry prototypes
 * across all 7 biomes: biome-tinted rabbits, foxes (amber, autumn crimson, twilight silver,
 * sakura kitsune), stags/does, meadow/lavender/alpine sheep & horned rams, plus pond ducks,
 * Mirror Lake mute swans & fluttering woodland songbirds.
 */
export class WoodlandAnimals {
  public readonly group = new THREE.Group();
  private readonly actors: AnimalActor[] = [];
  private readonly songbirds: SongbirdActor[] = [];
  private readonly gltfFliers: GltfSkyFlier[] = [];
  private readonly rng = new SeededRandom(44209);
  private readonly bag = new DisposableBag();
  private disposed = false;

  constructor(scene: THREE.Scene, shared: SharedPainterlyUniforms, brushes: BrushTextureSet) {
    const outlineMat = this.bag.add(createInkOutlineMaterial(shared, 0.016, 0x231b2e));
    const birdOutlineMat = this.bag.add(createInkOutlineMaterial(shared, 0.0095, 0x231b2e));
    const eyeMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x1a1724,
        accentColor: 0x3b3552,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.25,
      })
    );
    const catchlightMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xffffff,
        accentColor: 0xfff8e6,
        emissiveColor: 0xfff8e6,
        emissiveStrength: 0.72,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        strokeContrast: 0.1,
        rimStrength: 0.1,
      })
    );
    const creamMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf7f0e2,
        accentColor: 0xe3d4ba,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.48,
      })
    );
    const pinkMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf0a6a0,
        accentColor: 0xffcfc9,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.3,
      })
    );
    const rabbitBrownMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xb88b65,
        accentColor: 0xd9b38c,
        brushMap: brushes.impastoMap,
        brushScale: 1.6,
        rimStrength: 0.46,
      })
    );
    const rabbitSnowMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xede6da,
        accentColor: 0xcbc2b5,
        brushMap: brushes.impastoMap,
        brushScale: 1.6,
        rimStrength: 0.5,
      })
    );
    const foxMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xd95f26,
        accentColor: 0xf28b38,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.5,
        rimStrength: 0.52,
      })
    );
    const foxDarkMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x332629,
        accentColor: 0x523d40,
        brushMap: brushes.impastoMap,
        brushScale: 1.6,
        rimStrength: 0.25,
      })
    );
    const deerMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xb87c4b,
        accentColor: 0xd9a773,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.2,
        rimStrength: 0.45,
      })
    );
    const antlerMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xd9ccb2,
        accentColor: 0x9e8c70,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.8,
        rimStrength: 0.3,
      })
    );
    const duckBodyMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xede7db,
        accentColor: 0xd1c4ae,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.46,
        outlineBoost: 0.26,
      })
    );
    const duckBreastMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x7d3a24,
        accentColor: 0xa65336,
        brushMap: brushes.impastoMap,
        brushScale: 1.9,
        rimStrength: 0.42,
        outlineBoost: 0.28,
      })
    );
    const duckHeadMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x1d6b4f,
        accentColor: 0x42c78e,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.65,
        outlineBoost: 0.25,
      })
    );
    const duckWingMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x6e6258,
        accentColor: 0x9c8c7e,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.42,
        outlineBoost: 0.38,
      })
    );
    const duckSpeculumMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x26549c,
        accentColor: 0x4aa6d9,
        brushMap: brushes.impastoMap,
        brushScale: 2.2,
        rimStrength: 0.62,
        outlineBoost: 0.35,
      })
    );
    const duckHenBodyMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xb38a62,
        accentColor: 0xd9b892,
        brushMap: brushes.impastoMap,
        brushScale: 1.9,
        rimStrength: 0.44,
        outlineBoost: 0.28,
      })
    );
    const duckHenHeadMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x966e49,
        accentColor: 0xc29870,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.44,
        outlineBoost: 0.28,
      })
    );
    const beakMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf2a52c,
        accentColor: 0xffcc4d,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.35,
        outlineBoost: 0.32,
      })
    );
    const swanBeakMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf27d24,
        accentColor: 0xffb347,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.42,
        outlineBoost: 0.32,
      })
    );
    const swanKnobMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x242029,
        accentColor: 0x423a4a,
        brushMap: brushes.impastoMap,
        brushScale: 2.2,
        rimStrength: 0.22,
      })
    );
    const mysticalFoxMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x6257b8,
        accentColor: 0xb29cf5,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.5,
        rimStrength: 0.56,
      })
    );
    const sakuraFoxMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf7e4ec,
        accentColor: 0xf08bb5,
        brushMap: brushes.impastoMap,
        brushScale: 1.6,
        rimStrength: 0.54,
      })
    );
    const autumnFoxMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xc93b24,
        accentColor: 0xf5842e,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.5,
        rimStrength: 0.52,
      })
    );
    const spiritDeerMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xd9cfc2,
        accentColor: 0xf0e4f5,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.3,
        rimStrength: 0.50,
      })
    );
    const chestnutDeerMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x995530,
        accentColor: 0xcc7b47,
        brushMap: brushes.barkSmearMap,
        brushScale: 1.2,
        rimStrength: 0.46,
      })
    );
    const lavenderHareMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xc2b0de,
        accentColor: 0xebe0fa,
        brushMap: brushes.impastoMap,
        brushScale: 1.7,
        rimStrength: 0.48,
      })
    );
    const woolCreamMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf5efe4,
        accentColor: 0xddd2c0,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.45,
      })
    );
    const woolLavenderMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xe8ddf2,
        accentColor: 0xc8b8db,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.48,
      })
    );
    const sheepDarkMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x3b353e,
        accentColor: 0x615966,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.25,
      })
    );
    const swanMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xfaf7f2,
        accentColor: 0xf5dae6,
        brushMap: brushes.impastoMap,
        brushScale: 1.7,
        rimStrength: 0.58,
        outlineBoost: 0.25,
      })
    );
    const swanWingShadeMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xece6df,
        accentColor: 0xfaf7f2,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.52,
        outlineBoost: 0.36,
      })
    );
    const songbirdBlueMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x3b6cb8,
        accentColor: 0x70a5e8,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.52,
        outlineBoost: 0.48,
      })
    );
    const songbirdRustMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xd96b38,
        accentColor: 0xf59d62,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.46,
        outlineBoost: 0.40,
      })
    );
    const songbirdGoldMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf2c238,
        accentColor: 0xffe878,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.50,
        outlineBoost: 0.44,
      })
    );
    const songbirdCharcoalMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x2d2b38,
        accentColor: 0x524f66,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.34,
        outlineBoost: 0.42,
      })
    );
    const songbirdRoseMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xe87da0,
        accentColor: 0xffc2d6,
        brushMap: brushes.impastoMap,
        brushScale: 2.0,
        rimStrength: 0.52,
        outlineBoost: 0.44,
      })
    );

    const birdGeos = this.createCachedBirdGeos();
    const mammalGeos = createMammalGeoCache(this.bag);

    const makeAddOutlined = (_matOutline: THREE.Material): AddOutlinedFn => (
      parent,
      geo,
      mat,
      pos,
      rot,
      scale
    ) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(pos[0], pos[1], pos[2]);
      if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
      if (scale) m.scale.set(scale[0], scale[1], scale[2]);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    const addOutlined = makeAddOutlined(outlineMat);
    const addBirdOutlined = makeAddOutlined(birdOutlineMat);

    const getBiomeFur = (biome: BiomeId, species: 'rabbit' | 'fox' | 'deer' | 'sheep', alt: boolean): THREE.Material => {
      if (species === 'rabbit') {
        if (biome === 'mystical' || biome === 'lavender') return alt ? lavenderHareMat : rabbitSnowMat;
        if (biome === 'highland' || biome === 'sakura') return rabbitSnowMat;
        return alt ? rabbitSnowMat : rabbitBrownMat;
      }
      if (species === 'fox') {
        if (biome === 'mystical' || biome === 'highland') return mysticalFoxMat;
        if (biome === 'sakura') return sakuraFoxMat;
        if (biome === 'autumn') return autumnFoxMat;
        return foxMat;
      }
      if (species === 'deer') {
        if (biome === 'mystical' || biome === 'highland') return spiritDeerMat;
        if (biome === 'autumn') return chestnutDeerMat;
        return deerMat;
      }
      return biome === 'lavender' && alt ? woolLavenderMat : woolCreamMat;
    };

    const makeMammalBrain = (
      species: AnimalSpecies,
      x: number,
      y: number,
      z: number,
      state: 'idle' | 'wander',
      minTimer: number,
      maxTimer: number,
      targetOffsetX = 0
    ): AnimalBrainState => ({
      species,
      x,
      y,
      z,
      homeX: x,
      homeZ: z,
      yaw: this.rng.range(0, Math.PI * 2),
      speed: 0,
      state,
      stateTimer: this.rng.range(minTimer, maxTimer),
      targetX: x + targetOffsetX,
      targetZ: z,
      hopPhase: this.rng.range(0, Math.PI * 2),
      phase: this.rng.range(0, Math.PI * 2),
    });

    for (const p of WORLD_WILDLIFE_PLACEMENTS) {
      const y = getTerrainHeight(p.x, p.z);
      if (y < WATER_LEVEL + 0.25) continue;
      const isAlt = p.variant === 'alt';

      let actor: AnimalActor | null = null;
      if (p.species === 'rabbit') {
        const pal: MammalBuildPalette = {
          furMat: getBiomeFur(p.biome, 'rabbit', isAlt),
          creamMat,
          darkMat: foxDarkMat,
          earInnerMat: pinkMat,
          antlerMat,
          eyeMat,
          catchlightMat,
        };
        const rig = buildDetailedRabbit(p.x, y, p.z, mammalGeos, pal, addOutlined, this.rng.range(0.88, 1.18));
        actor = { ...rig, brain: makeMammalBrain('rabbit', p.x, y, p.z, 'idle', 0.5, 3.0) };
      } else if (p.species === 'fox') {
        const pal: MammalBuildPalette = {
          furMat: getBiomeFur(p.biome, 'fox', isAlt),
          creamMat,
          darkMat: foxDarkMat,
          earInnerMat: pinkMat,
          antlerMat,
          eyeMat,
          catchlightMat,
        };
        const rig = buildDetailedFox(p.x, y, p.z, mammalGeos, pal, addOutlined);
        actor = { ...rig, preferEatingIdle: this.rng.next() < 0.25, brain: makeMammalBrain('fox', p.x, y, p.z, 'wander', 1.5, 4.0, 4) };
      } else if (p.species === 'deer') {
        const pal: MammalBuildPalette = {
          furMat: getBiomeFur(p.biome, 'deer', isAlt),
          creamMat,
          darkMat: sheepDarkMat,
          earInnerMat: pinkMat,
          antlerMat,
          eyeMat,
          catchlightMat,
        };
        const rig = buildDetailedDeer(p.x, y, p.z, mammalGeos, pal, addOutlined, isAlt);
        actor = { ...rig, hasAntlers: isAlt, preferEatingIdle: this.rng.next() < 0.45, brain: makeMammalBrain('deer', p.x, y, p.z, 'idle', 1.5, 5.0) };
      } else if (p.species === 'sheep') {
        const pal: MammalBuildPalette = {
          furMat: getBiomeFur(p.biome, 'sheep', isAlt),
          creamMat,
          darkMat: sheepDarkMat,
          earInnerMat: pinkMat,
          antlerMat,
          eyeMat,
          catchlightMat,
        };
        const rig = buildDetailedSheep(p.x, y, p.z, mammalGeos, pal, addOutlined, isAlt);
        actor = { ...rig, brain: makeMammalBrain('sheep', p.x, y, p.z, 'idle', 1.2, 4.2) };
      }
      if (actor) {
        this.actors.push(actor);
        this.group.add(actor.root);
      }
    }

    // Whispering Pond Mallards & Hens
    for (let i = 0; i < 6; i++) {
      const phase = (i / 6) * Math.PI * 2;
      const isDrake = i % 2 === 0;
      const actor = this.buildDuck(
        39.5,
        -17.5,
        phase,
        isDrake,
        birdGeos.duck,
        isDrake ? duckBodyMat : duckHenBodyMat,
        isDrake ? duckBreastMat : duckHenBodyMat,
        creamMat,
        isDrake ? duckHeadMat : duckHenHeadMat,
        duckWingMat,
        duckSpeculumMat,
        beakMat,
        swanKnobMat,
        eyeMat,
        catchlightMat,
        addBirdOutlined
      );
      this.actors.push(actor);
      this.group.add(actor.root);
    }

    // Mirror Lake ducks & graceful swans gliding beside Sakura Pier, South Bay & Sanctuary Island
    const lakeDuckCenters: Array<[number, number]> = [
      [222, 138],
      [240, 166],
    ];
    for (const [dx, dz] of lakeDuckCenters) {
      for (let i = 0; i < 3; i++) {
        const phase = (i / 3) * Math.PI * 2 + 0.6;
        const isDrake = i !== 1;
        const actor = this.buildDuck(
          dx,
          dz,
          phase,
          isDrake,
          birdGeos.duck,
          isDrake ? duckBodyMat : duckHenBodyMat,
          isDrake ? duckBreastMat : duckHenBodyMat,
          creamMat,
          isDrake ? duckHeadMat : duckHenHeadMat,
          duckWingMat,
          duckSpeculumMat,
          beakMat,
          swanKnobMat,
          eyeMat,
          catchlightMat,
          addBirdOutlined
        );
        this.actors.push(actor);
        this.group.add(actor.root);
      }
    }
    const swanCenters: Array<[number, number]> = [
      [224, 162],
      [234, 124],
      [212, 136],
      [246, 128],
    ];
    for (const [sx, sz] of swanCenters) {
      for (let i = 0; i < 2; i++) {
        const phase = i * Math.PI + 0.35;
        const actor = this.buildSwan(
          sx,
          sz,
          phase,
          birdGeos.swan,
          swanMat,
          swanWingShadeMat,
          swanBeakMat,
          swanKnobMat,
          eyeMat,
          catchlightMat,
          addBirdOutlined
        );
        this.actors.push(actor);
        this.group.add(actor.root);
      }
    }

    // Woodland Songbirds: cheerful ground-hopping meadow birds + low-circling songbird flocks
    const songbirdSpecs: Array<{ x: number; z: number; mode: 'fly' | 'hop'; plumage: SongbirdPlumage; alt?: number; rx?: number; rz?: number }> = [
      // Spawn meadow & Great Elder Tree clearing
      { x: -3.2, z: 21.5, mode: 'hop', plumage: 'bluebird' },
      { x: 4.8, z: 19.2, mode: 'hop', plumage: 'goldfinch' },
      { x: -1.5, z: 14.0, mode: 'fly', plumage: 'bluebird', alt: 3.1, rx: 7.5, rz: 5.8 },
      { x: 5.5, z: 10.5, mode: 'fly', plumage: 'goldfinch', alt: 3.6, rx: 8.2, rz: 6.4 },
      { x: -4.5, z: -18.5, mode: 'hop', plumage: 'bluebird' },
      { x: 6.0, z: -20.0, mode: 'fly', plumage: 'goldfinch', alt: 4.4, rx: 9.5, rz: 8.5 },
      // Arched Bridge & Whispering Pond banks
      { x: 31.5, z: 4.5, mode: 'hop', plumage: 'bluebird' },
      { x: 36.2, z: -5.8, mode: 'hop', plumage: 'goldfinch' },
      { x: 40.0, z: 1.5, mode: 'fly', plumage: 'bluebird', alt: 3.2, rx: 8.5, rz: 6.5 },
      { x: 39.5, z: -15.5, mode: 'fly', plumage: 'goldfinch', alt: 3.8, rx: 9.2, rz: 7.4 },
      // Painter's Lavender Cottage & Meadow
      { x: -203.5, z: 179.5, mode: 'hop', plumage: 'bluebird' },
      { x: -215.5, z: 171.0, mode: 'hop', plumage: 'goldfinch' },
      { x: -209.0, z: 175.0, mode: 'fly', plumage: 'bluebird', alt: 5.2, rx: 10.5, rz: 9.0 },
      { x: -194.0, z: 164.0, mode: 'fly', plumage: 'goldfinch', alt: 3.5, rx: 8.8, rz: 7.2 },
      // Cozy Hollow Log & Mushroom Grove
      { x: 34.5, z: 22.0, mode: 'hop', plumage: 'goldfinch' },
      { x: 36.0, z: 25.0, mode: 'fly', plumage: 'goldfinch', alt: 3.4, rx: 9.0, rz: 7.5 },
      { x: -44.0, z: -61.0, mode: 'fly', plumage: 'bluebird', alt: 3.8, rx: 9.5, rz: 8.0 },
      // Starlight Sakura Pavilion & Mirror Lake Pier
      { x: 192.0, z: 141.5, mode: 'hop', plumage: 'sakura' },
      { x: 252.0, z: 149.0, mode: 'hop', plumage: 'sakura' },
      { x: 248.0, z: 143.0, mode: 'fly', plumage: 'sakura', alt: 4.0, rx: 11.0, rz: 9.5 },
      { x: 262.0, z: 147.0, mode: 'fly', plumage: 'sakura', alt: 4.5, rx: 10.2, rz: 8.8 },
      // Highland Windmill & Stone Archway
      { x: 22.0, z: -279.0, mode: 'fly', plumage: 'goldfinch', alt: 5.5, rx: 12.0, rz: 10.0 },
      { x: -40.5, z: -10.0, mode: 'hop', plumage: 'bluebird' },
      { x: -42.0, z: -12.0, mode: 'fly', plumage: 'bluebird', alt: 4.1, rx: 9.0, rz: 7.5 },
    ];

    for (let i = 0; i < songbirdSpecs.length; i++) {
      const sp = songbirdSpecs[i];
      const terrainY = getTerrainHeight(sp.x, sp.z);
      if (sp.mode === 'hop' && terrainY < WATER_LEVEL + 0.35) continue;

      const backMat =
        sp.plumage === 'bluebird'
          ? songbirdBlueMat
          : sp.plumage === 'goldfinch'
            ? songbirdGoldMat
            : songbirdRoseMat;
      const breastMat =
        sp.plumage === 'bluebird'
          ? songbirdRustMat
          : creamMat;
      const wingMat =
        sp.plumage === 'bluebird'
          ? songbirdBlueMat
          : sp.plumage === 'goldfinch'
            ? songbirdCharcoalMat
            : songbirdRoseMat;

      const bird = this.buildSongbird(
        sp.x,
        Math.max(terrainY, WATER_LEVEL),
        sp.z,
        sp.mode,
        sp.plumage,
        sp.alt ?? 3.4,
        sp.rx ?? 8.5,
        sp.rz ?? 7.0,
        birdGeos.songbird,
        backMat,
        breastMat,
        wingMat,
        beakMat,
        swanKnobMat,
        eyeMat,
        catchlightMat
      );
      this.songbirds.push(bird);
      this.group.add(bird.root);
    }

    if (PERF_FLAGS.opt_draw_batching_culling) {
      this.consolidateProceduralAnimalPivots();
    }

    scene.add(this.group);

    if (typeof window !== 'undefined') {
      void this.loadExternalWildlifeModels();
    }
  }

  private consolidateProceduralAnimalPivots(): void {
    const mergePivotSet = (pivots: Array<THREE.Object3D | undefined>): void => {
      const skip = new Set<THREE.Object3D>();
      for (const p of pivots) {
        if (p) skip.add(p);
      }
      for (const p of pivots) {
        if (!p) continue;
        // Temporarily un-skip only `p` while keeping its descendant child pivots skipped
        skip.delete(p);
        consolidateStaticMeshesByMaterial(p, skip, this.bag, 0);
        consolidatePivotWithVertexAccent(p, skip, this.bag);
        skip.add(p);
      }
    };

    for (let i = 0; i < this.actors.length; i++) {
      const act = this.actors[i];
      if (act.brain.species === 'fox' || act.brain.species === 'deer') continue;
      const pivots: Array<THREE.Object3D | undefined> = [
        act.body,
        act.head,
        act.earL,
        act.earR,
        act.tail,
        act.wingL,
        act.wingR,
      ];
      if (act.legs) pivots.push(...act.legs);
      mergePivotSet(pivots);
    }

    for (let i = 0; i < this.songbirds.length; i++) {
      const sb = this.songbirds[i];
      mergePivotSet([sb.body, sb.head, sb.wingL, sb.wingR, sb.tail, ...sb.legs]);
    }
  }

  private async loadExternalWildlifeModels(): Promise<void> {
    const loader = createConfiguredGltfLoader();
    const [foxRes, stagRes, deerRes, storkRes, parrotRes] = await Promise.allSettled([
      loadNormalizedGltfTemplate(loader, '/models/fox.glb', 0.58, 'y', Math.PI, this.bag),
      loadNormalizedGltfTemplate(loader, '/models/stag.glb', 1.62, 'y', Math.PI, this.bag),
      loadNormalizedGltfTemplate(loader, '/models/deer.glb', 1.24, 'y', Math.PI, this.bag),
      loadNormalizedGltfTemplate(loader, '/models/stork.glb', 2.15, 'x', Math.PI, this.bag, ['storkFly_B_']),
      loadNormalizedGltfTemplate(loader, '/models/parrot.glb', 0.88, 'x', Math.PI, this.bag, ['parrot_A_']),
    ]);

    if (this.disposed) return;

    const foxTpl = foxRes.status === 'fulfilled' ? foxRes.value : null;
    const stagTpl = stagRes.status === 'fulfilled' ? stagRes.value : null;
    const deerTpl = deerRes.status === 'fulfilled' ? deerRes.value : null;

    for (const act of this.actors) {
      const sp = act.brain.species;
      const tpl =
        sp === 'fox'
          ? foxTpl
          : sp === 'deer'
            ? (act.hasAntlers ? stagTpl : deerTpl)
            : null;
      if (!tpl) continue;
      const inst = instantiateGltfAnimal(tpl, !!act.preferEatingIdle, act.brain.phase);
      if (PERF_FLAGS.opt_draw_batching_culling) {
        act.root.remove(act.body);
      } else {
        act.body.visible = false;
      }
      act.root.add(inst.mount);
      act.gltfRig = inst;
    }

    const skySpecs: Array<{
      kind: 'stork' | 'parrot';
      x: number;
      z: number;
      rx: number;
      rz: number;
      alt: number;
      speed: number;
      phase: number;
    }> = [
      { kind: 'stork', x: 39.5, z: -17.5, rx: 19, rz: 14, alt: 10.5, speed: 0.24, phase: 0.4 },
      { kind: 'stork', x: 226, z: 148, rx: 28, rz: 22, alt: 13.0, speed: -0.20, phase: 2.1 },
      { kind: 'stork', x: 238, z: 162, rx: 24, rz: 19, alt: 11.5, speed: 0.22, phase: 4.3 },
      { kind: 'stork', x: -6, z: 14, rx: 22, rz: 16, alt: 12.2, speed: 0.21, phase: 1.2 },
      { kind: 'parrot', x: 4, z: 10, rx: 14, rz: 11, alt: 8.4, speed: 0.42, phase: 0.8 },
      { kind: 'parrot', x: 64, z: 26, rx: 16, rz: 13, alt: 9.2, speed: -0.38, phase: 2.9 },
      { kind: 'parrot', x: -232, z: -198, rx: 18, rz: 15, alt: 9.6, speed: 0.36, phase: 4.9 },
      { kind: 'parrot', x: -206, z: 172, rx: 15, rz: 12, alt: 8.8, speed: -0.40, phase: 1.7 },
    ];

    const storkTpl = storkRes.status === 'fulfilled' ? storkRes.value : null;
    const parrotTpl = parrotRes.status === 'fulfilled' ? parrotRes.value : null;
    for (const spec of skySpecs) {
      const tpl = spec.kind === 'stork' ? storkTpl : parrotTpl;
      if (!tpl) continue;
      const inst = instantiateGltfAnimal(tpl, false, spec.phase);
      const action = inst.actions.idle ?? inst.actions.walk ?? Object.values(inst.actions)[0];
      if (action) {
        action.timeScale = 0.92 + (Math.abs(spec.speed) * 0.6) % 0.3;
      }
      const startX = spec.x + Math.cos(spec.phase) * spec.rx;
      const startZ = spec.z + Math.sin(spec.phase) * spec.rz;
      const startY = Math.max(WATER_LEVEL, getTerrainHeight(startX, startZ)) + spec.alt;
      const root = new THREE.Group();
      root.position.set(startX, startY, startZ);
      root.add(inst.mount);
      this.group.add(root);
      this.gltfFliers.push({
        root,
        mixer: inst.mixer,
        homeX: spec.x,
        homeZ: spec.z,
        rx: spec.rx,
        rz: spec.rz,
        alt: spec.alt,
        speed: spec.speed,
        phase: spec.phase,
        x: startX,
        z: startZ,
        yaw: 0,
      });
    }
  }

  private createCachedBirdGeos(): CachedBirdGeos {
    // 1. Mallard / Pond Duck geometries
    const duckBody = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, -0.36),
        new THREE.Vector2(0.16, -0.29),
        new THREE.Vector2(0.225, -0.11),
        new THREE.Vector2(0.245, 0.04),
        new THREE.Vector2(0.205, 0.21),
        new THREE.Vector2(0.11, 0.34),
        new THREE.Vector2(0.0, 0.40),
      ],
      22,
      0.005,
      8
    );
    duckBody.rotateX(Math.PI * 0.5);
    const dbPos = duckBody.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < dbPos.count; i++) {
      const py = dbPos.getY(i);
      if (py < -0.05) {
        dbPos.setY(i, -0.05 + (py + 0.05) * 0.65);
      }
    }
    duckBody.computeVertexNormals();

    const duckBreast = new THREE.SphereGeometry(0.185, 16, 12);
    duckBreast.scale(0.92, 0.92, 0.92);

    const duckNeck = createTaperedTubeGeometry(
      [
        new THREE.Vector3(0, -0.09, 0.06),
        new THREE.Vector3(0, 0.01, 0.025),
        new THREE.Vector3(0, 0.11, -0.02),
      ],
      10,
      12,
      (t, theta) => THREE.MathUtils.lerp(0.088, 0.062, t) * (1 - 0.12 * Math.abs(Math.cos(theta))),
      1.2
    );

    const duckCollarRing = new THREE.TorusGeometry(0.066, 0.014, 10, 20);
    const duckHead = new THREE.SphereGeometry(0.108, 18, 14);
    duckHead.scale(0.88, 0.94, 1.18);

    const duckBeak = createTaperedTubeGeometry(
      [
        new THREE.Vector3(0, 0.004, 0.01),
        new THREE.Vector3(0, -0.004, -0.055),
        new THREE.Vector3(0, -0.010, -0.128),
      ],
      10,
      12,
      (t, theta) => {
        const w = (0.042 + Math.sin(t * Math.PI) * 0.011) * (1 - safePow(t, 3.0) * 0.56);
        return w * (1 - 0.54 * Math.abs(Math.sin(theta)));
      },
      1.0
    );
    const duckBeakNail = new THREE.SphereGeometry(0.012, 8, 6);
    duckBeakNail.scale(1.1, 0.65, 1.0);

    const duckWingLParts = createFoldedDuckWingGeo(-1);
    const duckWingRParts = createFoldedDuckWingGeo(1);
    const duckTail = createFanTailGeo(5, 0.21, 0.068, 0.016, 0.34, 0.024);
    const duckTailCurl = new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.02, 0.04),
        new THREE.Vector3(0, 0.078, 0.095),
        new THREE.Vector3(0, 0.126, 0.06),
        new THREE.Vector3(0, 0.114, 0.004),
      ]),
      12,
      0.014,
      8,
      false
    );

    // 2. Mute Swan geometries (graceful S-curved neck, layered busked wings, breast contour, fan tail)
    const swanBody = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, -0.55),
        new THREE.Vector2(0.24, -0.43),
        new THREE.Vector2(0.31, -0.16),
        new THREE.Vector2(0.325, 0.08),
        new THREE.Vector2(0.26, 0.32),
        new THREE.Vector2(0.125, 0.50),
        new THREE.Vector2(0.0, 0.57),
      ],
      24,
      0.008,
      8
    );
    swanBody.rotateX(Math.PI * 0.5);
    const sbPos = swanBody.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sbPos.count; i++) {
      const py = sbPos.getY(i);
      if (py < -0.06) {
        sbPos.setY(i, -0.06 + (py + 0.06) * 0.60);
      }
    }
    swanBody.computeVertexNormals();

    const swanBreast = new THREE.SphereGeometry(0.20, 18, 14);
    swanBreast.scale(0.96, 1.08, 0.94);

    const swanNeck = createTaperedTubeGeometry(
      [
        new THREE.Vector3(0, -0.05, 0.06),
        new THREE.Vector3(0, 0.13, 0.15),
        new THREE.Vector3(0, 0.35, 0.09),
        new THREE.Vector3(0, 0.54, -0.03),
        new THREE.Vector3(0, 0.61, -0.14),
        new THREE.Vector3(0, 0.58, -0.20),
      ],
      22,
      14,
      (t, theta) =>
        THREE.MathUtils.lerp(0.095, 0.046, safePow(t, 0.7)) * (1 - 0.10 * Math.abs(Math.cos(theta))),
      2.0
    );

    const swanHead = new THREE.SphereGeometry(0.096, 18, 14);
    swanHead.scale(0.84, 0.88, 1.24);
    const swanLores = new THREE.SphereGeometry(0.046, 12, 10);
    swanLores.scale(0.88, 0.56, 1.05);
    const swanKnob = new THREE.SphereGeometry(0.028, 12, 10);
    swanKnob.scale(0.85, 1.12, 0.95);
    const swanBeak = createTaperedTubeGeometry(
      [
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, -0.008, -0.07),
        new THREE.Vector3(0, -0.018, -0.138),
      ],
      10,
      12,
      (t, theta) =>
        THREE.MathUtils.lerp(0.038, 0.018, safePow(t, 0.75)) * (1 - 0.42 * Math.abs(Math.sin(theta))),
      1.0
    );
    const swanBeakTip = new THREE.SphereGeometry(0.014, 8, 6);
    swanBeakTip.scale(1.0, 0.68, 1.1);
    const swanWingL = createFoldedSwanWingGeo(-1);
    const swanWingR = createFoldedSwanWingGeo(1);
    const swanTail = createFanTailGeo(7, 0.28, 0.078, 0.018, 0.42, 0.030);

    // 3. Woodland Songbird geometries (sculpted rounded chest, nape transition, crest, crisp conical beak, fanned tail, flapping wings)
    const sbBody = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, -0.135),
        new THREE.Vector2(0.072, -0.095),
        new THREE.Vector2(0.088, -0.02),
        new THREE.Vector2(0.074, 0.065),
        new THREE.Vector2(0.040, 0.125),
        new THREE.Vector2(0.0, 0.145),
      ],
      18,
      0.003,
      6
    );
    sbBody.rotateX(Math.PI * 0.5);
    sbBody.scale(0.95, 0.92, 1.08);

    const sbBreast = new THREE.SphereGeometry(0.080, 14, 12);
    sbBreast.scale(0.92, 0.96, 1.04);

    const sbNape = createTaperedTubeGeometry(
      [
        new THREE.Vector3(0, -0.028, 0.025),
        new THREE.Vector3(0, 0.004, 0.005),
        new THREE.Vector3(0, 0.028, -0.005),
      ],
      6,
      10,
      (t) => THREE.MathUtils.lerp(0.066, 0.052, t),
      1.0
    );

    const sbHead = new THREE.SphereGeometry(0.064, 16, 12);
    sbHead.scale(0.95, 0.96, 1.08);

    const sbCrest = createFeatherBladeGeo(0.068, 0.032, 0.012, 0.014, 0.58);
    const sbBeak = new THREE.ConeGeometry(0.021, 0.072, 10);
    sbBeak.rotateX(-Math.PI * 0.5);
    sbBeak.scale(0.92, 0.80, 1.0);

    const sbWingL = createFlappingSongbirdWingGeo(-1);
    const sbWingR = createFlappingSongbirdWingGeo(1);
    const sbTail = createFanTailGeo(5, 0.145, 0.034, 0.008, 0.28, 0.010);

    const sbLegParts: THREE.BufferGeometry[] = [];
    const tarsus = createTaperedTubeGeometry(
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.055, 0.006)],
      4,
      6,
      (t) => THREE.MathUtils.lerp(0.009, 0.006, t),
      1.0
    );
    sbLegParts.push(tarsus);
    for (const toeAngle of [-0.36, 0.0, 0.36]) {
      const toe = createTaperedTubeGeometry(
        [new THREE.Vector3(0, -0.055, 0.006), new THREE.Vector3(Math.sin(toeAngle) * 0.022, -0.060, -0.024)],
        3,
        5,
        () => 0.004,
        1.0
      );
      sbLegParts.push(toe);
    }
    const sbLeg = mergeNormalizedGeos(sbLegParts);

    const cached: CachedBirdGeos = {
      duck: {
        body: duckBody,
        breast: duckBreast,
        neck: duckNeck,
        collarRing: duckCollarRing,
        head: duckHead,
        beak: duckBeak,
        beakNail: duckBeakNail,
        wingL: duckWingLParts.wing,
        wingR: duckWingRParts.wing,
        speculumL: duckWingLParts.speculum,
        speculumR: duckWingRParts.speculum,
        tail: duckTail,
        tailCurl: duckTailCurl,
        eye: new THREE.SphereGeometry(0.020, 10, 8),
        catchlight: new THREE.SphereGeometry(0.007, 8, 6),
      },
      swan: {
        body: swanBody,
        breast: swanBreast,
        neck: swanNeck,
        head: swanHead,
        lores: swanLores,
        knob: swanKnob,
        beak: swanBeak,
        beakTip: swanBeakTip,
        wingL: swanWingL,
        wingR: swanWingR,
        tail: swanTail,
        eye: new THREE.SphereGeometry(0.020, 10, 8),
        catchlight: new THREE.SphereGeometry(0.007, 8, 6),
      },
      songbird: {
        body: sbBody,
        breast: sbBreast,
        nape: sbNape,
        head: sbHead,
        crest: sbCrest,
        beak: sbBeak,
        wingL: sbWingL,
        wingR: sbWingR,
        tail: sbTail,
        leg: sbLeg,
        eye: new THREE.SphereGeometry(0.013, 8, 6),
        catchlight: new THREE.SphereGeometry(0.005, 6, 5),
      },
    };

    for (const speciesGroup of Object.values(cached) as Array<Record<string, THREE.BufferGeometry>>) {
      for (const geo of Object.values(speciesGroup)) {
        this.bag.add(geo);
      }
    }
    return cached;
  }

  private buildDuck(
    pondX: number,
    pondZ: number,
    phase: number,
    isDrake: boolean,
    geos: CachedBirdGeos['duck'],
    bodyMat: THREE.Material,
    breastMat: THREE.Material,
    creamMat: THREE.Material,
    headMat: THREE.Material,
    wingMat: THREE.Material,
    speculumMat: THREE.Material,
    beakMat: THREE.Material,
    darkMat: THREE.Material,
    eyeMat: THREE.Material,
    catchlightMat: THREE.Material,
    addOutlined: AddOutlinedFn
  ): AnimalActor {
    const root = new THREE.Group();
    const x = pondX + Math.cos(phase) * 5.2;
    const z = pondZ + Math.sin(phase) * 4.4;
    root.position.set(x, WATER_LEVEL + 0.04, z);
    const body = new THREE.Group();
    root.add(body);

    addOutlined(body, geos.body, bodyMat, [0, 0.13, 0], undefined, [0.95, 0.78, 1.15]);
    addOutlined(body, geos.breast, breastMat, [0, 0.15, -0.22], undefined, [0.92, 0.88, 0.88], false);

    const wingL = new THREE.Group();
    wingL.position.set(-0.188, 0.18, -0.06);
    const wingR = new THREE.Group();
    wingR.position.set(0.188, 0.18, -0.06);
    body.add(wingL, wingR);
    addOutlined(wingL, geos.wingL, wingMat, [0, 0, 0], undefined, undefined, false);
    addOutlined(wingR, geos.wingR, wingMat, [0, 0, 0], undefined, undefined, false);
    if (isDrake) {
      addOutlined(wingL, geos.speculumL, speculumMat, [0, 0, 0], undefined, undefined, false);
      addOutlined(wingR, geos.speculumR, speculumMat, [0, 0, 0], undefined, undefined, false);
    }

    const tail = new THREE.Group();
    tail.position.set(0, 0.20, 0.39);
    body.add(tail);
    addOutlined(tail, geos.tail, isDrake ? wingMat : bodyMat, [0, 0, 0], [-0.36, 0, 0], undefined, false);
    if (isDrake) {
      addOutlined(tail, geos.tailCurl, headMat, [0, 0.01, -0.02], undefined, undefined, false);
    }

    const head = new THREE.Group();
    head.position.set(0, 0.22, -0.25);
    body.add(head);
    addOutlined(head, geos.neck, isDrake ? headMat : bodyMat, [0, 0, 0]);
    if (isDrake) {
      addOutlined(head, geos.collarRing, creamMat, [0, 0.035, 0.01], [Math.PI * 0.5 + 0.25, 0, 0], undefined, false);
    }
    addOutlined(head, geos.head, headMat, [0, 0.14, -0.03]);
    addOutlined(head, geos.beak, beakMat, [0, 0.118, -0.14], undefined, undefined, false);
    addOutlined(head, geos.beakNail, darkMat, [0, 0.110, -0.270], undefined, undefined, false);
    addOutlined(head, geos.eye, eyeMat, [-0.072, 0.165, -0.092], undefined, undefined, false);
    addOutlined(head, geos.eye, eyeMat, [0.072, 0.165, -0.092], undefined, undefined, false);
    addOutlined(head, geos.catchlight, catchlightMat, [-0.078, 0.173, -0.103], undefined, undefined, false);
    addOutlined(head, geos.catchlight, catchlightMat, [0.078, 0.173, -0.103], undefined, undefined, false);

    return {
      brain: {
        species: 'duck',
        x,
        y: WATER_LEVEL + 0.04,
        z,
        homeX: pondX,
        homeZ: pondZ,
        yaw: phase,
        speed: 1.4,
        state: 'wander',
        stateTimer: 99,
        targetX: x,
        targetZ: z,
        hopPhase: 0,
        phase,
      },
      root,
      body,
      head,
      tail,
      wingL,
      wingR,
      isDrake,
    };
  }

  private buildSwan(
    pondX: number,
    pondZ: number,
    phase: number,
    geos: CachedBirdGeos['swan'],
    swanMat: THREE.Material,
    wingShadeMat: THREE.Material,
    beakMat: THREE.Material,
    knobMat: THREE.Material,
    eyeMat: THREE.Material,
    catchlightMat: THREE.Material,
    addOutlined: AddOutlinedFn
  ): AnimalActor {
    const root = new THREE.Group();
    const x = pondX + Math.cos(phase) * 7.2;
    const z = pondZ + Math.sin(phase) * 5.8;
    root.position.set(x, WATER_LEVEL + 0.06, z);
    const body = new THREE.Group();
    root.add(body);

    addOutlined(body, geos.body, swanMat, [0, 0.20, 0], undefined, [0.90, 0.74, 1.38]);
    addOutlined(body, geos.breast, swanMat, [0, 0.26, -0.36], undefined, undefined, false);

    const wingL = new THREE.Group();
    wingL.position.set(-0.235, 0.28, -0.18);
    const wingR = new THREE.Group();
    wingR.position.set(0.235, 0.28, -0.18);
    body.add(wingL, wingR);
    addOutlined(wingL, geos.wingL, swanMat, [0, 0, 0]);
    addOutlined(wingR, geos.wingR, swanMat, [0, 0, 0]);
    addOutlined(wingL, geos.wingL, wingShadeMat, [0.008, -0.025, 0.03], undefined, [0.94, 0.94, 0.94], false);
    addOutlined(wingR, geos.wingR, wingShadeMat, [-0.008, -0.025, 0.03], undefined, [0.94, 0.94, 0.94], false);

    const tail = new THREE.Group();
    tail.position.set(0, 0.25, 0.68);
    body.add(tail);
    addOutlined(tail, geos.tail, swanMat, [0, 0, 0], [-0.28, 0, 0], undefined, false);

    const head = new THREE.Group();
    head.position.set(0, 0.26, -0.38);
    body.add(head);
    addOutlined(head, geos.neck, swanMat, [0, 0, 0]);
    addOutlined(head, geos.head, swanMat, [0, 0.58, -0.22], [0.10, 0, 0]);
    addOutlined(head, geos.lores, knobMat, [0, 0.575, -0.295], undefined, undefined, false);
    addOutlined(head, geos.knob, knobMat, [0, 0.612, -0.312], undefined, undefined, false);
    addOutlined(head, geos.beak, beakMat, [0, 0.57, -0.305], undefined, undefined, false);
    addOutlined(head, geos.beakTip, knobMat, [0, 0.552, -0.440], undefined, undefined, false);
    addOutlined(head, geos.eye, eyeMat, [-0.064, 0.60, -0.245], undefined, undefined, false);
    addOutlined(head, geos.eye, eyeMat, [0.064, 0.60, -0.245], undefined, undefined, false);
    addOutlined(head, geos.catchlight, catchlightMat, [-0.069, 0.610, -0.256], undefined, undefined, false);
    addOutlined(head, geos.catchlight, catchlightMat, [0.069, 0.610, -0.256], undefined, undefined, false);

    return {
      brain: {
        species: 'swan',
        x,
        y: WATER_LEVEL + 0.06,
        z,
        homeX: pondX,
        homeZ: pondZ,
        yaw: phase,
        speed: 1.15,
        state: 'wander',
        stateTimer: 99,
        targetX: x,
        targetZ: z,
        hopPhase: 0,
        phase,
      },
      root,
      body,
      head,
      tail,
      wingL,
      wingR,
    };
  }

  private buildSongbird(
    x: number,
    y: number,
    z: number,
    mode: 'fly' | 'hop',
    plumage: SongbirdPlumage,
    altitude: number,
    orbitRx: number,
    orbitRz: number,
    geos: CachedBirdGeos['songbird'],
    backMat: THREE.Material,
    breastMat: THREE.Material,
    wingMat: THREE.Material,
    beakMat: THREE.Material,
    darkMat: THREE.Material,
    eyeMat: THREE.Material,
    catchlightMat: THREE.Material
  ): SongbirdActor {
    const root = new THREE.Group();
    const startY = mode === 'fly' ? y + altitude : y;
    root.position.set(x, startY, z);

    const body = new THREE.Group();
    body.position.set(0, mode === 'hop' ? 0.11 : 0, 0);
    root.add(body);

    const addPart = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      pos: [number, number, number],
      rot?: [number, number, number]
    ): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(pos[0], pos[1], pos[2]);
      if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
      m.castShadow = !PERF_FLAGS.opt_shadow_cull_cache;
      parent.add(m);
      return m;
    };

    addPart(body, geos.body, backMat, [0, 0, 0]);
    addPart(body, geos.breast, breastMat, [0, -0.014, -0.036]);

    const head = new THREE.Group();
    head.position.set(0, 0.072, -0.090);
    body.add(head);
    addPart(head, geos.nape, backMat, [0, 0, 0]);
    addPart(head, geos.head, backMat, [0, 0.024, -0.006]);
    addPart(head, geos.crest, backMat, [0, 0.078, 0.008], [-0.42, 0, 0]);
    addPart(head, geos.beak, beakMat, [0, 0.018, -0.070]);
    addPart(head, geos.eye, eyeMat, [-0.044, 0.036, -0.040]);
    addPart(head, geos.eye, eyeMat, [0.044, 0.036, -0.040]);
    addPart(head, geos.catchlight, catchlightMat, [-0.048, 0.041, -0.047]);
    addPart(head, geos.catchlight, catchlightMat, [0.048, 0.041, -0.047]);

    const wingL = new THREE.Group();
    wingL.position.set(-0.076, 0.036, -0.018);
    const wingR = new THREE.Group();
    wingR.position.set(0.076, 0.036, -0.018);
    body.add(wingL, wingR);
    addPart(wingL, geos.wingL, wingMat, [0, 0, 0]);
    addPart(wingR, geos.wingR, wingMat, [0, 0, 0]);

    const tail = new THREE.Group();
    tail.position.set(0, -0.002, 0.135);
    body.add(tail);
    addPart(tail, geos.tail, wingMat, [0, 0, 0], [-0.14, 0, 0]);

    const legL = addPart(body, geos.leg, darkMat, [-0.028, -0.052, 0.008]);
    const legR = addPart(body, geos.leg, darkMat, [0.028, -0.052, 0.008]);

    root.scale.setScalar(this.rng.range(0.92, 1.16));

    return {
      mode,
      plumage,
      homeX: x,
      homeZ: z,
      x,
      y: startY,
      z,
      yaw: this.rng.range(0, Math.PI * 2),
      orbitRx,
      orbitRz,
      orbitSpeed: this.rng.range(0.45, 0.72) * (this.rng.next() < 0.5 ? 1 : -1),
      altitude,
      phase: this.rng.range(0, Math.PI * 2),
      hopTimer: this.rng.range(0.4, 2.2),
      targetX: x,
      targetZ: z,
      hopPhase: 0,
      speed: 0,
      root,
      body,
      head,
      wingL,
      wingR,
      tail,
      legs: [legL, legR],
    };
  }

  private animTick = 0;

  public update(dt: number, time: number, heroPos: THREE.Vector3, heroSpeed: number): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    const rngNext = () => this.rng.next();
    this.animTick++;
    const useAnimLod = PERF_FLAGS.opt_dirty_uploads_anim_warmup;

    for (let i = 0; i < this.actors.length; i++) {
      const act = this.actors[i];
      const b = act.brain;
      const distSq = (b.x - heroPos.x) * (b.x - heroPos.x) + (b.z - heroPos.z) * (b.z - heroPos.z);
      const visible = distSq <= 125 * 125;
      act.root.visible = visible;
      if (!visible) continue;

      stepAnimalBrain(b, dt, heroPos.x, heroPos.z, heroSpeed, rngNext);

      act.root.position.set(b.x, b.y, b.z);
      act.root.rotation.y = b.yaw;

      if (act.gltfRig) {
        const loco = b.state === 'flee' || b.speed > 3.2 ? 'run' : b.speed > 0.15 ? 'walk' : 'idle';
        if (useAnimLod && distSq > 32 * 32) {
          act.animAccum = (act.animAccum ?? 0) + safeDt;
          const stride = distSq > 75 * 75 ? 3 : 2;
          if ((i + this.animTick) % stride === 0) {
            updateGltfLocomotion(act.gltfRig, loco, b.speed, act.animAccum);
            act.animAccum = 0;
          }
        } else {
          act.animAccum = 0;
          updateGltfLocomotion(act.gltfRig, loco, b.speed, safeDt);
        }
        continue;
      }

      if (b.species === 'rabbit') {
        if (b.speed > 0.2) {
          const hop = Math.abs(Math.sin(b.hopPhase));
          const pitch = Math.cos(b.hopPhase) * 0.32;
          act.body.position.y = hop * (b.state === 'flee' ? 0.56 : 0.30);
          act.body.rotation.x = pitch;
        } else {
          act.body.position.y = damp(act.body.position.y, 0, 12, safeDt);
          act.body.rotation.x = damp(act.body.rotation.x, Math.sin(time * 2.5 + b.phase) * 0.05, 8, safeDt);
        }
        const twitch = Math.sin(time * 5.0 + b.phase) * 0.08 + (Math.sin(time * 1.1 + b.phase) > 0.9 ? 0.25 : 0);
        if (act.earL) act.earL.rotation.x = twitch;
        if (act.earR) act.earR.rotation.x = -twitch * 0.6;
        act.head.rotation.y = b.speed < 0.2 ? Math.sin(time * 1.3 + b.phase) * 0.32 : 0;
        if (act.tail) {
          act.tail.rotation.x = Math.sin(time * 7.5 + b.phase) * 0.12;
        }
      } else if (b.species === 'fox' || b.species === 'deer' || b.species === 'sheep') {
        const stride = clamp(b.speed / 4.5, 0, 1.15);
        const swing = Math.sin(b.hopPhase) * 0.65 * stride;
        if (act.legs && act.legs.length === 4) {
          act.legs[0].rotation.x = swing;
          act.legs[1].rotation.x = -swing;
          act.legs[2].rotation.x = -swing;
          act.legs[3].rotation.x = swing;
        }
        const bounce = b.species === 'deer' ? 0.14 : b.species === 'sheep' ? 0.11 : 0.09;
        act.body.position.y = Math.abs(Math.cos(b.hopPhase)) * bounce * stride;
        if (act.tail) {
          act.tail.rotation.y = Math.sin(time * (b.speed > 0.3 ? 6.5 : 2.6) + b.phase) * 0.28;
        }
        if (b.species === 'deer' || b.species === 'sheep') {
          const graze = b.speed < 0.2 && Math.sin(time * 0.45 + b.phase) > 0.15 ? 0.62 : 0.0;
          act.head.rotation.x = damp(act.head.rotation.x, graze, 3.2, safeDt);
          act.head.rotation.y = graze < 0.15 && b.speed < 0.2 ? Math.sin(time * 0.9 + b.phase) * 0.24 : 0;
        } else {
          act.head.rotation.y = b.speed < 0.2 ? Math.sin(time * 1.1 + b.phase) * 0.35 : 0;
        }
        if (act.earL && act.earR) {
          const earFlick = Math.sin(time * 3.4 + b.phase) > 0.92 ? 0.18 : 0;
          act.earL.rotation.x = earFlick;
          act.earR.rotation.x = -earFlick * 0.5;
        }
      } else if (b.species === 'duck' || b.species === 'swan') {
        const isSwan = b.species === 'swan';
        act.body.position.y = Math.sin(time * (isSwan ? 2.2 : 2.9) + b.phase) * (isSwan ? 0.032 : 0.036);
        act.body.rotation.x = Math.cos(time * 2.1 + b.phase) * 0.035;
        act.body.rotation.z = Math.sin(time * 1.9 + b.phase) * 0.055;
        if (isSwan) {
          act.head.rotation.x = Math.sin(time * 1.3 + b.phase) * 0.11;
          act.head.rotation.y = Math.sin(time * 0.75 + b.phase * 1.3) * 0.18;
          const mantle = 0.04 + (Math.sin(time * 1.1 + b.phase) * 0.5 + 0.5) * 0.08;
          if (act.wingL) {
            act.wingL.rotation.z = -mantle;
            act.wingL.rotation.x = mantle * 0.45;
          }
          if (act.wingR) {
            act.wingR.rotation.z = mantle;
            act.wingR.rotation.x = mantle * 0.45;
          }
        } else {
          act.head.rotation.x = Math.sin(time * 2.4 + b.phase) * 0.08;
          act.head.rotation.y = Math.sin(time * 1.15 + b.phase * 1.4) * 0.22;
          const breathe = 0.025 + Math.sin(time * 2.5 + b.phase) * 0.025;
          if (act.wingL) act.wingL.rotation.z = -breathe;
          if (act.wingR) act.wingR.rotation.z = breathe;
        }
        if (act.tail) {
          act.tail.rotation.y = Math.sin(time * 3.8 + b.phase) * 0.14;
          act.tail.rotation.x = Math.sin(time * 2.2 + b.phase) * 0.07;
        }
      }
    }

    // Update woodland songbirds (flying/gliding flocks + ground-hopping meadow birds)
    for (let i = 0; i < this.songbirds.length; i++) {
      const sb = this.songbirds[i];
      const distSq = (sb.x - heroPos.x) * (sb.x - heroPos.x) + (sb.z - heroPos.z) * (sb.z - heroPos.z);
      const visible = distSq <= 210 * 210;
      sb.root.visible = visible;
      if (!visible) continue;

      if (sb.mode === 'fly') {
        const prevX = sb.x;
        const prevZ = sb.z;
        sb.phase += safeDt * sb.orbitSpeed;
        sb.x = sb.homeX + Math.cos(sb.phase) * sb.orbitRx + Math.sin(sb.phase * 2.0) * 1.4;
        sb.z = sb.homeZ + Math.sin(sb.phase) * sb.orbitRz;
        const ground = Math.max(WATER_LEVEL, getTerrainHeight(sb.x, sb.z));
        sb.y = ground + sb.altitude + Math.sin(time * 1.5 + sb.phase) * 0.65;

        const dx = sb.x - prevX;
        const dz = sb.z - prevZ;
        if (Math.hypot(dx, dz) > 1e-4) {
          const targetYaw = Math.atan2(-dx, -dz);
          sb.yaw = wrapAngle(sb.yaw + wrapAngle(targetYaw - sb.yaw) * (1 - Math.exp(-6 * safeDt)));
        }

        // Alternate rapid wing flaps with smooth soaring glides
        const glideCycle = Math.sin(time * 1.25 + sb.phase * 1.7);
        const isGliding = glideCycle > 0.35;
        const flap = isGliding ? 0.20 : Math.sin(time * 23.0 + sb.phase * 3.0) * 0.86 + 0.12;
        const sweep = isGliding ? -0.14 : Math.cos(time * 23.0 + sb.phase * 3.0) * 0.22;
        sb.wingL.rotation.z = -flap;
        sb.wingR.rotation.z = flap;
        sb.wingL.rotation.y = -sweep;
        sb.wingR.rotation.y = sweep;
        sb.wingL.rotation.x = 0;
        sb.wingR.rotation.x = 0;

        sb.body.position.y = 0;
        sb.body.rotation.x = isGliding ? 0.06 : -0.10;
        sb.body.rotation.z = (sb.orbitSpeed > 0 ? -1 : 1) * 0.22;
        sb.head.rotation.y = Math.sin(time * 1.8 + sb.phase) * 0.12;
        sb.head.rotation.z = 0;
        sb.tail.rotation.x = isGliding ? -0.06 : Math.sin(time * 6.0 + sb.phase) * 0.14;
        sb.tail.rotation.y = Math.sin(time * 2.6 + sb.phase) * 0.10;
        for (const leg of sb.legs) {
          leg.rotation.x = 0.85;
        }
      } else {
        // Ground-hopping meadow songbirds
        const dxHero = sb.x - heroPos.x;
        const dzHero = sb.z - heroPos.z;
        const distHero = Math.hypot(dxHero, dzHero);
        if (distHero < 4.5 && heroSpeed > 2.2) {
          const inv = 1 / Math.max(0.05, distHero);
          sb.targetX = sb.homeX + dxHero * inv * 4.5;
          sb.targetZ = sb.homeZ + dzHero * inv * 4.5;
          sb.speed = 3.2;
          sb.hopTimer = 1.4;
        } else {
          sb.hopTimer -= safeDt;
          if (sb.hopTimer <= 0) {
            if (sb.speed > 0.1) {
              sb.speed = 0;
              sb.hopTimer = 1.2 + rngNext() * 2.2;
            } else {
              const ang = rngNext() * Math.PI * 2;
              const rad = Math.sqrt(rngNext()) * 3.6;
              sb.targetX = sb.homeX + Math.cos(ang) * rad;
              sb.targetZ = sb.homeZ + Math.sin(ang) * rad;
              sb.speed = 1.5;
              sb.hopTimer = 1.0 + rngNext() * 1.6;
            }
          }
        }

        const tx = sb.targetX - sb.x;
        const tz = sb.targetZ - sb.z;
        const distTarget = Math.hypot(tx, tz);
        if (sb.speed > 0.1 && distTarget > 0.18) {
          const targetYaw = Math.atan2(-tx, -tz);
          sb.yaw = wrapAngle(sb.yaw + wrapAngle(targetYaw - sb.yaw) * (1 - Math.exp(-8 * safeDt)));
          const nx = sb.x - Math.sin(sb.yaw) * sb.speed * safeDt;
          const nz = sb.z - Math.cos(sb.yaw) * sb.speed * safeDt;
          const nh = getTerrainHeight(nx, nz);
          if (nh > WATER_LEVEL + 0.25) {
            sb.x = nx;
            sb.z = nz;
            sb.y = nh;
          } else {
            sb.speed = 0;
          }
          sb.hopPhase += safeDt * 12.5;
          const hopArc = Math.abs(Math.sin(sb.hopPhase));
          sb.body.position.y = 0.11 + hopArc * 0.22;
          sb.body.rotation.x = Math.cos(sb.hopPhase) * 0.20;
          const flutter = hopArc > 0.25 ? Math.sin(time * 28.0 + sb.phase) * 0.72 : 0.18;
          sb.wingL.rotation.z = -flutter;
          sb.wingR.rotation.z = flutter;
          sb.wingL.rotation.y = 0;
          sb.wingR.rotation.y = 0;
          sb.wingL.rotation.x = 0;
          sb.wingR.rotation.x = 0;
          sb.head.rotation.y = 0;
          sb.head.rotation.z = 0;
          sb.tail.rotation.x = hopArc * 0.22;
          for (const leg of sb.legs) {
            leg.rotation.x = hopArc * 0.35;
          }
        } else {
          sb.speed = 0;
          sb.y = getTerrainHeight(sb.x, sb.z);
          sb.body.position.y = damp(sb.body.position.y, 0.11, 10, safeDt);
          sb.body.rotation.x = damp(sb.body.rotation.x, 0.16, 10, safeDt);
          // Folded wings tucked cleanly along flanks without dropping below belly
          sb.wingL.rotation.z = damp(sb.wingL.rotation.z, 0.42, 12, safeDt);
          sb.wingR.rotation.z = damp(sb.wingR.rotation.z, -0.42, 12, safeDt);
          sb.wingL.rotation.y = damp(sb.wingL.rotation.y, 0.78, 12, safeDt);
          sb.wingR.rotation.y = damp(sb.wingR.rotation.y, -0.78, 12, safeDt);
          sb.wingL.rotation.x = 0;
          sb.wingR.rotation.x = 0;
          // Curious bird head glances & staccato tail flicks
          sb.head.rotation.y = Math.sin(time * 2.1 + sb.phase) * 0.45;
          sb.head.rotation.z = Math.sin(time * 1.4 + sb.phase * 1.7) * 0.18;
          sb.tail.rotation.x = Math.sin(time * 5.2 + sb.phase) > 0.65 ? -0.30 : -0.06;
          sb.tail.rotation.y = Math.sin(time * 2.8 + sb.phase) * 0.12;
          for (const leg of sb.legs) {
            leg.rotation.x = 0;
          }
        }
      }

      sb.root.position.set(sb.x, sb.y, sb.z);
      sb.root.rotation.y = sb.yaw;
    }

    for (let i = 0; i < this.gltfFliers.length; i++) {
      const fl = this.gltfFliers[i];
      const distSq = (fl.x - heroPos.x) * (fl.x - heroPos.x) + (fl.z - heroPos.z) * (fl.z - heroPos.z);
      const visible = distSq <= 240 * 240;
      fl.root.visible = visible;
      if (!visible) continue;

      const prevX = fl.x;
      const prevZ = fl.z;
      fl.phase += safeDt * fl.speed;
      fl.x = fl.homeX + Math.cos(fl.phase) * fl.rx + Math.sin(fl.phase * 2.0) * 1.8;
      fl.z = fl.homeZ + Math.sin(fl.phase) * fl.rz;
      const ground = Math.max(WATER_LEVEL, getTerrainHeight(fl.x, fl.z));
      const flyY = ground + fl.alt + Math.sin(time * 0.9 + fl.phase) * 0.85;
      const dx = fl.x - prevX;
      const dz = fl.z - prevZ;
      if (Math.hypot(dx, dz) > 1e-4) {
        const targetYaw = Math.atan2(-dx, -dz);
        fl.yaw = wrapAngle(fl.yaw + wrapAngle(targetYaw - fl.yaw) * (1 - Math.exp(-5 * safeDt)));
      }
      fl.root.position.set(fl.x, flyY, fl.z);
      fl.root.rotation.set(0, fl.yaw, fl.speed > 0 ? -0.18 : 0.18);
      if (useAnimLod && distSq > 35 * 35) {
        fl.animAccum = (fl.animAccum ?? 0) + safeDt;
        const stride = distSq > 85 * 85 ? 3 : 2;
        if ((i + this.animTick) % stride === 0) {
          fl.mixer.update(fl.animAccum);
          fl.animAccum = 0;
        }
      } else {
        fl.animAccum = 0;
        fl.mixer.update(safeDt);
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const act of this.actors) {
      if (act.gltfRig) {
        act.gltfRig.mixer.stopAllAction();
        act.gltfRig.mixer.uncacheRoot(act.gltfRig.mixer.getRoot());
      }
    }
    for (const fl of this.gltfFliers) {
      fl.mixer.stopAllAction();
      fl.mixer.uncacheRoot(fl.mixer.getRoot());
    }
    this.bag.dispose();
  }
}
