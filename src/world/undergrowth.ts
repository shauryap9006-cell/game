import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import { GRASS_FRAGMENT_SHADER, GRASS_VERTEX_SHADER } from '../shaders/grass.glsl';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import {
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
  PLAYABLE_RADIUS,
  WATER_LEVEL,
  WORLD_HALF,
  WORLD_LANDMARKS,
  getStreamCenterX,
  getTerrainNormal,
  sampleTerrain,
} from '../utils/noise';
import { SeededRandom } from '../utils/random';
import type { WorkerChunkRequest, WorkerChunkResponse } from '../workers/undergrowthWorker';
import { splitInstancedMeshBySector } from './batchUtils';
import {
  FlowerSpecies,
  buildFlowerChunkArrays,
  buildGrassChunkArrays,
  isInsideSiteFloors,
} from './foliageChunkBuilder';
import { StaticCylinderCollider } from './landmarks';
import {
  DisposableBag,
  createChiseledRockGeometry,
  createPleatedLatheGeometry,
  createTaperedTubeGeometry,
} from './sharedMesh';
import { MONUMENT_STRUCTURE_SITES, VILLAGE_STRUCTURE_SITES } from './villageStructures';

const ALL_STRUCTURE_SITES = [...VILLAGE_STRUCTURE_SITES, ...MONUMENT_STRUCTURE_SITES];
const ALL_STRUCTURE_FLOORS = new Float32Array(ALL_STRUCTURE_SITES.length * 3);
for (let i = 0; i < ALL_STRUCTURE_SITES.length; i++) {
  ALL_STRUCTURE_FLOORS[i * 3] = ALL_STRUCTURE_SITES[i].x;
  ALL_STRUCTURE_FLOORS[i * 3 + 1] = ALL_STRUCTURE_SITES[i].z;
  ALL_STRUCTURE_FLOORS[i * 3 + 2] = ALL_STRUCTURE_SITES[i].floorClearRadius;
}

function isInsideVillageFloor(x: number, z: number, pad = 0): boolean {
  return isInsideSiteFloors(x, z, pad, ALL_STRUCTURE_FLOORS);
}

const GRASS_TIER_CONFIGS = [
  { name: 'near', grid: 4, tileSize: 8.5, perChunk: 5500, farBoostXZ: 1.0, farBoostY: 1.0 },
  { name: 'mid', grid: 4, tileSize: 21.5, perChunk: 3500, farBoostXZ: 1.38, farBoostY: 1.12 },
  { name: 'far', grid: 4, tileSize: 38.5, perChunk: 2250, farBoostXZ: 1.62, farBoostY: 1.24 },
] as const;
const FLOWER_NEAR_TILE = 34;
const FLOWER_FAR_TILE = 68;

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _normalOut = { x: 0, y: 1, z: 0 };
const _white = new THREE.Color(0xffffff);

// Known pushable physics prop locations from physics/world.ts so static props never overlap them
const PUSHABLE_PROP_EXCLUSIONS: ReadonlyArray<[number, number]> = [
  [3.4, 21.5], [4.5, 20.6], [-3.6, 18.2], [-2.4, 12.0], [4.8, 14.5],
  [29.5, 22.8], [31.2, 21.2], [32.8, 27.6], [37.5, 26.8], [38.6, 25.5],
  [31.0, 26.2], [76.5, 36.0], [78.2, 37.5], [75.2, 42.5], [40.5, 19.8],
  [-38.5, -9.5], [-45.2, -15.0], [7.5, -16.5], [-7.5, -19.2], [28.4, -31.8], [31.5, -35.8],
  [-42.5, -59.5], [-49.2, -61.8], [11.2, -166.5], [16.5, -172.0],
  [-105.5, 105.2], [-110.2, 110.8], [-204.2, 179.5], [-206.0, 178.0], [-214.5, 181.2], [-202.8, 176.2],
  [119.5, 89.5], [124.2, 94.0], [176.5, 141.5], [174.8, 147.8],
  [16.5, -279.0], [32.0, -273.5], [24.5, -280.2], [-142.2, -132.4], [-147.5, -137.0],
];

interface GrassChunkSlot {
  mesh: THREE.InstancedMesh;
  tx: number;
  tz: number;
  desiredTx: number;
  desiredTz: number;
  inFlightJobId: number;
  visibleCount: number;
}

interface GrassTierState {
  grid: number;
  tileSize: number;
  perChunk: number;
  farBoostXZ: number;
  farBoostY: number;
  saltOffset: number;
  lastMinTx: number;
  lastMinTz: number;
  chunks: GrassChunkSlot[];
}

interface FlowerChunkSlot {
  stemInst: THREE.InstancedMesh;
  petalInst: THREE.InstancedMesh;
  centerInst: THREE.InstancedMesh;
  tx: number;
  tz: number;
  desiredTx: number;
  desiredTz: number;
  inFlightJobId: number;
  visibleCount: number;
}

interface FlowerTierState {
  grid: number;
  tileSize: number;
  perChunk: number;
  scaleBoost: number;
  saltOffset: number;
  lastMinTx: number;
  lastMinTz: number;
  chunks: FlowerChunkSlot[];
}

interface FlowerSpeciesPool {
  species: FlowerSpecies;
  minScale: number;
  maxScale: number;
  nearTier: FlowerTierState;
  farTier: FlowerTierState;
}

interface PlacedCoord {
  x: number;
  z: number;
  r: number;
}

function safePow(base: number, exp: number): number {
  return Math.pow(Math.max(0, base), exp);
}

interface TransformSpec {
  pos?: [number, number, number];
  rot?: [number, number, number];
  scale?: [number, number, number];
}

function placeGeometry(geo: THREE.BufferGeometry, spec: TransformSpec): THREE.BufferGeometry {
  if (spec.scale) geo.scale(spec.scale[0], spec.scale[1], spec.scale[2]);
  if (spec.rot) {
    if (spec.rot[0] !== 0) geo.rotateX(spec.rot[0]);
    if (spec.rot[1] !== 0) geo.rotateY(spec.rot[1]);
    if (spec.rot[2] !== 0) geo.rotateZ(spec.rot[2]);
  }
  if (spec.pos) geo.translate(spec.pos[0], spec.pos[1], spec.pos[2]);
  return geo;
}

/**
 * Merges indexed or non-indexed geometries cleanly without returning null and disposes inputs.
 */
function safeMerge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (parts.length === 0) {
    throw new Error('safeMerge requires at least one BufferGeometry');
  }
  const allIndexed = parts.every((p) => p.index !== null);
  const prepared = parts.map((p) => {
    const g = allIndexed || p.index === null ? p : p.toNonIndexed();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    return g;
  });

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < parts.length; i++) {
    if (prepared[i] !== parts[i]) prepared[i].dispose();
    parts[i].dispose();
  }
  if (!merged) {
    throw new Error('safeMerge failed to combine geometries');
  }
  merged.computeVertexNormals();
  return merged;
}

interface LeafSpec {
  width: number;
  length: number;
  segsW?: number;
  segsH?: number;
  tipTaper?: number;
  archZ?: number;
  archDrop?: number;
  cupAmp?: number;
  serrateFreq?: number;
  serrateAmp?: number;
  heartBase?: boolean;
}

/**
 * Builds a sculpted arched leaf blade grounded at (0, 0, 0) growing along +Y with V-cupped midrib.
 */
function createBotanicalLeafGeometry(opts: LeafSpec): THREE.BufferGeometry {
  const segsW = opts.segsW ?? 2;
  const segsH = opts.segsH ?? 3;
  const tipTaper = opts.tipTaper ?? 0.72;
  const archZ = opts.archZ ?? 0.08;
  const archDrop = opts.archDrop ?? 0.14;
  const cupAmp = opts.cupAmp ?? 0.022;
  const serrateFreq = opts.serrateFreq ?? 0;
  const serrateAmp = opts.serrateAmp ?? 0;

  const geo = new THREE.PlaneGeometry(opts.width, opts.length, segsW, segsH);
  geo.translate(0, opts.length * 0.5, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const halfW = Math.max(1e-4, opts.width * 0.5);

  for (let v = 0; v < pos.count; v++) {
    const x = pos.getX(v);
    const y = pos.getY(v);
    const u = THREE.MathUtils.clamp(y / opts.length, 0, 1);
    const xNorm = x / halfW;

    let env = Math.sin(safePow(u, tipTaper) * Math.PI);
    if (opts.heartBase) {
      env = u < 0.28 ? 0.35 + (u / 0.28) * 0.85 : Math.sin(safePow((u - 0.12) / 0.88, 0.72) * Math.PI) * 1.15;
    }
    if (serrateFreq > 0 && serrateAmp > 0) {
      env *= 1.0 + Math.sin(u * serrateFreq) * serrateAmp;
    }

    const finalX = x * Math.max(0.06, env);
    const cup = (Math.abs(xNorm) - 0.35) * cupAmp * env;
    const z = u * u * archZ + cup;
    const finalY = y * (1 - u * archDrop);
    pos.setXYZ(v, finalX, finalY, z);
  }
  geo.computeVertexNormals();
  return geo;
}

interface PetalSpec {
  width: number;
  length: number;
  segsW?: number;
  segsH?: number;
  baseWidth?: number;
  widthPower?: number;
  tipNotch?: number;
  cupDepth?: number;
  curlTip?: number;
  crinkleAmp?: number;
  crinkleFreq?: number;
}

/**
 * Builds a cupped, curled, and optionally notched or crinkled botanical flower petal.
 */
function createSculptedPetalGeometry(opts: PetalSpec): THREE.BufferGeometry {
  const segsW = opts.segsW ?? 2;
  const segsH = opts.segsH ?? 2;
  const baseWidth = opts.baseWidth ?? 0.24;
  const widthPower = opts.widthPower ?? 0.68;
  const tipNotch = opts.tipNotch ?? 0;
  const cupDepth = opts.cupDepth ?? 0.025;
  const curlTip = opts.curlTip ?? 0.02;
  const crinkleAmp = opts.crinkleAmp ?? 0;
  const crinkleFreq = opts.crinkleFreq ?? 0;

  const geo = new THREE.PlaneGeometry(opts.width, opts.length, segsW, segsH);
  geo.translate(0, opts.length * 0.5, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const halfW = Math.max(1e-4, opts.width * 0.5);

  for (let v = 0; v < pos.count; v++) {
    const x = pos.getX(v);
    let y = pos.getY(v);
    const t = THREE.MathUtils.clamp(y / opts.length, 0, 1);
    const xNorm = x / halfW;

    const wScale = baseWidth + (1 - baseWidth) * Math.sin(safePow(t, widthPower) * Math.PI * 0.94);
    const finalX = x * wScale;

    if (tipNotch > 0 && t > 0.84 && Math.abs(xNorm) < 0.35) {
      y -= tipNotch * (1 - Math.abs(xNorm) / 0.35);
    }

    const cup = (xNorm * xNorm) * cupDepth - Math.sin(t * Math.PI) * 0.016;
    const curl = safePow(t, 2.2) * curlTip;
    const crinkle = crinkleAmp > 0 ? Math.sin(xNorm * crinkleFreq) * crinkleAmp * t : 0;
    pos.setXYZ(v, finalX, y, cup + curl + crinkle);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a fluted floral calyx cup with outward-flared green sepal bracts.
 */
function createCalyxCupGeometry(baseR: number, topR: number, height: number, sepalCount: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, 0.0),
        new THREE.Vector2(baseR, height * 0.15),
        new THREE.Vector2(topR, height),
        new THREE.Vector2(topR * 0.72, height * 0.85),
      ],
      Math.max(6, sepalCount * 2),
      baseR * 0.16,
      sepalCount
    ),
  ];
  for (let s = 0; s < sepalCount; s++) {
    const ang = (s / sepalCount) * Math.PI * 2;
    const sepal = createBotanicalLeafGeometry({
      width: topR * 0.65,
      length: height * 1.15,
      segsW: 1,
      segsH: 2,
      archZ: -height * 0.4,
      cupAmp: 0.004,
    });
    placeGeometry(sepal, {
      rot: [-0.95, ang, 0],
      pos: [Math.sin(ang) * topR * 0.82, height * 0.82, Math.cos(ang) * topR * 0.82],
    });
    parts.push(sepal);
  }
  return safeMerge(parts);
}

function buildFlowerPrototype(species: FlowerSpecies): {
  stemGeo: THREE.BufferGeometry;
  petalGeo: THREE.BufferGeometry;
  centerGeo: THREE.BufferGeometry;
} {
  const stemParts: THREE.BufferGeometry[] = [];
  const petalParts: THREE.BufferGeometry[] = [];
  const centerParts: THREE.BufferGeometry[] = [];

  if (species === 'cosmos') {
    const headPos: [number, number, number] = [0.012, 0.545, 0.018];
    stemParts.push(
      createTaperedTubeGeometry(
        [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0.022, 0.18, 0.008),
          new THREE.Vector3(-0.008, 0.36, 0.014),
          new THREE.Vector3(headPos[0], headPos[1], headPos[2]),
        ],
        5,
        5,
        (t) => THREE.MathUtils.lerp(0.017, 0.009, t),
        1.2
      )
    );
    for (let lf = 0; lf < 3; lf++) {
      const leaf = createBotanicalLeafGeometry({
        width: 0.088,
        length: 0.21,
        segsW: 2,
        segsH: 3,
        archZ: 0.085,
        serrateFreq: 18,
        serrateAmp: 0.24,
      });
      placeGeometry(leaf, {
        rot: [0.55, lf * 2.25 + 0.4, 0],
        pos: [0.006, 0.09 + lf * 0.11, 0.006],
      });
      stemParts.push(leaf);
    }
    stemParts.push(
      placeGeometry(createCalyxCupGeometry(0.016, 0.044, 0.036, 5), {
        rot: [0.14, 0, 0],
        pos: [headPos[0], headPos[1] - 0.026, headPos[2]],
      })
    );

    // Dual-layer notched & cupped cosmos petals
    for (let p = 0; p < 7; p++) {
      const ang = (p / 7) * Math.PI * 2;
      const pet = createSculptedPetalGeometry({
        width: 0.115,
        length: 0.165,
        segsW: 2,
        segsH: 2,
        tipNotch: 0.016,
        cupDepth: 0.020,
        curlTip: 0.024,
      });
      placeGeometry(pet, {
        rot: [-Math.PI * 0.37, ang, 0],
        pos: [-Math.sin(ang) * 0.030 + headPos[0], headPos[1] + 0.006, -Math.cos(ang) * 0.030 + headPos[2]],
      });
      petalParts.push(pet);
    }
    for (let p = 0; p < 4; p++) {
      const ang = (p / 4) * Math.PI * 2 + 0.38;
      const pet = createSculptedPetalGeometry({
        width: 0.092,
        length: 0.132,
        segsW: 2,
        segsH: 2,
        tipNotch: 0.012,
        cupDepth: 0.022,
        curlTip: 0.015,
      });
      placeGeometry(pet, {
        rot: [-Math.PI * 0.28, ang, 0],
        pos: [-Math.sin(ang) * 0.026 + headPos[0], headPos[1] + 0.012, -Math.cos(ang) * 0.026 + headPos[2]],
      });
      petalParts.push(pet);
    }

    const cushion = new THREE.SphereGeometry(0.056, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.65);
    const cp = cushion.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < cp.count; v++) {
      const vx = cp.getX(v);
      const vy = cp.getY(v);
      const vz = cp.getZ(v);
      const bump = 1 + Math.sin(vx * 85) * Math.cos(vz * 85) * 0.09;
      cp.setXYZ(v, vx * bump, vy * 0.62 * bump, vz * bump);
    }
    placeGeometry(cushion, { pos: [headPos[0], headPos[1] + 0.014, headPos[2]] });
    centerParts.push(cushion);

    // Delicate outer anther ring around the domed pollen cushion
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const anther = PERF_FLAGS.opt_meshopt_foliage_lods
        ? new THREE.OctahedronGeometry(0.011, 0)
        : new THREE.SphereGeometry(0.011, 4, 2);
      placeGeometry(anther, {
        pos: [headPos[0] + Math.cos(ang) * 0.048, headPos[1] + 0.022, headPos[2] + Math.sin(ang) * 0.048],
      });
      centerParts.push(anther);
    }
  } else if (species === 'sunflower') {
    const headPos: [number, number, number] = [0.0, 0.99, 0.095];
    const headTiltX = 0.48;
    stemParts.push(
      createTaperedTubeGeometry(
        [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0.024, 0.34, 0.016),
          new THREE.Vector3(-0.008, 0.68, 0.042),
          new THREE.Vector3(headPos[0], headPos[1] - 0.03, headPos[2] - 0.02),
        ],
        6,
        6,
        (t) => THREE.MathUtils.lerp(0.034, 0.022, t),
        1.5
      )
    );
    for (let lf = 0; lf < 3; lf++) {
      const leaf = createBotanicalLeafGeometry({
        width: 0.21,
        length: 0.30,
        segsW: 2,
        segsH: 3,
        archZ: 0.12,
        archDrop: 0.22,
        serrateFreq: 14,
        serrateAmp: 0.14,
        heartBase: true,
      });
      placeGeometry(leaf, {
        rot: [0.68, lf * 2.1 + 0.3, 0],
        pos: [0, 0.20 + lf * 0.23, lf * 0.015],
      });
      stemParts.push(leaf);
    }
    stemParts.push(
      placeGeometry(createCalyxCupGeometry(0.034, 0.135, 0.072, 8), {
        rot: [headTiltX, 0, 0],
        pos: [headPos[0], headPos[1] - 0.02, headPos[2] - 0.02],
      })
    );

    // 11 outer + 7 inner golden ray petals angled cleanly around the tilted head
    for (let p = 0; p < 11; p++) {
      const ang = (p / 11) * Math.PI * 2;
      const pet = createSculptedPetalGeometry({
        width: 0.072,
        length: 0.21,
        segsW: 2,
        segsH: 2,
        widthPower: 0.58,
        cupDepth: 0.018,
        curlTip: 0.025,
      });
      placeGeometry(pet, {
        rot: [-Math.PI * 0.44, ang, 0],
        pos: [-Math.sin(ang) * 0.095, 0, -Math.cos(ang) * 0.095],
      });
      placeGeometry(pet, { rot: [headTiltX, 0, 0], pos: headPos });
      petalParts.push(pet);
    }
    for (let p = 0; p < 7; p++) {
      const ang = (p / 7) * Math.PI * 2 + 0.28;
      const pet = createSculptedPetalGeometry({
        width: 0.062,
        length: 0.165,
        segsW: 2,
        segsH: 2,
        widthPower: 0.62,
        cupDepth: 0.02,
        curlTip: 0.012,
      });
      placeGeometry(pet, {
        rot: [-Math.PI * 0.34, ang, 0],
        pos: [-Math.sin(ang) * 0.088, 0.01, -Math.cos(ang) * 0.088],
      });
      placeGeometry(pet, { rot: [headTiltX, 0, 0], pos: headPos });
      petalParts.push(pet);
    }

    const seedDisc = new THREE.SphereGeometry(0.136, 10, 4, 0, Math.PI * 2, 0, Math.PI * 0.56);
    const sp = seedDisc.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < sp.count; v++) {
      const vx = sp.getX(v);
      const vy = sp.getY(v);
      const vz = sp.getZ(v);
      const rad = Math.hypot(vx, vz);
      const angle = Math.atan2(vz, vx);
      const spiral = 1 + Math.sin(rad * 75 + angle * 8) * 0.075;
      sp.setXYZ(v, vx * spiral, vy * 0.38 * spiral, vz * spiral);
    }
    placeGeometry(seedDisc, { rot: [headTiltX, 0, 0], pos: [headPos[0], headPos[1] + 0.008, headPos[2] + 0.004] });
    centerParts.push(seedDisc);

    // Raised outer floret collar ring framing the textured seed head
    const floretRing = new THREE.TorusGeometry(0.118, 0.014, 4, 12);
    placeGeometry(floretRing, { rot: [Math.PI * 0.5, 0, 0], pos: [0, 0.014, 0] });
    placeGeometry(floretRing, { rot: [headTiltX, 0, 0], pos: [headPos[0], headPos[1] + 0.006, headPos[2] + 0.003] });
    centerParts.push(floretRing);
  } else if (species === 'bluebell') {
    const crookPts = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.015, 0.21, 0),
      new THREE.Vector3(0.085, 0.41, 0.01),
      new THREE.Vector3(0.195, 0.455, 0.022),
      new THREE.Vector3(0.255, 0.375, 0.03),
    ];
    stemParts.push(
      createTaperedTubeGeometry(crookPts, 7, 4, (t) => THREE.MathUtils.lerp(0.015, 0.007, t), 1.4)
    );
    for (let lf = 0; lf < 3; lf++) {
      const strap = createBotanicalLeafGeometry({
        width: 0.052,
        length: 0.30,
        segsW: 1,
        segsH: 3,
        tipTaper: 0.65,
        archZ: 0.14,
        archDrop: 0.18,
      });
      placeGeometry(strap, {
        rot: [0.35, (lf / 3) * Math.PI * 2 + 0.4, 0],
        pos: [0, 0.01, 0],
      });
      stemParts.push(strap);
    }

    const bellAnchors: Array<{ pos: [number, number, number]; tilt: [number, number, number]; scale: number }> = [
      { pos: [0.115, 0.39, 0.012], tilt: [0.08, 0, -0.22], scale: 1.05 },
      { pos: [0.195, 0.425, 0.022], tilt: [0.05, 0.4, -0.28], scale: 0.96 },
      { pos: [0.255, 0.345, 0.03], tilt: [0.06, -0.3, -0.34], scale: 0.85 },
    ];
    for (const ba of bellAnchors) {
      const pedicel = createTaperedTubeGeometry(
        [
          new THREE.Vector3(ba.pos[0] * 0.94, ba.pos[1] + 0.056, ba.pos[2] * 0.94),
          new THREE.Vector3(ba.pos[0], ba.pos[1] + 0.026, ba.pos[2]),
        ],
        2,
        4,
        (t) => THREE.MathUtils.lerp(0.006, 0.0045, t),
        1.0
      );
      stemParts.push(pedicel);

      const calyx = createCalyxCupGeometry(0.012, 0.028, 0.026, 4);
      placeGeometry(calyx, { rot: [Math.PI + ba.tilt[0], ba.tilt[1], ba.tilt[2]], pos: [ba.pos[0], ba.pos[1] + 0.03, ba.pos[2]], scale: [ba.scale, ba.scale, ba.scale] });
      stemParts.push(calyx);

      // Pleated hanging bell corolla with 6 flared scalloped tips at bottom (v=0)
      const bell = createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.056, -0.068),
          new THREE.Vector2(0.042, -0.045),
          new THREE.Vector2(0.030, -0.012),
          new THREE.Vector2(0.022, 0.022),
          new THREE.Vector2(0.0, 0.034),
        ],
        10,
        0.013,
        5
      );
      placeGeometry(bell, {
        rot: ba.tilt,
        pos: [ba.pos[0], ba.pos[1] - 0.008, ba.pos[2]],
        scale: [ba.scale, ba.scale, ba.scale],
      });
      petalParts.push(bell);

      const stamen = PERF_FLAGS.opt_meshopt_foliage_lods
        ? new THREE.OctahedronGeometry(0.015, 0)
        : new THREE.SphereGeometry(0.015, 4, 2);
      placeGeometry(stamen, {
        pos: [ba.pos[0], ba.pos[1] - 0.065 * ba.scale, ba.pos[2]],
      });
      centerParts.push(stamen);
    }
  } else if (species === 'lavender') {
    const stalks: Array<{ x: number; z: number; h: number; rx: number; rz: number }> = [
      { x: 0.0, z: 0.0, h: 0.60, rx: 0.04, rz: -0.04 },
      { x: -0.07, z: 0.05, h: 0.53, rx: 0.14, rz: 0.16 },
      { x: 0.075, z: -0.04, h: 0.56, rx: -0.12, rz: -0.15 },
    ];
    for (let lf = 0; lf < 6; lf++) {
      const ang = (lf / 6) * Math.PI * 2 + 0.2;
      const leaf = createBotanicalLeafGeometry({
        width: 0.032,
        length: 0.22,
        segsW: 1,
        segsH: 3,
        archZ: 0.10,
        archDrop: 0.12,
      });
      placeGeometry(leaf, { rot: [0.42, ang, 0], pos: [0, 0.01, 0] });
      stemParts.push(leaf);
    }

    for (const st of stalks) {
      const topY = st.h * 0.68;
      stemParts.push(
        createTaperedTubeGeometry(
          [
            new THREE.Vector3(0, 0, 0),
            new THREE.Vector3(st.x * 0.4, topY * 0.52, st.z * 0.4),
            new THREE.Vector3(st.x, topY + 0.14, st.z),
          ],
          5,
          4,
          (t) => THREE.MathUtils.lerp(0.013, 0.006, t),
          1.2
        )
      );

      // Sculpted tiered verticillaster flower spike (4 scalloped floret whorls, zero flat cones!)
      const spikePts: THREE.Vector2[] = [new THREE.Vector2(0.008, 0.0)];
      const whorls = 4;
      for (let w = 0; w < whorls; w++) {
        const y0 = w * 0.048;
        const t = w / whorls;
        const rMax = THREE.MathUtils.lerp(0.043, 0.023, t);
        spikePts.push(new THREE.Vector2(rMax, y0 + 0.022));
        spikePts.push(new THREE.Vector2(rMax * 0.42, y0 + 0.044));
      }
      spikePts.push(new THREE.Vector2(0.0, whorls * 0.048 + 0.018));

      const spike = createPleatedLatheGeometry(spikePts, 6, 0.009, 4);
      placeGeometry(spike, {
        rot: [st.rx, 0, st.rz],
        pos: [st.x * 0.85, topY - 0.02, st.z * 0.85],
      });
      petalParts.push(spike);

      // Protruding floret anther pips along mid-spike
      for (let pip = 0; pip < 3; pip++) {
        const pAng = pip * 2.1 + st.x * 12;
        const bead = PERF_FLAGS.opt_meshopt_foliage_lods
          ? new THREE.OctahedronGeometry(0.013, 0)
          : new THREE.SphereGeometry(0.013, 4, 2);
        placeGeometry(bead, {
          pos: [st.x * 0.9 + Math.cos(pAng) * 0.030, topY + 0.03 + pip * 0.045, st.z * 0.9 + Math.sin(pAng) * 0.030],
        });
        centerParts.push(bead);
      }
    }
  } else {
    // Poppy: slender curved stem + deeply serrated leaves + 2-sepal calyx + 2-layer crinkled silken cup + ribbed seed urn
    const headPos: [number, number, number] = [0.018, 0.505, 0.012];
    stemParts.push(
      createTaperedTubeGeometry(
        [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(-0.014, 0.18, 0.010),
          new THREE.Vector3(0.024, 0.35, -0.008),
          new THREE.Vector3(headPos[0], headPos[1], headPos[2]),
        ],
        5,
        5,
        (t) => THREE.MathUtils.lerp(0.014, 0.008, t),
        1.2
      )
    );
    for (let lf = 0; lf < 3; lf++) {
      const leaf = createBotanicalLeafGeometry({
        width: 0.095,
        length: 0.22,
        segsW: 2,
        segsH: 3,
        archZ: 0.09,
        serrateFreq: 22,
        serrateAmp: 0.28,
      });
      placeGeometry(leaf, {
        rot: [0.64, (lf / 3) * Math.PI * 2 + 0.5, 0],
        pos: [0, 0.03 + lf * 0.04, 0],
      });
      stemParts.push(leaf);
    }
    stemParts.push(
      placeGeometry(createCalyxCupGeometry(0.014, 0.044, 0.034, 4), {
        pos: [headPos[0], headPos[1] - 0.022, headPos[2]],
      })
    );

    // 4 broad outer + 3 inner silken crinkled cupped bowl petals
    for (let p = 0; p < 4; p++) {
      const ang = (p / 4) * Math.PI * 2;
      const pet = createSculptedPetalGeometry({
        width: 0.165,
        length: 0.155,
        segsW: 2,
        segsH: 3,
        baseWidth: 0.28,
        widthPower: 0.62,
        cupDepth: 0.036,
        curlTip: 0.010,
        crinkleAmp: 0.011,
        crinkleFreq: 14,
      });
      placeGeometry(pet, {
        rot: [-Math.PI * 0.27, ang, 0],
        pos: [-Math.sin(ang) * 0.022 + headPos[0], headPos[1] + 0.006, -Math.cos(ang) * 0.022 + headPos[2]],
      });
      petalParts.push(pet);
    }
    for (let p = 0; p < 3; p++) {
      const ang = (p / 3) * Math.PI * 2 + 0.52;
      const pet = createSculptedPetalGeometry({
        width: 0.140,
        length: 0.135,
        segsW: 2,
        segsH: 2,
        baseWidth: 0.28,
        widthPower: 0.65,
        cupDepth: 0.032,
        curlTip: -0.005,
        crinkleAmp: 0.009,
        crinkleFreq: 14,
      });
      placeGeometry(pet, {
        rot: [-Math.PI * 0.19, ang, 0],
        pos: [-Math.sin(ang) * 0.018 + headPos[0], headPos[1] + 0.012, -Math.cos(ang) * 0.018 + headPos[2]],
      });
      petalParts.push(pet);
    }

    // Ribbed poppy seed capsule + dark-anther stamen halo
    const urn = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, 0.0),
        new THREE.Vector2(0.028, 0.015),
        new THREE.Vector2(0.042, 0.045),
        new THREE.Vector2(0.036, 0.072),
        new THREE.Vector2(0.046, 0.078),
        new THREE.Vector2(0.0, 0.082),
      ],
      8,
      0.006,
      6
    );
    placeGeometry(urn, { pos: [headPos[0], headPos[1] + 0.005, headPos[2]] });
    centerParts.push(urn);

    for (let a = 0; a < 6; a++) {
      const ang = (a / 6) * Math.PI * 2;
      const pip = PERF_FLAGS.opt_meshopt_foliage_lods
        ? new THREE.OctahedronGeometry(0.013, 0)
        : new THREE.SphereGeometry(0.013, 4, 2);
      placeGeometry(pip, {
        pos: [headPos[0] + Math.cos(ang) * 0.048, headPos[1] + 0.045, headPos[2] + Math.sin(ang) * 0.048],
      });
      centerParts.push(pip);
    }
  }

  return {
    stemGeo: safeMerge(stemParts),
    petalGeo: safeMerge(petalParts),
    centerGeo: safeMerge(centerParts),
  };
}

export class ForestUndergrowth {
  public readonly group = new THREE.Group();
  public readonly rockColliders: StaticCylinderCollider[] = [];
  private readonly bag = new DisposableBag();

  // Rolling toroidal frustum-culled grass tiers (180,000 total tufts at full density)
  private readonly grassMat: THREE.ShaderMaterial;
  private readonly grassTiers: GrassTierState[] = [];
  private grassDensityRatio = 1.0;
  private flowerDensityRatio = 1.0;
  private readonly mowPatches: Array<{ x: number; z: number; rSq: number; radius: number; expiresDay: number }> = [];
  private mowPatchesPacked = new Float32Array(0);
  private chunkWorker: Worker | null = null;
  private nextWorkerJobId = 1;
  private readonly completedChunkQueue: WorkerChunkResponse[] = [];
  private _syncMatsScratch = new Float32Array(5500 * 16);
  private _syncColAScratch = new Float32Array(5500 * 3);
  private _syncColBScratch = new Float32Array(5500 * 3);

  // Rolling 5-species frustum-culled wildflower chunks (total 6,000 instances)
  private readonly flowerPools: FlowerSpeciesPool[] = [];

  constructor(scene: THREE.Scene, shared: SharedPainterlyUniforms, brushes: BrushTextureSet) {
    const rng = new SeededRandom(91337);

    // 1. Two-tier ultra-thin tall meadow tuft geometries & 4x4 frustum-culled toroidal chunk grids
    const nearTuftGeo = this.bag.add(this.createGrassTuftGeometry(11, 3));
    const farTuftGeo = this.bag.add(this.createGrassTuftGeometry(8, 2));
    const nearPhases = new Float32Array(5500);
    const farPhases = new Float32Array(3500);
    for (let i = 0; i < nearPhases.length; i++) nearPhases[i] = rng.next();
    for (let i = 0; i < farPhases.length; i++) farPhases[i] = rng.next();
    nearTuftGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(nearPhases, 1));
    farTuftGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(farPhases, 1));

    this.grassMat = this.bag.add(
      new THREE.ShaderMaterial({
        uniforms: {
          uGrassMap: { value: brushes.grassStrokeMap },
          uTime: shared.uTime,
          uWindDir: shared.uWindDir,
          uWindStrength: shared.uWindStrength,
          uHeroPos: shared.uHeroPos,
          uSunDir: shared.uSunDir,
          uSunColor: shared.uSunColor,
          uShadowTint: shared.uShadowTint,
          uSkyColor: shared.uSkyColor,
          uFogColor: shared.uFogColor,
          uSunGlowColor: shared.uSunGlowColor,
          uFogDensity: shared.uFogDensity,
          uNightFactor: shared.uNightFactor,
        },
        vertexShader: GRASS_VERTEX_SHADER,
        fragmentShader: GRASS_FRAGMENT_SHADER,
        side: THREE.DoubleSide,
      })
    );

    GRASS_TIER_CONFIGS.forEach((cfg, tierIdx) => {
      const geo = cfg.name === 'near' ? nearTuftGeo : farTuftGeo;
      const chunks: GrassChunkSlot[] = [];
      const totalSlots = cfg.grid * cfg.grid;
      for (let c = 0; c < totalSlots; c++) {
        const mesh = this.bag.add(new THREE.InstancedMesh(geo, this.grassMat, cfg.perChunk));
        mesh.setColorAt(0, _white);
        mesh.frustumCulled = true;
        mesh.matrixAutoUpdate = false;
        mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), cfg.tileSize);
        mesh.count = 0;
        mesh.visible = false;
        this.group.add(mesh);
        chunks.push({
          mesh,
          tx: 999999,
          tz: 999999,
          desiredTx: 999999,
          desiredTz: 999999,
          inFlightJobId: 0,
          visibleCount: 0,
        });
      }
      this.grassTiers.push({
        grid: cfg.grid,
        tileSize: cfg.tileSize,
        perChunk: cfg.perChunk,
        farBoostXZ: cfg.farBoostXZ,
        farBoostY: cfg.farBoostY,
        saltOffset: (tierIdx + 1) * 100003,
        lastMinTx: 999999,
        lastMinTz: 999999,
        chunks,
      });
    });

    // 2. Five sculpted botanical wildflower species pools (6,000 toroidal frustum-culled instances total)
    this.buildFlowerPools(rng, shared, brushes);

    // Populate initial spawn meadows immediately
    this.syncRollingFoliage(0, 26, true);

    // 3. Regional static flora, boulders, stumps, glowing mushrooms & cottage/meadow props
    this.buildFerns(rng, shared, brushes);
    this.buildShoreCattails(rng, shared, brushes);
    this.buildBushes(rng, shared, brushes);
    this.buildRocksAndStumps(rng, shared, brushes);
    this.buildGlowingMushrooms(rng, shared, brushes);
    this.buildCottageAndMeadowProps(rng, shared, brushes);
    this.buildGodRays(shared);

    this.group.updateMatrixWorld(true);
    for (const child of this.group.children) {
      child.matrixAutoUpdate = false;
    }
    this.group.matrixAutoUpdate = false;
    scene.add(this.group);
  }

  private createFlowerTier(
    grid: number,
    tileSize: number,
    perChunk: number,
    scaleBoost: number,
    saltOffset: number,
    stemGeo: THREE.BufferGeometry,
    petalGeo: THREE.BufferGeometry,
    centerGeo: THREE.BufferGeometry,
    stemMat: THREE.Material,
    petalMat: THREE.Material,
    centerMat: THREE.Material
  ): FlowerTierState {
    const chunks: FlowerChunkSlot[] = [];
    const totalSlots = grid * grid;
    for (let c = 0; c < totalSlots; c++) {
      const stemInst = this.bag.add(new THREE.InstancedMesh(stemGeo, stemMat, perChunk));
      const petalInst = this.bag.add(new THREE.InstancedMesh(petalGeo, petalMat, perChunk));
      const centerInst = this.bag.add(new THREE.InstancedMesh(centerGeo, centerMat, perChunk));
      stemInst.setColorAt(0, _white);
      petalInst.setColorAt(0, _white);
      for (const m of [stemInst, petalInst, centerInst]) {
        m.frustumCulled = true;
        m.matrixAutoUpdate = false;
        m.boundingSphere = new THREE.Sphere(new THREE.Vector3(), tileSize);
        m.count = 0;
        m.visible = false;
      }
      this.group.add(stemInst, petalInst, centerInst);
      chunks.push({
        stemInst,
        petalInst,
        centerInst,
        tx: 999999,
        tz: 999999,
        desiredTx: 999999,
        desiredTz: 999999,
        inFlightJobId: 0,
        visibleCount: 0,
      });
    }
    return {
      grid,
      tileSize,
      perChunk,
      scaleBoost,
      saltOffset,
      lastMinTx: 999999,
      lastMinTz: 999999,
      chunks,
    };
  }

  private buildFlowerPools(_rng: SeededRandom, shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const sharedStemMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x357536,
        accentColor: 0x67ad47,
        brushMap: brushes.impastoMap,
        brushScale: 1.1,
        rimStrength: 0.24,
        swayAmount: 0.85,
        reactToHero: true,
        side: THREE.DoubleSide,
      })
    );
    const sharedPetalMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xffffff,
        accentColor: 0xfff5db,
        brushMap: brushes.impastoMap,
        brushScale: 1.5,
        strokeContrast: 0.38,
        rimStrength: 0.54,
        emissiveColor: 0xffe4a8,
        emissiveStrength: 0.05,
        nightEmissiveBoost: 0.16,
        swayAmount: 0.85,
        reactToHero: true,
        side: THREE.DoubleSide,
      })
    );
    const brightPetalMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xffffff,
        accentColor: 0xf4f0ff,
        brushMap: brushes.impastoMap,
        brushScale: 1.5,
        strokeContrast: 0.36,
        rimStrength: 0.56,
        emissiveColor: 0xd9f2ff,
        emissiveStrength: 0.08,
        nightEmissiveBoost: 0.65,
        swayAmount: 0.85,
        reactToHero: true,
        side: THREE.DoubleSide,
      })
    );

    const centerConfigs: Record<FlowerSpecies, { base: number; accent: number; emissive: number; boost: number }> = {
      cosmos: { base: 0xffcf3b, accent: 0xfff0a6, emissive: 0xffca45, boost: 0.35 },
      sunflower: { base: 0x4e2d18, accent: 0x996126, emissive: 0xffb338, boost: 0.10 },
      bluebell: { base: 0xfff3c4, accent: 0xffffff, emissive: 0xffe28a, boost: 0.65 },
      lavender: { base: 0xf2d9ff, accent: 0xffeaa8, emissive: 0xd8a8ff, boost: 0.45 },
      poppy: { base: 0x2d1e36, accent: 0x997332, emissive: 0xffcc66, boost: 0.12 },
    };

    const specs: Array<{ species: FlowerSpecies; count: number; nearRatio: number; minScale: number; maxScale: number }> = [
      { species: 'cosmos', count: 1400, nearRatio: 0.70, minScale: 0.72, maxScale: 1.24 },
      { species: 'lavender', count: 1450, nearRatio: 0.70, minScale: 0.78, maxScale: 1.28 },
      { species: 'poppy', count: 1250, nearRatio: 0.70, minScale: 0.72, maxScale: 1.18 },
      { species: 'bluebell', count: 1100, nearRatio: 0.70, minScale: 0.78, maxScale: 1.24 },
      { species: 'sunflower', count: 800, nearRatio: 0.70, minScale: 0.74, maxScale: 1.16 },
    ];

    specs.forEach((spec, idx) => {
      const { stemGeo, petalGeo, centerGeo } = buildFlowerPrototype(spec.species);
      const cc = centerConfigs[spec.species];
      const centerMat = createPainterlySurfaceMaterial(shared, {
        baseColor: cc.base,
        accentColor: cc.accent,
        emissiveColor: cc.emissive,
        emissiveStrength: 0.06,
        nightEmissiveBoost: cc.boost,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.32,
        swayAmount: 0.85,
        reactToHero: true,
      });
      const petalMat = spec.species === 'bluebell' || spec.species === 'lavender' ? brightPetalMat : sharedPetalMat;
      this.bag.addMany(stemGeo, petalGeo, centerGeo, centerMat);

      const nearCount = Math.floor(spec.count * spec.nearRatio);
      const farCount = spec.count - nearCount;
      const nearPerChunk = Math.ceil(nearCount / 4);
      const farPerChunk = Math.ceil(farCount / 4);
      const saltBase = (idx + 1) * 97151;

      this.flowerPools.push({
        species: spec.species,
        minScale: spec.minScale,
        maxScale: spec.maxScale,
        nearTier: this.createFlowerTier(
          2,
          FLOWER_NEAR_TILE,
          nearPerChunk,
          1.0,
          saltBase,
          stemGeo,
          petalGeo,
          centerGeo,
          sharedStemMat,
          petalMat,
          centerMat
        ),
        farTier: this.createFlowerTier(
          2,
          FLOWER_FAR_TILE,
          farPerChunk,
          1.12,
          saltBase + 31337,
          stemGeo,
          petalGeo,
          centerGeo,
          sharedStemMat,
          petalMat,
          centerMat
        ),
      });
    });
  }

  private ensureChunkWorker(): Worker | null {
    if (!PERF_FLAGS.opt_height_spatial_worker || typeof Worker === 'undefined') {
      return null;
    }
    if (!this.chunkWorker) {
      try {
        this.chunkWorker = new Worker(new URL('../workers/undergrowthWorker.ts', import.meta.url), {
          type: 'module',
        });
        this.chunkWorker.onmessage = (ev: MessageEvent<WorkerChunkResponse>) => {
          this.completedChunkQueue.push(ev.data);
        };
        this.chunkWorker.onerror = () => {
          this.chunkWorker?.terminate();
          this.chunkWorker = null;
          this.completedChunkQueue.length = 0;
          for (const tier of this.grassTiers) {
            for (const c of tier.chunks) c.inFlightJobId = 0;
            tier.lastMinTx = 999999;
          }
          for (const pool of this.flowerPools) {
            for (const tier of [pool.nearTier, pool.farTier]) {
              for (const c of tier.chunks) c.inFlightJobId = 0;
              tier.lastMinTx = 999999;
            }
          }
        };
      } catch {
        this.chunkWorker = null;
      }
    }
    return this.chunkWorker;
  }

  private repackMowPatches(): void {
    const arr = new Float32Array(this.mowPatches.length * 3);
    for (let i = 0; i < this.mowPatches.length; i++) {
      arr[i * 3] = this.mowPatches[i].x;
      arr[i * 3 + 1] = this.mowPatches[i].z;
      arr[i * 3 + 2] = this.mowPatches[i].rSq;
    }
    this.mowPatchesPacked = arr;
  }

  public update(heroX: number, heroZ: number, dayFloat = 0): void {
    this.pruneExpiredMowPatches(heroX, heroZ, dayFloat);
    this.drainCompletedChunks();
    this.syncRollingFoliage(heroX, heroZ, false);
  }

  private drainCompletedChunks(): void {
    let uploads = 0;
    while (this.completedChunkQueue.length > 0 && uploads < 6) {
      const msg = this.completedChunkQueue.shift()!;
      if (msg.kind === 'grass') {
        const tier = this.grassTiers[msg.tierIdx];
        const slot = tier?.chunks[msg.slotIdx];
        if (!slot || slot.inFlightJobId !== msg.jobId || slot.desiredTx !== msg.tx || slot.desiredTz !== msg.tz) {
          continue;
        }
        slot.inFlightJobId = 0;
        this.commitGrassChunkData(tier, slot, msg.tx, msg.tz, msg.vis, msg.minY, msg.maxY, msg.matrices, msg.colors);
        uploads++;
      } else {
        const pool = this.flowerPools[msg.poolIdx];
        const tier = msg.isFar ? pool?.farTier : pool?.nearTier;
        const slot = tier?.chunks[msg.slotIdx];
        if (!slot || slot.inFlightJobId !== msg.jobId || slot.desiredTx !== msg.tx || slot.desiredTz !== msg.tz) {
          continue;
        }
        slot.inFlightJobId = 0;
        this.commitFlowerChunkData(
          tier,
          slot,
          msg.tx,
          msg.tz,
          msg.vis,
          msg.minY,
          msg.maxY,
          msg.matrices,
          msg.petalColors,
          msg.stemColors
        );
        uploads++;
      }
    }
  }

  public pruneExpiredMowPatches(heroX: number, heroZ: number, dayFloat: number): void {
    if (this.mowPatches.length === 0 || dayFloat <= 0) return;
    let removedAny = false;
    for (let i = this.mowPatches.length - 1; i >= 0; i--) {
      const p = this.mowPatches[i];
      if (dayFloat >= p.expiresDay) {
        this.invalidateGrassOverlapping(p.x, p.z, p.radius);
        this.mowPatches.splice(i, 1);
        removedAny = true;
      }
    }
    if (removedAny) {
      this.repackMowPatches();
      this.syncRollingFoliage(heroX, heroZ, true);
    }
  }

  public mowGrassPatch(x: number, z: number, radius: number, dayFloat: number): number {
    const s = sampleTerrain(x, z);
    if (s.height < WATER_LEVEL + 0.12 || s.streamMask > 0.5 || s.pathMask > 0.8 || isInsideVillageFloor(x, z, 0.2)) {
      return 0;
    }
    for (let i = 0; i < this.mowPatches.length; i++) {
      const p = this.mowPatches[i];
      if (Math.hypot(p.x - x, p.z - z) < radius * 0.72) {
        return 0;
      }
    }
    if (this.mowPatches.length >= 64) {
      const old = this.mowPatches.shift()!;
      this.invalidateGrassOverlapping(old.x, old.z, old.radius);
    }
    this.mowPatches.push({ x, z, rSq: radius * radius, radius, expiresDay: dayFloat + 3.0 });
    this.repackMowPatches();
    this.invalidateGrassOverlapping(x, z, radius);
    this.syncRollingFoliage(x, z, true);
    return s.surface === 'grass' ? 2 : 1;
  }

  private invalidateGrassOverlapping(x: number, z: number, radius: number): void {
    for (const tier of this.grassTiers) {
      tier.lastMinTx = 999999;
      for (const slot of tier.chunks) {
        const cx = (slot.tx + 0.5) * tier.tileSize;
        const cz = (slot.tz + 0.5) * tier.tileSize;
        const half = tier.tileSize * 0.5 + radius;
        if (Math.abs(cx - x) <= half && Math.abs(cz - z) <= half) {
          slot.tx = 999999;
          slot.tz = 999999;
          slot.desiredTx = 999999;
          slot.desiredTz = 999999;
          slot.inFlightJobId = 0;
        }
      }
    }
  }

  private commitGrassChunkData(
    tier: GrassTierState,
    chunk: GrassChunkSlot,
    tx: number,
    tz: number,
    vis: number,
    minY: number,
    maxY: number,
    matrices: Float32Array,
    colors: Float32Array
  ): void {
    const cx = (tx + 0.5) * tier.tileSize;
    const cz = (tz + 0.5) * tier.tileSize;
    if (vis > 0) {
      (chunk.mesh.instanceMatrix.array as Float32Array).set(matrices.subarray(0, vis * 16));
      if (chunk.mesh.instanceColor) {
        (chunk.mesh.instanceColor.array as Float32Array).set(colors.subarray(0, vis * 3));
      }
      const midY = (minY + maxY) * 0.5;
      const halfY = (maxY - minY) * 0.5;
      chunk.mesh.boundingSphere!.center.set(0, midY, 0);
      chunk.mesh.boundingSphere!.radius = Math.hypot(tier.tileSize * 0.5, halfY, tier.tileSize * 0.5) + 1.8;
      chunk.mesh.instanceMatrix.needsUpdate = true;
      if (chunk.mesh.instanceColor) chunk.mesh.instanceColor.needsUpdate = true;
    }
    chunk.tx = tx;
    chunk.tz = tz;
    chunk.desiredTx = tx;
    chunk.desiredTz = tz;
    chunk.inFlightJobId = 0;
    chunk.visibleCount = vis;
    chunk.mesh.position.set(cx, 0, cz);
    chunk.mesh.updateMatrix();
    chunk.mesh.count = Math.floor(vis * this.grassDensityRatio);
    chunk.mesh.visible = chunk.mesh.count > 0;
  }

  private populateGrassChunk(tier: GrassTierState, chunk: GrassChunkSlot, tx: number, tz: number): void {
    const res = buildGrassChunkArrays(
      {
        tx,
        tz,
        tileSize: tier.tileSize,
        perChunk: tier.perChunk,
        saltOffset: tier.saltOffset,
        farBoostXZ: tier.farBoostXZ,
        farBoostY: tier.farBoostY,
        siteFloors: ALL_STRUCTURE_FLOORS,
        mowPatches: this.mowPatchesPacked,
      },
      this._syncMatsScratch,
      this._syncColAScratch
    );
    this.commitGrassChunkData(tier, chunk, tx, tz, res.vis, res.minY, res.maxY, this._syncMatsScratch, this._syncColAScratch);
  }

  private syncGrassTier(tier: GrassTierState, tierIdx: number, heroX: number, heroZ: number, fullInit: boolean): void {
    const minTx = Math.round(heroX / tier.tileSize) - (tier.grid >> 1);
    const minTz = Math.round(heroZ / tier.tileSize) - (tier.grid >> 1);
    if (!fullInit && minTx === tier.lastMinTx && minTz === tier.lastMinTz) return;

    const worker = fullInit ? null : this.ensureChunkWorker();
    const maxBudget = fullInit ? tier.grid * tier.grid : worker ? 6 : 2;
    let built = 0;
    let pending = false;

    for (let dz = 0; dz < tier.grid; dz++) {
      const tz = minTz + dz;
      const sz = ((tz % tier.grid) + tier.grid) % tier.grid;
      for (let dx = 0; dx < tier.grid; dx++) {
        const tx = minTx + dx;
        const sx = ((tx % tier.grid) + tier.grid) % tier.grid;
        const slotIdx = sz * tier.grid + sx;
        const slot = tier.chunks[slotIdx];
        if (slot.tx === tx && slot.tz === tz) continue;

        if (worker) {
          if (slot.desiredTx === tx && slot.desiredTz === tz && slot.inFlightJobId !== 0) {
            pending = true;
            continue;
          }
          if (built < maxBudget) {
            // Hide outdated toroidal wrapped tile immediately while new chunk builds off-thread
            slot.mesh.visible = false;
            slot.mesh.count = 0;
            slot.visibleCount = 0;
            slot.tx = 999999;
            slot.tz = 999999;
            slot.desiredTx = tx;
            slot.desiredTz = tz;
            const jobId = this.nextWorkerJobId++;
            slot.inFlightJobId = jobId;
            const req: WorkerChunkRequest = {
              kind: 'grass',
              jobId,
              tierIdx,
              slotIdx,
              tx,
              tz,
              tileSize: tier.tileSize,
              perChunk: tier.perChunk,
              saltOffset: tier.saltOffset,
              farBoostXZ: tier.farBoostXZ,
              farBoostY: tier.farBoostY,
              siteFloors: ALL_STRUCTURE_FLOORS,
              mowPatches: this.mowPatchesPacked,
            };
            worker.postMessage(req);
            built++;
            pending = true;
          } else {
            pending = true;
          }
        } else if (built < maxBudget) {
          this.populateGrassChunk(tier, slot, tx, tz);
          built++;
        } else {
          pending = true;
        }
      }
    }

    if (!pending) {
      tier.lastMinTx = minTx;
      tier.lastMinTz = minTz;
    }
  }

  private commitFlowerChunkData(
    tier: FlowerTierState,
    chunk: FlowerChunkSlot,
    tx: number,
    tz: number,
    vis: number,
    minY: number,
    maxY: number,
    matrices: Float32Array,
    petalColors: Float32Array,
    stemColors: Float32Array
  ): void {
    const cx = (tx + 0.5) * tier.tileSize;
    const cz = (tz + 0.5) * tier.tileSize;
    chunk.tx = tx;
    chunk.tz = tz;
    chunk.desiredTx = tx;
    chunk.desiredTz = tz;
    chunk.inFlightJobId = 0;
    chunk.visibleCount = vis;
    const activeCount = Math.floor(vis * this.flowerDensityRatio);
    const midY = (minY + maxY) * 0.5;
    const halfY = (maxY - minY) * 0.5;
    const rad = vis > 0 ? Math.hypot(tier.tileSize * 0.5, halfY, tier.tileSize * 0.5) + 1.4 : tier.tileSize;
    const mSub = vis > 0 ? matrices.subarray(0, vis * 16) : null;

    for (const m of [chunk.stemInst, chunk.petalInst, chunk.centerInst]) {
      m.position.set(cx, 0, cz);
      m.updateMatrix();
      m.count = activeCount;
      m.visible = activeCount > 0;
      if (mSub) {
        (m.instanceMatrix.array as Float32Array).set(mSub);
        m.boundingSphere!.center.set(0, midY, 0);
        m.boundingSphere!.radius = rad;
        m.instanceMatrix.needsUpdate = true;
      }
    }
    if (vis > 0) {
      if (chunk.petalInst.instanceColor) {
        (chunk.petalInst.instanceColor.array as Float32Array).set(petalColors.subarray(0, vis * 3));
        chunk.petalInst.instanceColor.needsUpdate = true;
      }
      if (chunk.stemInst.instanceColor) {
        (chunk.stemInst.instanceColor.array as Float32Array).set(stemColors.subarray(0, vis * 3));
        chunk.stemInst.instanceColor.needsUpdate = true;
      }
    }
  }

  private populateFlowerChunk(
    pool: FlowerSpeciesPool,
    tier: FlowerTierState,
    chunk: FlowerChunkSlot,
    tx: number,
    tz: number
  ): void {
    const res = buildFlowerChunkArrays(
      {
        species: pool.species,
        minScale: pool.minScale,
        maxScale: pool.maxScale,
        tx,
        tz,
        tileSize: tier.tileSize,
        perChunk: tier.perChunk,
        scaleBoost: tier.scaleBoost,
        saltOffset: tier.saltOffset,
      },
      this._syncMatsScratch,
      this._syncColAScratch,
      this._syncColBScratch
    );
    this.commitFlowerChunkData(
      tier,
      chunk,
      tx,
      tz,
      res.vis,
      res.minY,
      res.maxY,
      this._syncMatsScratch,
      this._syncColAScratch,
      this._syncColBScratch
    );
  }

  private syncFlowerTier(
    pool: FlowerSpeciesPool,
    poolIdx: number,
    isFar: boolean,
    tier: FlowerTierState,
    heroX: number,
    heroZ: number,
    fullInit: boolean
  ): void {
    const minTx = Math.round(heroX / tier.tileSize) - (tier.grid >> 1);
    const minTz = Math.round(heroZ / tier.tileSize) - (tier.grid >> 1);
    if (!fullInit && minTx === tier.lastMinTx && minTz === tier.lastMinTz) return;

    const worker = fullInit ? null : this.ensureChunkWorker();
    const maxBudget = fullInit ? tier.grid * tier.grid : worker ? 4 : 1;
    let built = 0;
    let pending = false;

    for (let dz = 0; dz < tier.grid; dz++) {
      const tz = minTz + dz;
      const sz = ((tz % tier.grid) + tier.grid) % tier.grid;
      for (let dx = 0; dx < tier.grid; dx++) {
        const tx = minTx + dx;
        const sx = ((tx % tier.grid) + tier.grid) % tier.grid;
        const slotIdx = sz * tier.grid + sx;
        const slot = tier.chunks[slotIdx];
        if (slot.tx === tx && slot.tz === tz) continue;

        if (worker) {
          if (slot.desiredTx === tx && slot.desiredTz === tz && slot.inFlightJobId !== 0) {
            pending = true;
            continue;
          }
          if (built < maxBudget) {
            slot.stemInst.visible = false;
            slot.petalInst.visible = false;
            slot.centerInst.visible = false;
            slot.visibleCount = 0;
            slot.tx = 999999;
            slot.tz = 999999;
            slot.desiredTx = tx;
            slot.desiredTz = tz;
            const jobId = this.nextWorkerJobId++;
            slot.inFlightJobId = jobId;
            const req: WorkerChunkRequest = {
              kind: 'flower',
              jobId,
              poolIdx,
              isFar,
              slotIdx,
              species: pool.species,
              minScale: pool.minScale,
              maxScale: pool.maxScale,
              tx,
              tz,
              tileSize: tier.tileSize,
              perChunk: tier.perChunk,
              scaleBoost: tier.scaleBoost,
              saltOffset: tier.saltOffset,
            };
            worker.postMessage(req);
            built++;
            pending = true;
          } else {
            pending = true;
          }
        } else if (built < maxBudget) {
          this.populateFlowerChunk(pool, tier, slot, tx, tz);
          built++;
        } else {
          pending = true;
        }
      }
    }

    if (!pending) {
      tier.lastMinTx = minTx;
      tier.lastMinTz = minTz;
    }
  }

  private syncRollingFoliage(heroX: number, heroZ: number, fullInit: boolean): void {
    for (let i = 0; i < this.grassTiers.length; i++) {
      this.syncGrassTier(this.grassTiers[i], i, heroX, heroZ, fullInit);
    }
    for (let p = 0; p < this.flowerPools.length; p++) {
      const pool = this.flowerPools[p];
      this.syncFlowerTier(pool, p, false, pool.nearTier, heroX, heroZ, fullInit);
      this.syncFlowerTier(pool, p, true, pool.farTier, heroX, heroZ, fullInit);
    }
  }

  private createGrassTuftGeometry(bladeCount: number, segments: 1 | 2 | 3): THREE.BufferGeometry {
    // Slender, taller curved meadow tussock parametrized across foreground (2/3-seg) & distant carpet (1/2-seg) tiers
    const blades: THREE.BufferGeometry[] = [];
    for (let i = 0; i < bladeCount; i++) {
      const isUnder = i % 4 === 0;
      const h = isUnder
        ? 0.25 + ((i * 19) % 7) * 0.015
        : 0.36 + ((i * 37) % 13) * 0.020;
      const w0 = (segments === 3 ? 0.0068 : 0.0082) + (i % 3) * 0.0011;
      const curveZ = (isUnder ? 0.075 : 0.105) + (i % 4) * 0.022;

      const geo = new THREE.BufferGeometry();
      if (segments === 3) {
        const w1 = w0 * 0.72;
        const w2 = w0 * 0.38;
        const positions = new Float32Array([
          -w0, 0, 0,
           w0, 0, 0,
          -w1, h * 0.34, curveZ * 0.12,
           w1, h * 0.34, curveZ * 0.12,
          -w2, h * 0.68, curveZ * 0.48,
           w2, h * 0.68, curveZ * 0.48,
            0, h * 0.99, curveZ,
        ]);
        const uvs = new Float32Array([
          0.0, 0.0, 1.0, 0.0,
          0.14, 0.34, 0.86, 0.34,
          0.31, 0.68, 0.69, 0.68,
          0.5, 1.0,
        ]);
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6]);
      } else if (segments === 2) {
        const w1 = w0 * 0.56;
        const positions = new Float32Array([
          -w0, 0, 0,
           w0, 0, 0,
          -w1, h * 0.48, curveZ * 0.28,
           w1, h * 0.48, curveZ * 0.28,
            0, h * 0.98, curveZ,
        ]);
        const uvs = new Float32Array([0.0, 0.0, 1.0, 0.0, 0.22, 0.48, 0.78, 0.48, 0.5, 1.0]);
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
      } else {
        const positions = new Float32Array([
          -w0, 0, 0,
           w0, 0, 0,
            0, h * 0.98, curveZ * 0.85,
        ]);
        const uvs = new Float32Array([0.0, 0.0, 1.0, 0.0, 0.5, 1.0]);
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geo.setIndex([0, 1, 2]);
      }
      geo.rotateX((i % 2 === 0 ? 1 : -1) * 0.07 + (i % 3) * 0.032);
      geo.rotateY((i / bladeCount) * Math.PI * 2 + i * 0.78);
      const radial = i < 2 ? 0.018 : 0.055 + (i % 4) * 0.042;
      geo.translate(Math.cos(i * 2.399) * radial, 0, Math.sin(i * 2.399) * radial);
      blades.push(geo);
    }
    const merged = safeMerge(blades);
    merged.computeVertexNormals();
    return merged;
  }

  private buildFerns(rng: SeededRandom, shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const stemParts: THREE.BufferGeometry[] = [];
    const pinnaParts: THREE.BufferGeometry[] = [];

    // 7 radiating arched fronds (3 shorter upright inner + 4 longer graceful drooping outer fronds)
    const frondCount = 7;
    const frondCurvePoint = (t: number, height: number, reach: number, yaw: number): THREE.Vector3 => {
      const y = Math.sin(t * Math.PI * 0.72) * height + t * (1 - t) * 0.22;
      const r = safePow(t, 1.18) * reach;
      return new THREE.Vector3(Math.sin(yaw) * r, y, Math.cos(yaw) * r);
    };

    for (let f = 0; f < frondCount; f++) {
      const isInner = f < 3;
      const yaw = (f / frondCount) * Math.PI * 2 + (isInner ? 0.35 : 0.08);
      const height = isInner ? 0.64 : 0.56;
      const reach = isInner ? 0.52 : 0.96;

      // Tapered curved frond rib (rachis)
      const pts = [0, 0.32, 0.66, 1.0].map((t) => frondCurvePoint(t, height, reach, yaw));
      const useLod = PERF_FLAGS.opt_meshopt_foliage_lods;
      stemParts.push(
        createTaperedTubeGeometry(pts, 6, useLod ? 3 : 4, (t) => THREE.MathUtils.lerp(0.017, 0.004, t), 1.5)
      );

      // Paired angled feather leaflets (pinnae) along the arched rachis
      const pinnaPairs = 7;
      for (let k = 0; k < pinnaPairs; k++) {
        const u = (k + 0.5) / pinnaPairs;
        const t = THREE.MathUtils.lerp(0.16, 0.93, u);
        const pos = frondCurvePoint(t, height, reach, yaw);
        const pNext = frondCurvePoint(Math.min(1, t + 0.03), height, reach, yaw);
        const tangent = pNext.sub(pos).normalize();
        const pitch = Math.asin(THREE.MathUtils.clamp(-tangent.y, -0.95, 0.95));

        const env = Math.sin(safePow(u, 0.72) * Math.PI);
        const pinnaLen = (isInner ? 0.14 : 0.21) * Math.max(0.24, env);
        const pinnaW = pinnaLen * 0.36;

        for (const side of [-1, 1]) {
          const leaflet = createBotanicalLeafGeometry({
            width: pinnaW,
            length: pinnaLen,
            segsW: 1,
            segsH: 2,
            tipTaper: 0.68,
            archZ: pinnaLen * 0.24,
            archDrop: 0.18,
            cupAmp: 0.006,
          });
          // Rotate leaflet outward from the rachis with forward sweep and slight upward V-dihedral
          leaflet.rotateX(-Math.PI * 0.5 + 0.22);
          leaflet.rotateY(side * (Math.PI * 0.5 - 0.38));
          leaflet.rotateX(pitch * 0.75);
          leaflet.rotateY(yaw);
          leaflet.translate(pos.x, pos.y, pos.z);
          pinnaParts.push(leaflet);
        }
      }
    }

    // Two curled central fiddlehead crosiers emerging at crown
    for (let c = 0; c < 2; c++) {
      const ang = c * Math.PI + 0.6;
      const coilPts = [
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(Math.sin(ang) * 0.02, 0.10, Math.cos(ang) * 0.02),
        new THREE.Vector3(Math.sin(ang) * 0.045, 0.19, Math.cos(ang) * 0.045),
        new THREE.Vector3(Math.sin(ang) * 0.07, 0.21, Math.cos(ang) * 0.07),
        new THREE.Vector3(Math.sin(ang) * 0.055, 0.17, Math.cos(ang) * 0.055),
      ];
      stemParts.push(
        createTaperedTubeGeometry(coilPts, 6, 4, (t) => THREE.MathUtils.lerp(0.015, 0.008, t), 1.0)
      );
    }

    const fernStemGeo = safeMerge(stemParts);
    const fernLeafGeo = safeMerge(pinnaParts);

    const fernStemMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x2d5e35,
      accentColor: 0x568c3e,
      brushMap: brushes.barkSmearMap,
      brushScale: 1.4,
      rimStrength: 0.28,
      swayAmount: 0.62,
      reactToHero: true,
    });
    const fernLeafMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x378044,
      accentColor: 0x76bf54,
      brushMap: brushes.impastoMap,
      brushScale: 1.25,
      strokeContrast: 0.48,
      rimStrength: 0.44,
      swayAmount: 0.62,
      reactToHero: true,
      side: THREE.DoubleSide,
    });
    this.bag.addMany(fernStemGeo, fernLeafGeo, fernStemMat, fernLeafMat);

    const maxFerns = 960;
    const stemInst = this.bag.add(new THREE.InstancedMesh(fernStemGeo, fernStemMat, maxFerns));
    const leafInst = this.bag.add(new THREE.InstancedMesh(fernLeafGeo, fernLeafMat, maxFerns));
    stemInst.frustumCulled = false;
    leafInst.frustumCulled = false;

    let count = 0;
    for (let tries = 0; tries < 3600 && count < maxFerns; tries++) {
      const rad = rng.range(6, PLAYABLE_RADIUS - 28);
      const ang = rng.range(0, Math.PI * 2);
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      const s = sampleTerrain(x, z);
      if (s.height < WATER_LEVEL + 0.30 || s.streamMask > 0.35 || s.pathMask > 0.35 || s.rockiness > 0.58) continue;

      _dummy.position.set(x, s.height - 0.04, z);
      _dummy.rotation.set(rng.range(-0.1, 0.1), rng.range(0, Math.PI * 2), rng.range(-0.1, 0.1));
      const sc = rng.range(0.75, 1.55);
      _dummy.scale.set(sc, sc * rng.range(0.85, 1.2), sc);
      _dummy.updateMatrix();
      stemInst.setMatrixAt(count, _dummy.matrix);
      leafInst.setMatrixAt(count, _dummy.matrix);

      _color.setRGB(
        0.84 + s.biome.autumn * 0.24 + s.biome.sakura * 0.16 + rng.range(-0.08, 0.1),
        0.96 + s.biome.meadow * 0.12 + rng.range(-0.08, 0.1),
        0.82 + s.biome.mystical * 0.28 + s.biome.lavender * 0.24 + rng.range(-0.06, 0.08)
      );
      leafInst.setColorAt(count, _color);
      stemInst.setColorAt(count, _color);
      count++;
    }
    stemInst.count = count;
    leafInst.count = count;
    stemInst.instanceMatrix.needsUpdate = true;
    leafInst.instanceMatrix.needsUpdate = true;
    if (leafInst.instanceColor) leafInst.instanceColor.needsUpdate = true;
    if (stemInst.instanceColor) stemInst.instanceColor.needsUpdate = true;
    this.addInstancedGroup([stemInst, leafInst], 190, 2.2);
  }

  private addInstancedGroup(insts: THREE.InstancedMesh[], cellSize: number, pad = 2.5): void {
    if (PERF_FLAGS.opt_draw_batching_culling) {
      for (let i = 0; i < insts.length; i++) {
        splitInstancedMeshBySector(this.group, insts[i], this.bag, cellSize, pad);
      }
    } else {
      for (let i = 0; i < insts.length; i++) {
        insts[i].frustumCulled = true;
        insts[i].computeBoundingSphere();
        this.group.add(insts[i]);
      }
    }
  }

  private buildShoreCattails(rng: SeededRandom, shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const stalkParts: THREE.BufferGeometry[] = [
      createTaperedTubeGeometry(
        [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0.02, 0.52, 0.01),
          new THREE.Vector3(-0.01, 1.05, 0.03),
          new THREE.Vector3(0.01, 1.54, 0.02),
        ],
        7,
        6,
        (t) => THREE.MathUtils.lerp(0.030, 0.014, t),
        1.5
      ),
    ];
    for (let lf = 0; lf < 4; lf++) {
      const blade = createBotanicalLeafGeometry({
        width: 0.072,
        length: 0.92 + (lf % 2) * 0.22,
        segsW: 1,
        segsH: 4,
        tipTaper: 0.45,
        archZ: 0.34,
        archDrop: 0.14,
        cupAmp: 0.016,
      });
      placeGeometry(blade, {
        rot: [0.14 + (lf % 2) * 0.1, (lf / 4) * Math.PI * 2 + 0.4, 0],
        pos: [0, 0.02, 0],
      });
      stalkParts.push(blade);
    }
    const stalkGeo = safeMerge(stalkParts);

    const reedMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x457d3e,
      accentColor: 0x7cb048,
      brushMap: brushes.impastoMap,
      brushScale: 1.4,
      rimStrength: 0.36,
      swayAmount: 0.95,
      reactToHero: true,
      side: THREE.DoubleSide,
    });

    const headGeo = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, 1.08),
        new THREE.Vector2(0.064, 1.11),
        new THREE.Vector2(0.072, 1.24),
        new THREE.Vector2(0.064, 1.36),
        new THREE.Vector2(0.018, 1.39),
        new THREE.Vector2(0.0, 1.54),
      ],
      12
    );
    headGeo.translate(0.004, 0, 0.022);
    const headMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x4f301e,
      accentColor: 0x805130,
      brushMap: brushes.barkSmearMap,
      brushScale: 1.8,
      rimStrength: 0.28,
      swayAmount: 0.95,
      reactToHero: true,
    });
    this.bag.addMany(stalkGeo, reedMat, headGeo, headMat);

    const maxReeds = 220;
    const stalkInst = this.bag.add(new THREE.InstancedMesh(stalkGeo, reedMat, maxReeds));
    const headInst = this.bag.add(new THREE.InstancedMesh(headGeo, headMat, maxReeds));
    stalkInst.frustumCulled = false;
    headInst.frustumCulled = false;

    let count = 0;
    for (let tries = 0; tries < 2800 && count < maxReeds; tries++) {
      let x = 0;
      let z = 0;
      const mode = tries % 3;
      if (mode === 0) {
        // Creek shoreline banks
        z = rng.range(-26, 285);
        const side = tries % 2 === 0 ? 1 : -1;
        x = getStreamCenterX(z) + side * rng.range(3.6, 13.5);
      } else if (mode === 1) {
        // Whispering Pond & Waterfall Plunge shore
        const ang = rng.range(0, Math.PI * 2);
        const rad = rng.range(7.0, 18.5);
        x = 40 + Math.cos(ang) * rad;
        z = -18 + Math.sin(ang) * rad;
      } else {
        // Mirror Lake shoreline & Sakura island edge
        const ang = rng.range(0, Math.PI * 2);
        const rad = rng.range(34.0, 58.0);
        x = LAKE_CENTER_X + Math.cos(ang) * rad * 1.12;
        z = LAKE_CENTER_Z + Math.sin(ang) * rad * 0.94;
      }

      const s = sampleTerrain(x, z);
      if (s.streamMask < 0.14 || s.height < WATER_LEVEL - 0.15 || s.height > WATER_LEVEL + 0.92 || s.pathMask > 0.3) continue;

      _dummy.position.set(x, s.height - 0.06, z);
      _dummy.rotation.set(rng.range(-0.1, 0.1), rng.range(0, Math.PI * 2), rng.range(-0.1, 0.1));
      const sc = rng.range(0.78, 1.32);
      _dummy.scale.set(sc, sc * rng.range(0.88, 1.22), sc);
      _dummy.updateMatrix();
      stalkInst.setMatrixAt(count, _dummy.matrix);
      headInst.setMatrixAt(count, _dummy.matrix);
      count++;
    }
    stalkInst.count = count;
    headInst.count = count;
    stalkInst.instanceMatrix.needsUpdate = true;
    headInst.instanceMatrix.needsUpdate = true;
    this.addInstancedGroup([stalkInst, headInst], 0, 2.5);
  }

  private buildBushes(rng: SeededRandom, shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    // Gnarled multi-forked woody twig skeleton + layered cupped leaf-spray rosettes (zero bare spheres!)
    const woodParts: THREE.BufferGeometry[] = [];
    const leafParts: THREE.BufferGeometry[] = [];
    const boughDirs: Array<[number, number, number, number]> = [
      [0.0, 0.72, 0.0, 0.06],
      [-0.55, 0.56, 0.26, 0.048],
      [0.54, 0.60, -0.22, 0.05],
      [0.16, 0.54, 0.54, 0.045],
      [-0.24, 0.58, -0.52, 0.045],
    ];
    for (const [bx, by, bz, rBase] of boughDirs) {
      woodParts.push(
        createTaperedTubeGeometry(
          [
            new THREE.Vector3(bx * 0.15, 0, bz * 0.15),
            new THREE.Vector3(bx * 0.55, by * 0.52, bz * 0.55),
            new THREE.Vector3(bx, by, bz),
          ],
          5,
          5,
          (t) => THREE.MathUtils.lerp(rBase, rBase * 0.25, t),
          1.4
        )
      );

      // Cluster 4 tri-leaf sculpted rosettes around each branch crown
      for (let cl = 0; cl < 4; cl++) {
        const cAng = (cl / 4) * Math.PI * 2 + bx * 3.1;
        const dist = cl === 0 ? 0.08 : 0.28;
        const cx = bx + Math.cos(cAng) * dist;
        const cy = by + (cl === 0 ? 0.16 : 0.02);
        const cz = bz + Math.sin(cAng) * dist;

        for (let lf = 0; lf < 3; lf++) {
          const leaf = createBotanicalLeafGeometry({
            width: 0.28,
            length: 0.36,
            segsW: 2,
            segsH: 2,
            archZ: 0.11,
            archDrop: 0.18,
            cupAmp: 0.032,
          });
          placeGeometry(leaf, {
            rot: [0.68 + (lf % 2) * 0.22, (lf / 3) * Math.PI * 2 + cAng, 0],
            pos: [cx, cy, cz],
          });
          leafParts.push(leaf);
        }
      }
    }

    const bushWoodGeo = safeMerge(woodParts);
    const bushLeafGeo = safeMerge(leafParts);

    const bushWoodMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x5c3e2a,
      accentColor: 0x875d3f,
      brushMap: brushes.barkSmearMap,
      brushScale: 0.9,
      rimStrength: 0.24,
      swayAmount: 0.16,
    });
    const bushMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x3b7a44,
      accentColor: 0x8cc752,
      brushMap: brushes.impastoMap,
      brushScale: 0.85,
      strokeContrast: 0.52,
      rimStrength: 0.48,
      swayAmount: 0.16,
      side: THREE.DoubleSide,
    });
    this.bag.addMany(bushWoodGeo, bushLeafGeo, bushWoodMat, bushMat);

    const maxBushes = 480;
    const woodInst = this.bag.add(new THREE.InstancedMesh(bushWoodGeo, bushWoodMat, maxBushes));
    const leafInst = this.bag.add(new THREE.InstancedMesh(bushLeafGeo, bushMat, maxBushes));
    woodInst.castShadow = true;
    leafInst.castShadow = true;
    leafInst.receiveShadow = true;

    let count = 0;
    for (let tries = 0; tries < 2800 && count < maxBushes; tries++) {
      const rad = rng.range(10, PLAYABLE_RADIUS - 25);
      const ang = rng.range(0, Math.PI * 2);
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      if (Math.hypot(x, z - 26) < 8.5) continue;

      const s = sampleTerrain(x, z);
      if (s.height < WATER_LEVEL + 0.35 || s.streamMask > 0.35 || s.pathMask > 0.32 || s.rockiness > 0.56) continue;

      _dummy.position.set(x, s.height - 0.08, z);
      _dummy.rotation.set(0, rng.range(0, Math.PI * 2), 0);
      const sc = rng.range(0.85, 1.65);
      _dummy.scale.set(sc, sc * rng.range(0.8, 1.15), sc);
      _dummy.updateMatrix();
      woodInst.setMatrixAt(count, _dummy.matrix);
      leafInst.setMatrixAt(count, _dummy.matrix);

      const dom = s.biome.dominant;
      if (dom === 'autumn') {
        _color.setHex(rng.pick([0xd97d32, 0xc95a32, 0xb89634]));
      } else if (dom === 'lavender') {
        _color.setHex(rng.pick([0x7a5cc7, 0x9b7be6, 0x624da3]));
      } else if (dom === 'sakura') {
        _color.setHex(rng.pick([0xe88ab5, 0x6ca86a, 0xf2aecb]));
      } else if (dom === 'mystical') {
        _color.setHex(rng.pick([0x3d8a94, 0x5c72b8, 0x3f8f7a]));
      } else {
        _color.setHex(rng.pick([0x7ab852, 0x569648, 0x8dc256, 0x4b8744]));
      }
      _color.offsetHSL(rng.range(-0.025, 0.025), 0, rng.range(-0.05, 0.06));
      leafInst.setColorAt(count, _color);
      count++;
    }
    woodInst.count = count;
    leafInst.count = count;
    woodInst.instanceMatrix.needsUpdate = true;
    leafInst.instanceMatrix.needsUpdate = true;
    if (leafInst.instanceColor) leafInst.instanceColor.needsUpdate = true;
    this.addInstancedGroup([woodInst, leafInst], 190, 2.8);
  }

  private buildRocksAndStumps(rng: SeededRandom, shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    // 1. Stratified multi-stone faceted boulders + sculpted upper moss cushions
    const rockParts: THREE.BufferGeometry[] = [];
    const mossParts: THREE.BufferGeometry[] = [];

    const stones: Array<{ detail: number; seed: number; sx: number; sy: number; sz: number; px: number; py: number; pz: number }> = [
      { detail: 2, seed: 7.3, sx: 1.0, sy: 0.72, sz: 0.96, px: 0, py: 0, pz: 0 },
      { detail: 1, seed: 19.1, sx: 0.56, sy: 0.54, sz: 0.52, px: 0.62, py: -0.14, pz: 0.28 },
      { detail: 1, seed: 31.7, sx: 0.44, sy: 0.42, sz: 0.46, px: -0.58, py: -0.18, pz: -0.34 },
    ];
    for (const st of stones) {
      const g = createChiseledRockGeometry(st.detail, st.seed, st.sy);
      const gp = g.attributes.position as THREE.BufferAttribute;
      for (let v = 0; v < gp.count; v++) {
        let vx = gp.getX(v);
        let vy = gp.getY(v);
        let vz = gp.getZ(v);
        // Faceted terrace step & flat grounded bottom
        if (vy < -0.35) vy = -0.35 + (vy + 0.35) * 0.25;
        const stepQuant = Math.round(vy * 3.5) / 3.5;
        vy = THREE.MathUtils.lerp(vy, stepQuant, 0.22);
        vx *= st.sx;
        vz *= st.sz;
        gp.setXYZ(v, vx, vy, vz);
      }
      g.translate(st.px, st.py, st.pz);
      rockParts.push(g);

      // Moss cushion hugging upper crown of primary & secondary stones
      if (st.sx > 0.5) {
        const cap = new THREE.SphereGeometry(st.sx * 0.72, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.42);
        const cp = cap.attributes.position as THREE.BufferAttribute;
        for (let v = 0; v < cp.count; v++) {
          const cx = cp.getX(v);
          const cy = cp.getY(v);
          const cz = cp.getZ(v);
          const tuft = 1.0 + Math.sin(cx * 9.0 + cz * 7.5 + st.seed) * 0.14;
          cp.setXYZ(v, cx * tuft, cy * 0.38 * tuft, cz * tuft);
        }
        cap.translate(st.px, st.py + st.sy * 0.66, st.pz);
        mossParts.push(cap);
      }
    }

    const rockGeo = safeMerge(rockParts);
    const rockMossGeo = safeMerge(mossParts);

    const rockMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x6f7585,
      accentColor: 0x566473,
      brushMap: brushes.barkSmearMap,
      brushScale: 0.45,
      rimStrength: 0.28,
    });
    const rockMossMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x3b7339,
      accentColor: 0x76b852,
      brushMap: brushes.impastoMap,
      brushScale: 1.1,
      strokeContrast: 0.52,
      rimStrength: 0.42,
    });
    this.bag.addMany(rockGeo, rockMossGeo, rockMat, rockMossMat);

    const maxRocks = 320;
    const rockInst = this.bag.add(new THREE.InstancedMesh(rockGeo, rockMat, maxRocks));
    const rockMossInst = this.bag.add(new THREE.InstancedMesh(rockMossGeo, rockMossMat, maxRocks));
    rockInst.castShadow = true;
    rockInst.receiveShadow = true;
    rockMossInst.receiveShadow = true;

    let count = 0;
    for (let tries = 0; tries < 1800 && count < maxRocks; tries++) {
      const rad = rng.range(14, PLAYABLE_RADIUS - 18);
      const ang = rng.range(0, Math.PI * 2);
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;

      if (Math.hypot(x, z - 26) < 12) continue;
      let nearLm = false;
      for (const lm of WORLD_LANDMARKS) {
        if (Math.hypot(x - lm.x, z - lm.z) < lm.radius * 0.85) {
          nearLm = true;
          break;
        }
      }
      if (nearLm || isInsideVillageFloor(x, z, 2.2)) continue;

      const s = sampleTerrain(x, z);
      if (s.pathMask > 0.22) continue;

      const sx = rng.range(0.7, 2.4);
      const sy = rng.range(0.55, 1.85);
      const sz = rng.range(0.7, 2.3);

      const sinkY = PERF_FLAGS.feat_water_wetness_underwater
        ? s.height < -0.5
          ? -sy * 0.22
          : -sy * 0.08
        : sy * 0.16;
      _dummy.position.set(x, s.height + sinkY, z);
      _dummy.rotation.set(rng.range(-0.16, 0.16), rng.range(0, Math.PI * 2), rng.range(-0.16, 0.16));
      _dummy.scale.set(sx, sy, sz);
      _dummy.updateMatrix();
      rockInst.setMatrixAt(count, _dummy.matrix);
      rockMossInst.setMatrixAt(count, _dummy.matrix);

      _color.setRGB(rng.range(0.86, 1.08), rng.range(0.88, 1.08), rng.range(0.9, 1.12));
      rockInst.setColorAt(count, _color);
      _color.setRGB(0.86 + s.biome.autumn * 0.25, 0.96 + s.biome.meadow * 0.12, 0.85 + s.biome.mystical * 0.22);
      rockMossInst.setColorAt(count, _color);

      const avgR = (sx + sz) * 0.46;
      if (avgR > 0.85) {
        this.rockColliders.push({ x, y: s.height, z, radius: avgR, height: sy * 1.4 });
      }
      count++;
    }
    rockInst.count = count;
    rockMossInst.count = count;
    rockInst.instanceMatrix.needsUpdate = true;
    rockMossInst.instanceMatrix.needsUpdate = true;
    if (rockInst.instanceColor) rockInst.instanceColor.needsUpdate = true;
    if (rockMossInst.instanceColor) rockMossInst.instanceColor.needsUpdate = true;
    this.addInstancedGroup([rockInst, rockMossInst], 190, 3.5);

    // 2. Hollow growth-ringed woodland stumps with root claws + tiered bracket fungi
    const stumpBarkParts: THREE.BufferGeometry[] = [
      createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.88, 0.0),
          new THREE.Vector2(0.72, 0.18),
          new THREE.Vector2(0.55, 0.46),
          new THREE.Vector2(0.49, 0.74),
          new THREE.Vector2(0.46, 0.92),
          new THREE.Vector2(0.39, 0.92),
          new THREE.Vector2(0.38, 0.82),
        ],
        PERF_FLAGS.opt_meshopt_foliage_lods ? 14 : 20,
        0.075,
        7
      ),
    ];
    for (let rt = 0; rt < 5; rt++) {
      const rAng = (rt / 5) * Math.PI * 2 + 0.3;
      stumpBarkParts.push(
        createTaperedTubeGeometry(
          [
            new THREE.Vector3(Math.cos(rAng) * 0.46, 0.34, Math.sin(rAng) * 0.46),
            new THREE.Vector3(Math.cos(rAng) * 0.76, 0.14, Math.sin(rAng) * 0.76),
            new THREE.Vector3(Math.cos(rAng) * 1.05, -0.06, Math.sin(rAng) * 1.05),
          ],
          5,
          6,
          (t) => THREE.MathUtils.lerp(0.18, 0.055, t),
          1.2
        )
      );
    }
    const stumpBarkGeo = safeMerge(stumpBarkParts);

    // Recessed growth-ringed heartwood cut top
    const stumpHeartGeo = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, 0.86),
        new THREE.Vector2(0.12, 0.875),
        new THREE.Vector2(0.24, 0.855),
        new THREE.Vector2(0.34, 0.87),
        new THREE.Vector2(0.39, 0.86),
      ],
      20
    );

    // Tiered polypore shelf bracket fungi protruding from bark side
    const fungiParts: THREE.BufferGeometry[] = [];
    const shelfSpecs: Array<[number, number, number, number]> = [
      [0.48, 0.48, 0.18, 0.16],
      [0.46, 0.41, -0.04, 0.12],
      [0.49, 0.34, 0.12, 0.14],
      [-0.46, 0.28, 0.16, 0.13],
    ];
    for (const [fx, fy, fz, fr] of shelfSpecs) {
      const shelf = new THREE.CylinderGeometry(fr, fr * 0.85, 0.036, 10, 1, false, 0, Math.PI);
      placeGeometry(shelf, {
        scale: [1.0, 1.0, 1.28],
        rot: [0.06, fx > 0 ? Math.PI * 0.5 : -Math.PI * 0.5, 0],
        pos: [fx, fy, fz],
      });
      fungiParts.push(shelf);
    }
    const stumpFungiGeo = safeMerge(fungiParts);

    const stumpBarkMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x61422d,
      accentColor: 0x456b3d,
      brushMap: brushes.barkSmearMap,
      brushScale: 0.65,
      rimStrength: 0.25,
    });
    const stumpHeartMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0xd9b377,
      accentColor: 0xa67a44,
      brushMap: brushes.impastoMap,
      brushScale: 1.4,
      rimStrength: 0.22,
    });
    const stumpFungiMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0xf2e3c2,
      accentColor: 0xd9924c,
      brushMap: brushes.impastoMap,
      brushScale: 1.6,
      rimStrength: 0.38,
    });
    this.bag.addMany(stumpBarkGeo, stumpHeartGeo, stumpFungiGeo, stumpBarkMat, stumpHeartMat, stumpFungiMat);

    const maxStumps = 65;
    const stumpBarkInst = this.bag.add(new THREE.InstancedMesh(stumpBarkGeo, stumpBarkMat, maxStumps));
    const stumpHeartInst = this.bag.add(new THREE.InstancedMesh(stumpHeartGeo, stumpHeartMat, maxStumps));
    const stumpFungiInst = this.bag.add(new THREE.InstancedMesh(stumpFungiGeo, stumpFungiMat, maxStumps));
    stumpBarkInst.castShadow = true;
    stumpBarkInst.receiveShadow = true;
    stumpHeartInst.receiveShadow = true;

    let scount = 0;
    for (let tries = 0; tries < 550 && scount < maxStumps; tries++) {
      const rad = rng.range(16, PLAYABLE_RADIUS - 30);
      const ang = rng.range(0, Math.PI * 2);
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      const s = sampleTerrain(x, z);
      if (s.height < WATER_LEVEL + 0.6 || s.pathMask > 0.25) continue;

      const sc = rng.range(0.85, 1.38);
      _dummy.position.set(x, s.height - 0.1, z);
      _dummy.rotation.set(rng.range(-0.07, 0.07), rng.range(0, Math.PI * 2), rng.range(-0.07, 0.07));
      _dummy.scale.setScalar(sc);
      _dummy.updateMatrix();
      stumpBarkInst.setMatrixAt(scount, _dummy.matrix);
      stumpHeartInst.setMatrixAt(scount, _dummy.matrix);
      stumpFungiInst.setMatrixAt(scount, _dummy.matrix);
      this.rockColliders.push({ x, y: s.height, z, radius: 0.62 * sc, height: 0.9 * sc });
      scount++;
    }
    stumpBarkInst.count = scount;
    stumpHeartInst.count = scount;
    stumpFungiInst.count = scount;
    stumpBarkInst.instanceMatrix.needsUpdate = true;
    stumpHeartInst.instanceMatrix.needsUpdate = true;
    stumpFungiInst.instanceMatrix.needsUpdate = true;
    this.addInstancedGroup([stumpBarkInst, stumpHeartInst, stumpFungiInst], 0, 2.5);
  }

  private buildGlowingMushrooms(rng: SeededRandom, shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    // Cluster of 3 varied mushrooms: curved slender stalks + gilled underside caps + ground moss ring
    const stalkParts: THREE.BufferGeometry[] = [];
    const capParts: THREE.BufferGeometry[] = [];
    const mossParts: THREE.BufferGeometry[] = [];

    const specs: Array<{ bx: number; bz: number; tx: number; ty: number; tz: number; rCap: number; rStalk: number; tilt: [number, number] }> = [
      { bx: 0, bz: 0, tx: 0.03, ty: 0.44, tz: 0.02, rCap: 0.22, rStalk: 0.028, tilt: [0.08, -0.08] },
      { bx: -0.11, bz: 0.08, tx: -0.18, ty: 0.29, tz: 0.14, rCap: 0.145, rStalk: 0.020, tilt: [0.16, 0.22] },
      { bx: 0.10, bz: -0.06, tx: 0.16, ty: 0.22, tz: -0.11, rCap: 0.115, rStalk: 0.017, tilt: [-0.14, -0.18] },
    ];

    for (const m of specs) {
      // S-curved slender stalk with swollen volva base and delicate annulus collar
      stalkParts.push(
        createTaperedTubeGeometry(
          [
            new THREE.Vector3(m.bx, 0, m.bz),
            new THREE.Vector3((m.bx + m.tx) * 0.45 + 0.018, m.ty * 0.42, (m.bz + m.tz) * 0.45 - 0.014),
            new THREE.Vector3(m.tx, m.ty, m.tz),
          ],
          7,
          8,
          (t) => {
            const taper = THREE.MathUtils.lerp(m.rStalk * 1.45, m.rStalk * 0.78, t);
            const annulus = Math.exp(-Math.pow((t - 0.74) * 14, 2)) * m.rStalk * 0.55;
            return taper + annulus;
          },
          1.4
        )
      );

      // Sculpted umbrella cap dome + hollow underside + 14 radial gill lamellae
      const r = m.rCap;
      const h = r * 0.56;
      const capGeo = createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.0, h),
          new THREE.Vector2(r * 0.36, h * 0.92),
          new THREE.Vector2(r * 0.78, h * 0.52),
          new THREE.Vector2(r, 0.0),
          new THREE.Vector2(r * 0.92, -0.014),
          new THREE.Vector2(m.rStalk * 0.85, h * 0.30),
        ],
        18,
        r * 0.045,
        9
      );

      const gillGroup: THREE.BufferGeometry[] = [capGeo];
      const gillCount = 14;
      for (let g = 0; g < gillCount; g++) {
        const ang = (g / gillCount) * Math.PI * 2;
        const gill = new THREE.PlaneGeometry(r * 0.80, h * 0.20, 1, 1);
        // Tilt radially along gill length first, then spin around Y so every lamella hugs the cap underside
        gill.rotateZ(-0.18);
        gill.rotateY(ang);
        gill.translate(Math.cos(ang) * (r * 0.48), h * 0.12, -Math.sin(ang) * (r * 0.48));
        gillGroup.push(gill);
      }
      const singleCap = safeMerge(gillGroup);
      placeGeometry(singleCap, {
        rot: [m.tilt[0], 0, m.tilt[1]],
        pos: [m.tx, m.ty - 0.02, m.tz],
      });
      capParts.push(singleCap);
    }

    // Undulating ground moss ring + small mossy root cushions encircling the mushroom stalks
    const mossRing = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.11, 0.0),
        new THREE.Vector2(0.14, 0.042),
        new THREE.Vector2(0.24, 0.056),
        new THREE.Vector2(0.32, 0.032),
        new THREE.Vector2(0.36, 0.0),
      ],
      16,
      0.035,
      7
    );
    mossParts.push(mossRing);
    for (let t = 0; t < 4; t++) {
      const ang = (t / 4) * Math.PI * 2 + 0.4;
      const tuft = createBotanicalLeafGeometry({
        width: 0.06,
        length: 0.10,
        segsW: 1,
        segsH: 2,
        archZ: 0.04,
      });
      placeGeometry(tuft, { rot: [0.5, ang, 0], pos: [Math.cos(ang) * 0.18, 0.02, Math.sin(ang) * 0.18] });
      mossParts.push(tuft);
    }

    const stalkGeo = safeMerge(stalkParts);
    const capGeo = safeMerge(capParts);
    const mossGeo = safeMerge(mossParts);

    const stalkMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0xebe3d5,
      accentColor: 0xcabce0,
      emissiveColor: 0x9ef0df,
      emissiveStrength: 0.08,
      nightEmissiveBoost: 0.85,
      brushMap: brushes.barkSmearMap,
      brushScale: 1.6,
      rimStrength: 0.35,
    });
    const capMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0xffffff,
      accentColor: 0xeafaff,
      emissiveColor: 0xffffff,
      emissiveStrength: 0.34,
      nightEmissiveBoost: 2.9,
      brushMap: brushes.impastoMap,
      brushScale: 1.4,
      strokeContrast: 0.45,
      rimStrength: 0.62,
      side: THREE.DoubleSide,
    });
    const mossMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x386e39,
      accentColor: 0x6fb04c,
      brushMap: brushes.impastoMap,
      brushScale: 1.5,
      rimStrength: 0.34,
      side: THREE.DoubleSide,
    });
    this.bag.addMany(stalkGeo, capGeo, mossGeo, stalkMat, capMat, mossMat);

    const maxMush = 340;
    const stalkInst = this.bag.add(new THREE.InstancedMesh(stalkGeo, stalkMat, maxMush));
    const capInst = this.bag.add(new THREE.InstancedMesh(capGeo, capMat, maxMush));
    const mossInst = this.bag.add(new THREE.InstancedMesh(mossGeo, mossMat, maxMush));
    stalkInst.frustumCulled = false;
    capInst.frustumCulled = false;
    mossInst.frustumCulled = false;

    let count = 0;
    for (let tries = 0; tries < 2400 && count < maxMush; tries++) {
      const rad = rng.range(12, PLAYABLE_RADIUS - 26);
      const ang = rng.range(0, Math.PI * 2);
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      const s = sampleTerrain(x, z);
      if (s.height < WATER_LEVEL + 0.35 || s.streamMask > 0.28 || s.pathMask > 0.26 || s.rockiness > 0.56) continue;
      // Favor shaded woodland & mystical biomes while still sprinkling across meadows
      const shadeAffinity = 0.28 + s.biome.mystical * 0.9 + s.biome.emerald * 0.75 + s.biome.autumn * 0.5 + s.biome.lavender * 0.45;
      if (rng.next() > Math.min(1, shadeAffinity)) continue;

      _dummy.position.set(x, s.height - 0.02, z);
      _dummy.rotation.set(rng.range(-0.08, 0.08), rng.range(0, Math.PI * 2), rng.range(-0.08, 0.08));
      const sc = rng.range(0.75, 1.45);
      _dummy.scale.setScalar(sc);
      _dummy.updateMatrix();
      stalkInst.setMatrixAt(count, _dummy.matrix);
      capInst.setMatrixAt(count, _dummy.matrix);
      mossInst.setMatrixAt(count, _dummy.matrix);

      const dom = s.biome.dominant;
      if (dom === 'mystical') {
        _color.setHex(rng.pick([0x3af2da, 0xb86eff, 0x62b5ff]));
      } else if (dom === 'autumn') {
        _color.setHex(rng.pick([0xf7a23b, 0xf26e49, 0xffd059]));
      } else if (dom === 'lavender' || dom === 'sakura') {
        _color.setHex(rng.pick([0xd98cff, 0xff9ed2, 0x9980ff]));
      } else {
        _color.setHex(rng.pick([0x5ceba4, 0xffc65c, 0x66e2f2, 0xc77dff]));
      }
      capInst.setColorAt(count, _color);
      count++;
    }
    stalkInst.count = count;
    capInst.count = count;
    mossInst.count = count;
    stalkInst.instanceMatrix.needsUpdate = true;
    capInst.instanceMatrix.needsUpdate = true;
    mossInst.instanceMatrix.needsUpdate = true;
    if (capInst.instanceColor) capInst.instanceColor.needsUpdate = true;
    this.addInstancedGroup([stalkInst, capInst, mossInst], 190, 2.0);
  }

  private buildCottageAndMeadowProps(rng: SeededRandom, shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    // A. Ribbed multi-lobe heirloom pumpkins with woody stem + twisted curly green tendril vines & leaves
    const pumpkinBodyGeo = new THREE.SphereGeometry(
      0.41,
      PERF_FLAGS.opt_meshopt_foliage_lods ? 14 : 22,
      PERF_FLAGS.opt_meshopt_foliage_lods ? 8 : 12
    );
    const pp = pumpkinBodyGeo.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < pp.count; v++) {
      const vx = pp.getX(v);
      let vy = pp.getY(v);
      const vz = pp.getZ(v);
      const theta = Math.atan2(vz, vx);
      const yNorm = THREE.MathUtils.clamp(vy / 0.41, -1, 1);
      const eq = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
      const rib = 1.0 - 0.115 * safePow(Math.abs(Math.cos(theta * 5.0)), 1.45) * eq;
      const asym = 1.0 + 0.035 * Math.sin(theta * 2.0 + 0.7);
      const poleDent = 1.0 - safePow(Math.abs(yNorm), 2.8) * 0.21;
      if (vy < -0.28) vy = -0.28 + (vy + 0.28) * 0.22;
      pp.setXYZ(v, vx * rib * asym * 1.12, (vy * poleDent * 0.82) + 0.27, vz * rib * asym * 1.12);
    }
    pumpkinBodyGeo.computeVertexNormals();

    const pumpkinStemGeo = createTaperedTubeGeometry(
      [
        new THREE.Vector3(0, 0.49, 0),
        new THREE.Vector3(0.018, 0.58, -0.012),
        new THREE.Vector3(0.075, 0.67, 0.036),
      ],
      7,
      8,
      (t, theta) => THREE.MathUtils.lerp(0.078, 0.028, t) * (1 + 0.15 * Math.cos(theta * 5)),
      1.0
    );

    const vineParts: THREE.BufferGeometry[] = [];
    // Creeping runner vine + 2 helical spring tendril curls + 2 broad lobed leaves
    vineParts.push(
      createTaperedTubeGeometry(
        [
          new THREE.Vector3(0.04, 0.56, 0.01),
          new THREE.Vector3(0.32, 0.44, 0.18),
          new THREE.Vector3(0.52, 0.12, 0.32),
          new THREE.Vector3(0.76, 0.03, 0.16),
          new THREE.Vector3(0.98, 0.025, 0.34),
        ],
        12,
        5,
        (t) => THREE.MathUtils.lerp(0.018, 0.008, t),
        2.0
      )
    );
    for (let curl = 0; curl < 2; curl++) {
      const spiralPts: THREE.Vector3[] = [];
      const basePos = curl === 0 ? new THREE.Vector3(0.07, 0.58, 0.03) : new THREE.Vector3(0.68, 0.04, 0.22);
      const turns = 2.4;
      for (let step = 0; step <= 14; step++) {
        const s = step / 14;
        const ang = s * Math.PI * 2 * turns;
        const rad = THREE.MathUtils.lerp(0.042, 0.018, s);
        spiralPts.push(
          new THREE.Vector3(
            basePos.x + s * (curl === 0 ? 0.18 : 0.22) + Math.cos(ang) * rad,
            basePos.y + (curl === 0 ? -s * 0.08 : s * 0.12) + Math.sin(ang) * rad,
            basePos.z + s * (curl === 0 ? -0.14 : 0.16)
          )
        );
      }
      vineParts.push(
        createTaperedTubeGeometry(spiralPts, 14, 4, (t) => THREE.MathUtils.lerp(0.009, 0.004, t), 1.5)
      );
    }
    for (let lf = 0; lf < 2; lf++) {
      const pLeaf = createBotanicalLeafGeometry({
        width: 0.24,
        length: 0.28,
        segsW: 2,
        segsH: 3,
        archZ: 0.08,
        archDrop: 0.26,
        serrateFreq: 16,
        serrateAmp: 0.18,
        heartBase: true,
      });
      placeGeometry(pLeaf, {
        rot: [1.18, lf === 0 ? 0.95 : -1.1, 0],
        pos: [lf === 0 ? 0.56 : -0.34, 0.08, lf === 0 ? 0.24 : 0.28],
      });
      vineParts.push(pLeaf);
    }
    const pumpkinVineGeo = safeMerge(vineParts);

    // B. Coopered oak barrel with bulged staves, bung/lid lip & riveted iron hoops
    const barrelWoodParts: THREE.BufferGeometry[] = [
      createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.0, 0.02),
          new THREE.Vector2(0.32, 0.02),
          new THREE.Vector2(0.34, 0.0),
          new THREE.Vector2(0.38, 0.02),
          new THREE.Vector2(0.45, 0.28),
          new THREE.Vector2(0.485, 0.47),
          new THREE.Vector2(0.45, 0.66),
          new THREE.Vector2(0.38, 0.92),
          new THREE.Vector2(0.35, 0.94),
          new THREE.Vector2(0.33, 0.90),
          new THREE.Vector2(0.0, 0.90),
        ],
        24,
        0.011,
        16
      ),
    ];
    // Raised lid cross-battens + protruding wooden bung plug on top lid
    const lidBatten = new THREE.BoxGeometry(0.60, 0.028, 0.065);
    lidBatten.translate(0, 0.915, 0);
    const topBung = new THREE.CylinderGeometry(0.036, 0.042, 0.048, 10);
    topBung.translate(0.16, 0.92, 0.12);
    const sideBung = new THREE.CylinderGeometry(0.034, 0.04, 0.045, 10);
    placeGeometry(sideBung, { rot: [0, 0, -Math.PI * 0.5], pos: [0.49, 0.47, 0] });
    barrelWoodParts.push(lidBatten, topBung, sideBung);
    const barrelWoodGeo = safeMerge(barrelWoodParts);

    const ironParts: THREE.BufferGeometry[] = [];
    const hoopConfigs: Array<[number, number]> = [
      [0.09, 0.398],
      [0.27, 0.458],
      [0.67, 0.458],
      [0.85, 0.398],
    ];
    for (const [hy, hr] of hoopConfigs) {
      const hoop = new THREE.LatheGeometry(
        [
          new THREE.Vector2(hr + 0.002, hy - 0.025),
          new THREE.Vector2(hr + 0.015, hy - 0.018),
          new THREE.Vector2(hr + 0.016, hy + 0.018),
          new THREE.Vector2(hr + 0.002, hy + 0.025),
        ],
        18
      );
      ironParts.push(hoop);

      for (let rv = 0; rv < 8; rv++) {
        const ang = (rv / 8) * Math.PI * 2;
        const rivet = new THREE.SphereGeometry(0.018, 4, 2);
        rivet.translate(Math.cos(ang) * (hr + 0.015), hy, Math.sin(ang) * (hr + 0.015));
        ironParts.push(rivet);
      }
    }
    const barrelIronGeo = safeMerge(ironParts);

    // C. Slatted wooden crates with heavy corner posts, frame rails & diagonal corner braces
    const crateFrameParts: THREE.BufferGeometry[] = [];
    const crateSlatParts: THREE.BufferGeometry[] = [];
    const crateIronParts: THREE.BufferGeometry[] = [];
    const C = 0.41; // half extent -> 0.82m crate grounded at y=0..0.84

    // 4 heavy corner posts
    for (const sx of [-C + 0.04, C - 0.04]) {
      for (const sz of [-C + 0.04, C - 0.04]) {
        const post = new THREE.BoxGeometry(0.088, 0.84, 0.088);
        post.translate(sx, 0.42, sz);
        crateFrameParts.push(post);
      }
    }
    // Top, bottom rails & diagonal side braces on all 4 vertical faces
    for (let f = 0; f < 4; f++) {
      const fYaw = f * Math.PI * 0.5;
      for (const ry of [0.05, 0.79]) {
        const rail = new THREE.BoxGeometry(0.84, 0.085, 0.065);
        placeGeometry(rail, { pos: [0, ry, C - 0.025], rot: [0, fYaw, 0] });
        crateFrameParts.push(rail);
      }
      const brace = new THREE.BoxGeometry(0.90, 0.066, 0.052);
      placeGeometry(brace, { rot: [0, 0, 0.785], pos: [0, 0.42, C - 0.02] });
      placeGeometry(brace, { rot: [0, fYaw, 0] });
      crateFrameParts.push(brace);

      // 4 spaced horizontal slats recessed behind the frame & brace
      for (let sl = 0; sl < 4; sl++) {
        const slat = new THREE.BoxGeometry(0.70, 0.135, 0.032);
        placeGeometry(slat, { pos: [0, 0.15 + sl * 0.18, C - 0.058], rot: [0, fYaw, 0] });
        crateSlatParts.push(slat);
      }

      // Iron corner strap plates & nail heads at top corners
      for (const cx of [-C + 0.04, C - 0.04]) {
        for (const cy of [0.05, 0.79]) {
          const nail = new THREE.SphereGeometry(0.018, 4, 2);
          placeGeometry(nail, { pos: [cx, cy, C + 0.012], rot: [0, fYaw, 0] });
          crateIronParts.push(nail);
        }
      }
    }
    // Top & bottom planks with visible slat gaps + inner cross timber
    for (let tp = -2; tp <= 2; tp++) {
      const topPlank = new THREE.BoxGeometry(0.74, 0.034, 0.125);
      topPlank.translate(0, 0.82, tp * 0.155);
      const botPlank = new THREE.BoxGeometry(0.74, 0.034, 0.125);
      botPlank.translate(0, 0.02, tp * 0.155);
      crateSlatParts.push(topPlank, botPlank);
    }

    const crateFrameGeo = safeMerge(crateFrameParts);
    const crateSlatGeo = safeMerge(crateSlatParts);
    const crateIronGeo = safeMerge(crateIronParts);

    // Materials
    const pumpkinMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0xffffff,
      accentColor: 0xffe0a8,
      brushMap: brushes.impastoMap,
      brushScale: 1.4,
      strokeContrast: 0.45,
      rimStrength: 0.44,
    });
    const vineMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x3b6e35,
      accentColor: 0x72ad49,
      brushMap: brushes.impastoMap,
      brushScale: 1.5,
      rimStrength: 0.32,
      side: THREE.DoubleSide,
    });
    const barrelOakMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x7a4e2e,
      accentColor: 0xa87143,
      brushMap: brushes.barkSmearMap,
      brushScale: 1.15,
      rimStrength: 0.30,
    });
    const cratePineMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0xb5834a,
      accentColor: 0xd9aa6c,
      brushMap: brushes.barkSmearMap,
      brushScale: 1.25,
      rimStrength: 0.28,
    });
    const ironMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x2e3442,
      accentColor: 0x626c82,
      brushMap: brushes.impastoMap,
      brushScale: 1.8,
      rimStrength: 0.48,
    });

    this.bag.addMany(
      pumpkinBodyGeo,
      pumpkinStemGeo,
      pumpkinVineGeo,
      barrelWoodGeo,
      barrelIronGeo,
      crateFrameGeo,
      crateSlatGeo,
      crateIronGeo,
      pumpkinMat,
      vineMat,
      barrelOakMat,
      cratePineMat,
      ironMat
    );

    const maxPumpkins = 110;
    const maxBarrels = 56;
    const maxCrates = 48;

    const pBodyInst = this.bag.add(new THREE.InstancedMesh(pumpkinBodyGeo, pumpkinMat, maxPumpkins));
    const pStemInst = this.bag.add(new THREE.InstancedMesh(pumpkinStemGeo, vineMat, maxPumpkins));
    const pVineInst = this.bag.add(new THREE.InstancedMesh(pumpkinVineGeo, vineMat, maxPumpkins));
    pBodyInst.castShadow = true;
    pBodyInst.receiveShadow = true;

    const bWoodInst = this.bag.add(new THREE.InstancedMesh(barrelWoodGeo, barrelOakMat, maxBarrels));
    const bIronInst = this.bag.add(new THREE.InstancedMesh(barrelIronGeo, ironMat, maxBarrels));
    bWoodInst.castShadow = true;
    bWoodInst.receiveShadow = true;

    const cFrameInst = this.bag.add(new THREE.InstancedMesh(crateFrameGeo, barrelOakMat, maxCrates));
    const cSlatInst = this.bag.add(new THREE.InstancedMesh(crateSlatGeo, cratePineMat, maxCrates));
    const cIronInst = this.bag.add(new THREE.InstancedMesh(crateIronGeo, ironMat, maxCrates));
    cFrameInst.castShadow = true;
    cSlatInst.castShadow = !PERF_FLAGS.opt_shadow_cull_cache;
    cSlatInst.receiveShadow = !PERF_FLAGS.opt_shadow_cull_cache;

    const placed: PlacedCoord[] = [];
    const canPlaceProp = (x: number, z: number, r: number): { height: number } | null => {
      if (Math.hypot(x, z - 26) < 8.0) return null;
      for (const [px, pz] of PUSHABLE_PROP_EXCLUSIONS) {
        if (Math.hypot(x - px, z - pz) < r + 1.35) return null;
      }
      for (const c of this.rockColliders) {
        if (Math.hypot(x - c.x, z - c.z) < r + c.radius + 0.55) return null;
      }
      for (const p of placed) {
        if (Math.hypot(x - p.x, z - p.z) < r + p.r + 0.35) return null;
      }
      for (const lm of WORLD_LANDMARKS) {
        if (Math.hypot(x - lm.x, z - lm.z) < 5.6) return null;
      }
      if (isInsideVillageFloor(x, z, 1.5 + r)) return null;
      const s = sampleTerrain(x, z);
      if (s.height < WATER_LEVEL + 0.42 || s.streamMask > 0.22 || s.pathMask > 0.18 || s.rockiness > 0.52) {
        return null;
      }
      getTerrainNormal(x, z, _normalOut);
      if (_normalOut.y < 0.87) return null;
      return { height: s.height };
    };

    // Curated scenic anchors near Lavender Cottage, Hollow Log, Arbors, Campsites, Windmill, Pier & Meadow
    const pumpkinHubs: Array<[number, number, number, number]> = [
      [-210, 175, 6.2, 16.5], // Painter's Lavender Cottage garden patch
      [34, 24, 5.8, 14.5],    // Cozy Hollow Log clearing
      [0, 26, 9.5, 24.0],     // Sunlit Spawn meadow fringes
      [84, 34, 4.6, 10.5],    // Autumn Arbor
      [-115, 103, 4.6, 10.5], // Lavender Trail Arbor
      [172, 122, 4.6, 10.5],  // Maple Coast Painter Camp
      [30, -34, 4.6, 10.5],   // Waterfall Overlook Camp
    ];

    let pCount = 0;
    const pumpkinPalette = [0xe86c22, 0xf27d29, 0xd9531e, 0xeb9b38, 0x94ad68];
    for (let tries = 0; tries < 1800 && pCount < maxPumpkins; tries++) {
      const hub = pumpkinHubs[tries % pumpkinHubs.length];
      const ang = rng.range(0, Math.PI * 2);
      const rad = rng.range(hub[2], hub[3]);
      const x = hub[0] + Math.cos(ang) * rad;
      const z = hub[1] + Math.sin(ang) * rad;
      const sc = rng.range(0.75, 1.32);
      const hit = canPlaceProp(x, z, 0.52 * sc);
      if (!hit) continue;

      placed.push({ x, z, r: 0.52 * sc });
      _dummy.position.set(x, hit.height - 0.03, z);
      _dummy.rotation.set(rng.range(-0.08, 0.08), rng.range(0, Math.PI * 2), rng.range(-0.08, 0.08));
      _dummy.scale.set(sc, sc * rng.range(0.88, 1.12), sc);
      _dummy.updateMatrix();
      pBodyInst.setMatrixAt(pCount, _dummy.matrix);
      pStemInst.setMatrixAt(pCount, _dummy.matrix);
      pVineInst.setMatrixAt(pCount, _dummy.matrix);

      _color.setHex(rng.pick(pumpkinPalette)).offsetHSL(rng.range(-0.015, 0.015), 0, rng.range(-0.04, 0.05));
      pBodyInst.setColorAt(pCount, _color);
      pCount++;
    }
    pBodyInst.count = pCount;
    pStemInst.count = pCount;
    pVineInst.count = pCount;
    pBodyInst.instanceMatrix.needsUpdate = true;
    pStemInst.instanceMatrix.needsUpdate = true;
    pVineInst.instanceMatrix.needsUpdate = true;
    if (pBodyInst.instanceColor) pBodyInst.instanceColor.needsUpdate = true;
    this.addInstancedGroup([pBodyInst, pStemInst, pVineInst], 0, 2.0);

    const supplyHubs: Array<[number, number, number, number]> = [
      [-210, 175, 6.4, 15.0], // Lavender Cottage yard
      [20, -285, 6.2, 14.5],  // Highland Windmill stores
      [176, 145, 5.5, 13.0],  // Mirror Lake Pier shore
      [84, 34, 4.4, 9.5],     // Traveler Arbor
      [-115, 103, 4.4, 9.5],  // Lavender Arbor
      [20, -170, 4.4, 9.5],   // Highland Arbor
      [127, 87, 4.4, 9.5],    // Sakura Road Arbor
      [-140, -141, 4.4, 9.5], // Megalith Arbor
      [172, 122, 4.4, 9.5],   // Painter Camp
      [34, -276, 4.4, 9.5],   // Windmill Camp
      [34, 24, 5.5, 12.5],    // Hollow Log clearing
    ];

    let bCount = 0;
    for (let tries = 0; tries < 1400 && bCount < maxBarrels; tries++) {
      const hub = supplyHubs[tries % supplyHubs.length];
      const ang = rng.range(0, Math.PI * 2);
      const rad = rng.range(hub[2], hub[3]);
      const x = hub[0] + Math.cos(ang) * rad;
      const z = hub[1] + Math.sin(ang) * rad;
      const sc = rng.range(0.88, 1.15);
      const hit = canPlaceProp(x, z, 0.56 * sc);
      if (!hit) continue;

      placed.push({ x, z, r: 0.56 * sc });
      _dummy.position.set(x, hit.height - 0.03, z);
      _dummy.rotation.set(rng.range(-0.04, 0.04), rng.range(0, Math.PI * 2), rng.range(-0.04, 0.04));
      _dummy.scale.setScalar(sc);
      _dummy.updateMatrix();
      bWoodInst.setMatrixAt(bCount, _dummy.matrix);
      bIronInst.setMatrixAt(bCount, _dummy.matrix);
      _color.setRGB(rng.range(0.86, 1.12), rng.range(0.86, 1.08), rng.range(0.84, 1.06));
      bWoodInst.setColorAt(bCount, _color);
      this.rockColliders.push({ x, y: hit.height, z, radius: 0.50 * sc, height: 0.95 * sc });
      bCount++;
    }
    bWoodInst.count = bCount;
    bIronInst.count = bCount;
    bWoodInst.instanceMatrix.needsUpdate = true;
    bIronInst.instanceMatrix.needsUpdate = true;
    if (bWoodInst.instanceColor) bWoodInst.instanceColor.needsUpdate = true;
    this.addInstancedGroup([bWoodInst, bIronInst], 0, 2.0);

    let cCount = 0;
    for (let tries = 0; tries < 1400 && cCount < maxCrates; tries++) {
      const hub = supplyHubs[(tries + 3) % supplyHubs.length];
      const ang = rng.range(0, Math.PI * 2);
      const rad = rng.range(hub[2], hub[3]);
      const x = hub[0] + Math.cos(ang) * rad;
      const z = hub[1] + Math.sin(ang) * rad;
      const sc = rng.range(0.85, 1.15);
      const hit = canPlaceProp(x, z, 0.58 * sc);
      if (!hit) continue;

      placed.push({ x, z, r: 0.58 * sc });
      _dummy.position.set(x, hit.height - 0.03, z);
      _dummy.rotation.set(rng.range(-0.04, 0.04), rng.range(0, Math.PI * 2), rng.range(-0.04, 0.04));
      _dummy.scale.setScalar(sc);
      _dummy.updateMatrix();
      cFrameInst.setMatrixAt(cCount, _dummy.matrix);
      cSlatInst.setMatrixAt(cCount, _dummy.matrix);
      cIronInst.setMatrixAt(cCount, _dummy.matrix);
      _color.setRGB(rng.range(0.88, 1.12), rng.range(0.88, 1.10), rng.range(0.85, 1.08));
      cSlatInst.setColorAt(cCount, _color);
      this.rockColliders.push({ x, y: hit.height, z, radius: 0.52 * sc, height: 0.85 * sc });
      cCount++;
    }
    cFrameInst.count = cCount;
    cSlatInst.count = cCount;
    cIronInst.count = cCount;
    cFrameInst.instanceMatrix.needsUpdate = true;
    cSlatInst.instanceMatrix.needsUpdate = true;
    cIronInst.instanceMatrix.needsUpdate = true;
    if (cSlatInst.instanceColor) cSlatInst.instanceColor.needsUpdate = true;
    this.addInstancedGroup([cFrameInst, cSlatInst, cIronInst], 0, 2.0);
  }

  private buildGodRays(shared: SharedPainterlyUniforms): THREE.ShaderMaterial {
    const rayMat = this.bag.add(
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: shared.uTime,
          uSunGlowColor: shared.uSunGlowColor,
          uNightFactor: shared.uNightFactor,
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            vUv = uv;
            vNormal = normalize(normalMatrix * normal);
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mv.xyz;
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform vec3 uSunGlowColor;
          uniform float uNightFactor;
          varying vec2 vUv;
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            vec3 V = normalize(vViewPos);
            float edgeSoft = pow(abs(dot(normalize(vNormal), V)), 1.6);
            float vertFade = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.22, vUv.y);
            float shimmer = 0.72 + 0.28 * sin(vUv.x * 16.0 + uTime * 0.45);
            float dayVis = (1.0 - uNightFactor * 0.85);
            float alpha = edgeSoft * vertFade * shimmer * 0.13 * dayVis;
            gl_FragColor = vec4(uSunGlowColor * 1.15, alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      })
    );

    const shaftLocations: Array<[number, number, number]> = [
      [-6, 12, 3.8],
      [8, 4, 4.4],
      [-5, -18, 5.2],
      [9, -22, 4.8],
      [-36, -12, 4.2],
      [30, -14, 4.6],
      [28, 20, 4.0],
      [-42, -56, 4.5],
      [16, -42, 4.2],
      [-200, 165, 5.0],
      [-236, -205, 5.2],
      [246, 138, 5.0],
      [16, -270, 5.4],
    ];

    const coneGeo = this.bag.add(new THREE.CylinderGeometry(1.1, 3.4, 28, 12, 1, true));
    for (const [sx, sz, radScale] of shaftLocations) {
      const sy = sampleTerrain(sx, sz).height;
      const shaft = new THREE.Mesh(coneGeo, rayMat);
      shaft.position.set(sx, sy + 12.5, sz);
      shaft.scale.set(radScale * 0.35, 1.0, radScale * 0.35);
      shaft.rotation.set(0.18, 0, -0.28);
      shaft.renderOrder = 4;
      this.group.add(shaft);
    }

    return rayMat;
  }

  public setGrassDensity(ratio: number): void {
    this.grassDensityRatio = THREE.MathUtils.clamp(ratio, 0.25, 1.0);
    for (const tier of this.grassTiers) {
      for (const chunk of tier.chunks) {
        chunk.mesh.count = Math.floor(chunk.visibleCount * this.grassDensityRatio);
        chunk.mesh.visible = chunk.mesh.count > 0;
      }
    }

    this.flowerDensityRatio = THREE.MathUtils.clamp(0.45 + ratio * 0.55, 0.45, 1.0);
    for (const pool of this.flowerPools) {
      for (const tier of [pool.nearTier, pool.farTier]) {
        for (const chunk of tier.chunks) {
          const activeCount = Math.floor(chunk.visibleCount * this.flowerDensityRatio);
          chunk.stemInst.count = activeCount;
          chunk.petalInst.count = activeCount;
          chunk.centerInst.count = activeCount;
          chunk.stemInst.visible = activeCount > 0;
          chunk.petalInst.visible = activeCount > 0;
          chunk.centerInst.visible = activeCount > 0;
        }
      }
    }
  }

  public dispose(): void {
    if (this.chunkWorker) {
      this.chunkWorker.terminate();
      this.chunkWorker = null;
    }
    this.completedChunkQueue.length = 0;
    this.bag.dispose();
  }
}
