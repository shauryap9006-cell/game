import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import { TreeCollider, TreeSpecies } from '../core/types';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import {
  BRIDGE_Z,
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
  PIER_X_START,
  PIER_Z,
  PLAYABLE_RADIUS,
  STEPPING_STONE_Z,
  WATER_LEVEL,
  WORLD_HALF,
  WORLD_LANDMARKS,
  getStreamCenterX,
  sampleTerrain,
} from '../utils/noise';
import { SeededRandom } from '../utils/random';
import {
  DisposableBag,
  createCanopyCardGeometry,
  createFoliageMaterial,
} from './sharedMesh';
import { VILLAGE_STRUCTURE_SITES } from './villageStructures';

type VisualTreeKind = TreeSpecies | 'willow';
type PrototypeKey =
  | 'pine_0'
  | 'pine_1'
  | 'oak_0'
  | 'oak_1'
  | 'birch_0'
  | 'birch_1'
  | 'blossom_0'
  | 'blossom_1'
  | 'ancient_0'
  | 'ancient_1'
  | 'maple_0'
  | 'maple_1'
  | 'cypress_0'
  | 'willow_0'
  | 'willow_1';

interface LeafClusterSpec {
  offset: THREE.Vector3;
  normal: THREE.Vector3;
  scale: number;
  depth: number;
  tint: THREE.Color;
}

interface TreePrototype {
  key: PrototypeKey;
  visualKind: VisualTreeKind;
  colliderSpecies: TreeSpecies;
  trunkGeo: THREE.BufferGeometry;
  detailGeo: THREE.BufferGeometry | null;
  leafSpecs: LeafClusterSpec[];
  trunkRadius: number;
  canopyY: number;
  canopyRadius: number;
}

interface TreePlacement {
  id: number;
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
}

interface TreeInstanceHandle {
  trunkInst: THREE.InstancedMesh;
  trunkIdx: number;
  detailInst: THREE.InstancedMesh | null;
  leafInst: THREE.InstancedMesh | null;
  leafStart: number;
  leafCount: number;
  proto: TreePrototype;
  barkMat: THREE.Material;
  savedTrunkMat4: THREE.Matrix4 | null;
  savedLeafMat4s: THREE.Matrix4[] | null;
}

const _zeroTreeMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

interface TubeOptions {
  capStart?: boolean;
  capEnd?: boolean;
  /** Offset along the end tangent for the end-cap vertex (negative creates a recessed hollow pocket). */
  tipPinch?: number;
}

function wrapDeltaAngle(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Builds a watertight, seam-welded tapered branch or trunk tube along a smooth spline
 * using parallel-transport frames (zero Frenet twisting, optional organic end caps/recesses).
 */
function createOrganicBranchTube(
  points: THREE.Vector3[],
  tubularSegments: number,
  radialSegments: number,
  radiusFn: (t: number, theta: number) => number,
  uvVRepeat = 3.0,
  options: TubeOptions = {}
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const ringVerts = radialSegments + 1;
  const baseVertCount = (tubularSegments + 1) * ringVerts;
  const extraStart = options.capStart ? 1 : 0;
  const extraEnd = options.capEnd ? 1 : 0;
  const totalVerts = baseVertCount + extraStart + extraEnd;

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices: number[] = [];

  const tangentPrev = curve.getTangentAt(0).normalize();
  const upRef = Math.abs(tangentPrev.y) > 0.92 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const normal = new THREE.Vector3().crossVectors(upRef, tangentPrev).normalize();
  const binormal = new THREE.Vector3();
  const tangentCurr = new THREE.Vector3();
  const rotAxis = new THREE.Vector3();
  const rotQuat = new THREE.Quaternion();
  const radial = new THREE.Vector3();
  const center = new THREE.Vector3();

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    curve.getPointAt(t, center);
    curve.getTangentAt(t, tangentCurr).normalize();

    if (i > 0) {
      rotAxis.crossVectors(tangentPrev, tangentCurr);
      const axisLen = rotAxis.length();
      if (axisLen > 1e-6) {
        rotAxis.divideScalar(axisLen);
        const angle = Math.acos(THREE.MathUtils.clamp(tangentPrev.dot(tangentCurr), -1, 1));
        rotQuat.setFromAxisAngle(rotAxis, angle);
        normal.applyQuaternion(rotQuat);
      }
      normal.addScaledVector(tangentCurr, -normal.dot(tangentCurr)).normalize();
      tangentPrev.copy(tangentCurr);
    }

    binormal.crossVectors(normal, tangentCurr).normalize();

    for (let j = 0; j <= radialSegments; j++) {
      const u = j / radialSegments;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      radial.set(
        cosT * normal.x + sinT * binormal.x,
        cosT * normal.y + sinT * binormal.y,
        cosT * normal.z + sinT * binormal.z
      );

      const r = Math.max(0.008, radiusFn(t, theta));
      const vIdx = i * ringVerts + j;
      positions[vIdx * 3] = center.x + radial.x * r;
      positions[vIdx * 3 + 1] = center.y + radial.y * r;
      positions[vIdx * 3 + 2] = center.z + radial.z * r;
      uvs[vIdx * 2] = u;
      uvs[vIdx * 2 + 1] = t * uvVRepeat;
    }
  }

  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  let cursor = baseVertCount;
  if (options.capStart) {
    curve.getPointAt(0, center);
    curve.getTangentAt(0, tangentCurr).normalize();
    const startIdx = cursor++;
    positions[startIdx * 3] = center.x - tangentCurr.x * 0.02;
    positions[startIdx * 3 + 1] = center.y - tangentCurr.y * 0.02;
    positions[startIdx * 3 + 2] = center.z - tangentCurr.z * 0.02;
    uvs[startIdx * 2] = 0.5;
    uvs[startIdx * 2 + 1] = 0;
    for (let j = 0; j < radialSegments; j++) {
      indices.push(startIdx, j, j + 1);
    }
  }

  if (options.capEnd) {
    curve.getPointAt(1, center);
    curve.getTangentAt(1, tangentCurr).normalize();
    const pinch = options.tipPinch ?? 0.025;
    const endIdx = cursor++;
    positions[endIdx * 3] = center.x + tangentCurr.x * pinch;
    positions[endIdx * 3 + 1] = center.y + tangentCurr.y * pinch;
    positions[endIdx * 3 + 2] = center.z + tangentCurr.z * pinch;
    uvs[endIdx * 2] = 0.5;
    uvs[endIdx * 2 + 1] = uvVRepeat;
    const lastRing = tubularSegments * ringVerts;
    for (let j = 0; j < radialSegments; j++) {
      indices.push(endIdx, lastRing + j + 1, lastRing + j);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Weld seam normals so u=0 and u=1 share an identical smooth normal across every ring
  const normAttr = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i <= tubularSegments; i++) {
    const first = i * ringVerts;
    const last = first + radialSegments;
    const nx = normAttr.getX(first) + normAttr.getX(last);
    const ny = normAttr.getY(first) + normAttr.getY(last);
    const nz = normAttr.getZ(first) + normAttr.getZ(last);
    const len = Math.hypot(nx, ny, nz) || 1;
    normAttr.setXYZ(first, nx / len, ny / len, nz / len);
    normAttr.setXYZ(last, nx / len, ny / len, nz / len);
  }
  normAttr.needsUpdate = true;

  return geo;
}

/**
 * Creates a gnarled broken branch stub or recessed hollow knot collar protruding from a trunk.
 */
function createKnotOrStubGeometry(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  length: number,
  baseRadius: number,
  hollow: boolean,
  rng: SeededRandom
): THREE.BufferGeometry {
  const unitDir = dir.clone().normalize();
  const side = new THREE.Vector3(-unitDir.z, 0.2, unitDir.x).normalize();
  const p0 = origin.clone();
  const p1 = origin
    .clone()
    .addScaledVector(unitDir, length * 0.48)
    .addScaledVector(side, rng.range(-0.08, 0.08) * length);
  p1.y += length * 0.08;
  const p2 = origin
    .clone()
    .addScaledVector(unitDir, length)
    .addScaledVector(side, rng.range(-0.12, 0.12) * length);
  p2.y += hollow ? length * 0.04 : length * 0.18;

  return createOrganicBranchTube(
    [p0, p1, p2],
    5,
    6,
    (t, theta) => {
      const collar = Math.exp(-Math.pow((t - 0.18) / 0.22, 2)) * 0.28;
      const lip = hollow ? Math.exp(-Math.pow((t - 0.9) / 0.12, 2)) * 0.14 : 0;
      const taper = hollow
        ? THREE.MathUtils.lerp(baseRadius * 1.15, baseRadius * 0.66, t)
        : THREE.MathUtils.lerp(baseRadius * 1.18, baseRadius * 0.34, t);
      const gnarl = 1.0 + 0.09 * Math.sin(theta * 4 + t * 5.0);
      return (taper * (1 + collar + lip)) * gnarl;
    },
    1.5,
    { capEnd: true, tipPinch: hollow ? -baseRadius * 0.72 : baseRadius * 0.24 }
  );
}

/**
 * Generates a tileable 512x512 RGBA DataTexture tailored to Silver Birch bark:
 * - R: relief height for tangent-space bump lighting
 * - G: pigment mask (0 = silver-white papery bark, 1 = dark charcoal lenticels & diamond scars)
 * - B: papery peel highlight ridge
 */
function createBirchBarkDataTexture(): THREE.DataTexture {
  const size = 512;
  const data = new Uint8Array(size * size * 4);
  const rng = new SeededRandom(48219);

  // Base creamy papery birch bark with subtle horizontal band variation
  for (let y = 0; y < size; y++) {
    const v = (y / size) * Math.PI * 2;
    const bandTone = Math.sin(v * 3) * 8 + Math.cos(v * 7 + 1.1) * 6;
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      const paperGrain = Math.sin(u * 11 + v * 2) * 5 + Math.cos(v * 23 + Math.sin(u * 4)) * 6;
      const idx = (y * size + x) * 4;
      const r = THREE.MathUtils.clamp(Math.round(138 + paperGrain), 80, 195);
      const g = THREE.MathUtils.clamp(Math.round(36 + bandTone + rng.range(-5, 5)), 12, 75);
      const b = THREE.MathUtils.clamp(Math.round(150 + paperGrain * 0.8), 90, 210);
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }

  const blendPixel = (px: number, py: number, rVal: number, gVal: number, bVal: number, alpha: number) => {
    const wx = ((px % size) + size) % size;
    const wy = ((py % size) + size) % size;
    const idx = (wy * size + wx) * 4;
    data[idx] = Math.round(THREE.MathUtils.lerp(data[idx], rVal, alpha));
    data[idx + 1] = Math.round(THREE.MathUtils.lerp(data[idx + 1], gVal, alpha));
    data[idx + 2] = Math.round(THREE.MathUtils.lerp(data[idx + 2], bVal, alpha));
  };

  // Horizontal dark lenticel rings & short papery striations
  for (let i = 0; i < 165; i++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const halfLen = rng.range(10, 54);
    const halfThick = rng.range(1.1, 2.8);
    const arch = rng.range(-2.2, 2.2);
    const darkG = rng.range(205, 246);

    const minX = Math.floor(cx - halfLen - 1);
    const maxX = Math.ceil(cx + halfLen + 1);
    const minY = Math.floor(cy - halfThick - 3);
    const maxY = Math.ceil(cy + halfThick + 3);

    for (let x = minX; x <= maxX; x++) {
      const tx = (x - cx) / halfLen;
      if (Math.abs(tx) > 1) continue;
      const taper = Math.sqrt(Math.max(0, 1 - tx * tx));
      const yMid = cy + (1 - tx * tx) * arch;

      for (let y = minY; y <= maxY; y++) {
        const dy = Math.abs(y - yMid);
        const effThick = halfThick * taper;
        if (dy <= effThick + 1.2) {
          const core = 1 - THREE.MathUtils.clamp(dy / Math.max(0.4, effThick + 0.6), 0, 1);
          blendPixel(x, y, 66, darkG, 82, core * 0.92);
        } else if (y > yMid && dy <= effThick + 2.8) {
          // Crisp light papery curl lip beneath dark lenticels
          blendPixel(x, y, 182, 44, 195, 0.35);
        }
      }
    }
  }

  // Classic Silver Birch dark diamond / chevron eye-knots
  for (let k = 0; k < 12; k++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const rx = rng.range(14, 24);
    const ry = rng.range(6, 11);
    for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx++) {
      const nx = Math.abs(dx) / rx;
      const maxDy = ry * Math.pow(Math.max(0, 1 - nx), 1.35);
      for (let dy = -Math.ceil(maxDy + 2); dy <= Math.ceil(maxDy + 2); dy++) {
        const dist = Math.abs(dy) / Math.max(0.5, maxDy);
        if (dist <= 1.0) {
          const w = (1 - dist * dist) * 0.95;
          blendPixel(Math.round(cx + dx), Math.round(cy + dy), 50, 244, 70, w);
        } else if (dist <= 1.35) {
          blendPixel(Math.round(cx + dx), Math.round(cy + dy), 178, 130, 182, 0.45);
        }
      }
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const FOLIAGE_PALETTES: Record<VisualTreeKind, [number, number, number]> = {
  pine: [0x1c5742, 0x2c7854, 0x45945d],
  oak: [0x266335, 0x498d3c, 0x7cb342],
  birch: [0xd99024, 0xf2ba36, 0xffe066],
  blossom: [0xd95f97, 0xf28db8, 0xb87ee8],
  ancient: [0x1f5c47, 0x3b8052, 0x6fb86b],
  maple: [0x99231f, 0xd64829, 0xf58c2e],
  cypress: [0x1b4535, 0x2d6647, 0x528554],
  willow: [0x2c6336, 0x5b9e4b, 0x99c964],
};

function createTreePrototype(
  key: PrototypeKey,
  visualKind: VisualTreeKind,
  variant: 0 | 1,
  seed: number
): TreePrototype {
  const rng = new SeededRandom(seed);
  const parts: THREE.BufferGeometry[] = [];
  const birchDarkParts: THREE.BufferGeometry[] = [];
  const leafSpecs: LeafClusterSpec[] = [];

  const pal = FOLIAGE_PALETTES[visualKind];
  const colorA = new THREE.Color(pal[0]);
  const colorB = new THREE.Color(pal[1]);
  const colorC = new THREE.Color(pal[2]);

  const addCanopyCloud = (
    center: THREE.Vector3,
    radius: number,
    count: number,
    leafScale: number,
    verticalSquash = 0.76
  ) => {
    for (let i = 0; i < count; i++) {
      const u = rng.next();
      const v = rng.next();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const rad = radius * Math.pow(rng.range(0.28, 1.0), 0.55);
      const nx = Math.sin(phi) * Math.cos(theta);
      const ny = Math.cos(phi) * 0.78 + 0.18;
      const nz = Math.sin(phi) * Math.sin(theta);

      const offset = new THREE.Vector3(
        center.x + nx * rad,
        center.y + ny * rad * verticalSquash,
        center.z + nz * rad
      );
      const normal = new THREE.Vector3(nx, Math.max(-0.2, ny + 0.35), nz).normalize();
      const depth = THREE.MathUtils.clamp((rad / Math.max(0.1, radius)) * 0.65 + (ny * 0.5 + 0.5) * 0.45, 0, 1);

      const tint = new THREE.Color();
      if (depth < 0.5) {
        tint.copy(colorA).lerp(colorB, depth * 2.0);
      } else {
        tint.copy(colorB).lerp(colorC, (depth - 0.5) * 2.0);
      }
      tint.offsetHSL(rng.range(-0.03, 0.03), rng.range(-0.05, 0.06), rng.range(-0.05, 0.06));

      leafSpecs.push({
        offset,
        normal,
        scale: leafScale * rng.range(0.76, 1.28),
        depth,
        tint,
      });
    }
  };

  let baseRadius = 0.54;
  let trunkHeight = 7.8;
  let canopyY = 9.6;
  let canopyRadius = 4.9;
  let colliderSpecies: TreeSpecies = visualKind === 'willow' ? 'oak' : visualKind;

  if (visualKind === 'ancient' || visualKind === 'oak') {
    const isAncient = visualKind === 'ancient';
    baseRadius = isAncient ? 0.92 : 0.54;
    trunkHeight = isAncient ? 9.8 : 7.8;

    const leanDir = rng.range(0, Math.PI * 2);
    const bendAmp = isAncient ? 0.85 : variant === 0 ? 0.45 : 0.62;
    const bendX = Math.cos(leanDir) * bendAmp;
    const bendZ = Math.sin(leanDir) * bendAmp;

    // Multi-ring sinuous fluted trunk with burl swelling and a subtle recessed hollow-knot pocket
    const trunkPts: THREE.Vector3[] = [];
    for (let s = 0; s <= 6; s++) {
      const t = s / 6;
      const sway = Math.sin(t * Math.PI * 1.15) * 0.72 + Math.sin(t * Math.PI * 2.1 + variant) * 0.16;
      trunkPts.push(
        new THREE.Vector3(
          bendX * sway,
          THREE.MathUtils.lerp(-0.55, trunkHeight, t),
          bendZ * sway
        )
      );
    }
    const trunkCurve = new THREE.CatmullRomCurve3(trunkPts);
    const knotT = rng.range(0.36, 0.54);
    const knotAngle = rng.range(0, Math.PI * 2);
    const twistDir = variant === 0 ? 1 : -1;
    const fluteCount = isAncient ? 6 : 5;

    parts.push(
      createOrganicBranchTube(
        trunkPts,
        isAncient ? 16 : 14,
        isAncient ? 12 : 10,
        (t, theta) => {
          const baseTaper = THREE.MathUtils.lerp(baseRadius * 1.16, baseRadius * 0.36, Math.pow(Math.max(0, t), 0.82));
          const rootFlare = Math.pow(Math.max(0, 1 - t * 2.7), 2.1) * baseRadius * 0.42;
          const crownCollar = Math.exp(-Math.pow((t - 0.82) / 0.12, 2)) * baseRadius * 0.12;
          const crease =
            1.0 +
            (0.055 + Math.pow(Math.max(0, 1 - t), 1.4) * 0.085) * Math.sin(theta * fluteCount + t * 3.8 * twistDir) +
            0.028 * Math.sin(theta * (fluteCount * 2 + 1) - t * 2.6 * twistDir);

          // Recessed hollow-knot dimple surrounded by raised callus bark lip
          const dTheta = wrapDeltaAngle(theta, knotAngle) / 0.58;
          const dT = (t - knotT) / 0.095;
          const d2 = dTheta * dTheta + dT * dT;
          const knotDent = d2 < 1.0 ? -baseRadius * 0.16 * (1 - d2) : 0;
          const knotLip = Math.exp(-Math.pow(Math.sqrt(d2) - 1.05, 2) / 0.18) * baseRadius * 0.11;

          return (baseTaper + rootFlare + crownCollar) * crease + knotDent + knotLip;
        },
        3.6,
        { capEnd: true, tipPinch: 0.08 }
      )
    );

    // 4-5 anchoring gnarled root buttresses biting cleanly into terrain (+ root spur toes)
    const rootCount = isAncient ? 5 : variant === 0 ? 5 : 4;
    for (let r = 0; r < rootCount; r++) {
      const ang = (r / rootCount) * Math.PI * 2 + rng.range(-0.24, 0.24);
      const rLen = baseRadius * (isAncient ? 3.1 : 2.55) * rng.range(0.9, 1.15);
      const lat = ang + (r % 2 === 0 ? 0.22 : -0.22);
      const rStart = new THREE.Vector3(Math.cos(ang) * baseRadius * 0.36, baseRadius * 1.48, Math.sin(ang) * baseRadius * 0.36);
      const rKnee = new THREE.Vector3(Math.cos(ang) * rLen * 0.44, baseRadius * 0.56, Math.sin(ang) * rLen * 0.44);
      const rToe = new THREE.Vector3(Math.cos(lat) * rLen * 0.78, 0.02, Math.sin(lat) * rLen * 0.78);
      const rDive = new THREE.Vector3(Math.cos(lat) * rLen, -0.76, Math.sin(lat) * rLen);
      parts.push(
        createOrganicBranchTube(
          [rStart, rKnee, rToe, rDive],
          7,
          6,
          (t, theta) =>
            THREE.MathUtils.lerp(baseRadius * 0.56, baseRadius * 0.12, Math.pow(Math.max(0, t), 0.75)) *
            (1 + 0.09 * Math.sin(theta * 3 + t * 2.5)),
          2.0,
          { capEnd: true, tipPinch: 0.02 }
        )
      );

      if (r < (isAncient ? 3 : 2)) {
        const spurAng = ang + (r % 2 === 0 ? -0.58 : 0.58);
        const spurEnd = new THREE.Vector3(
          rKnee.x + Math.cos(spurAng) * baseRadius * 1.15,
          -0.68,
          rKnee.z + Math.sin(spurAng) * baseRadius * 1.15
        );
        parts.push(
          createOrganicBranchTube(
            [rKnee.clone().add(new THREE.Vector3(0, -0.05, 0)), rKnee.clone().lerp(spurEnd, 0.52).setY(0.06), spurEnd],
            5,
            5,
            (t) => THREE.MathUtils.lerp(baseRadius * 0.28, baseRadius * 0.09, t),
            1.4,
            { capEnd: true }
          )
        );
      }
    }

    // Subtle hollow-knot collar / snapped lower branch stubs on trunk
    const stubCount = isAncient ? 2 : 1;
    for (let k = 0; k < stubCount; k++) {
      const sT = k === 0 ? rng.range(0.32, 0.48) : rng.range(0.54, 0.66);
      const sAng = knotAngle + (k === 0 ? Math.PI * 0.75 : -Math.PI * 0.5);
      const cPt = trunkCurve.getPointAt(sT);
      const origin = new THREE.Vector3(
        cPt.x + Math.cos(sAng) * baseRadius * 0.35,
        cPt.y,
        cPt.z + Math.sin(sAng) * baseRadius * 0.35
      );
      const dir = new THREE.Vector3(Math.cos(sAng), 0.25, Math.sin(sAng));
      parts.push(
        createKnotOrStubGeometry(
          origin,
          dir,
          baseRadius * rng.range(1.15, 1.55),
          baseRadius * 0.24,
          k === 0,
          rng
        )
      );
    }

    // Bifurcating primary + secondary crooked boughs
    const mainBranches = isAncient ? 5 : 5;
    const crownTop = trunkPts[trunkPts.length - 1];
    for (let b = 0; b < mainBranches; b++) {
      const ang = (b / mainBranches) * Math.PI * 2 + rng.range(-0.28, 0.28) + variant * 0.35;
      const startT = THREE.MathUtils.lerp(0.68, 0.94, b / mainBranches);
      const startPt = trunkCurve.getPointAt(startT);
      const bLen = (isAncient ? 6.0 : 4.55) * rng.range(0.86, 1.16);
      const elev = rng.range(0.32, 0.58);

      const mid1 = new THREE.Vector3(
        startPt.x + Math.cos(ang) * bLen * 0.36,
        startPt.y + bLen * elev * 0.48,
        startPt.z + Math.sin(ang) * bLen * 0.36
      );
      const mid2 = new THREE.Vector3(
        startPt.x + Math.cos(ang + (b % 2 === 0 ? 0.16 : -0.16)) * bLen * 0.72,
        startPt.y + bLen * elev * 0.78,
        startPt.z + Math.sin(ang + (b % 2 === 0 ? 0.16 : -0.16)) * bLen * 0.72
      );
      const endPt = new THREE.Vector3(
        startPt.x + Math.cos(ang + rng.range(-0.22, 0.22)) * bLen,
        startPt.y + bLen * elev,
        startPt.z + Math.sin(ang + rng.range(-0.22, 0.22)) * bLen
      );

      const bRad = baseRadius * 0.43;
      parts.push(
        createOrganicBranchTube(
          [startPt, mid1, mid2, endPt],
          7,
          6,
          (t, theta) =>
            THREE.MathUtils.lerp(bRad, bRad * 0.16, Math.pow(Math.max(0, t), 0.8)) *
            (1 + 0.06 * Math.sin(theta * 4 + t * 3.0)),
          2.0,
          { capEnd: true, tipPinch: 0.03 }
        )
      );

      // Crooked bifurcating secondary fork off primary bough
      const forkAng = ang + (b % 2 === 0 ? 0.68 : -0.68);
      const forkMid = new THREE.Vector3(
        mid1.x + Math.cos(forkAng) * bLen * 0.28,
        mid1.y + bLen * 0.22,
        mid1.z + Math.sin(forkAng) * bLen * 0.28
      );
      const forkEnd = new THREE.Vector3(
        mid1.x + Math.cos(forkAng + rng.range(-0.2, 0.2)) * bLen * 0.56,
        mid1.y + bLen * 0.36,
        mid1.z + Math.sin(forkAng + rng.range(-0.2, 0.2)) * bLen * 0.56
      );
      parts.push(
        createOrganicBranchTube(
          [mid1.clone().lerp(mid2, 0.25), forkMid, forkEnd],
          5,
          5,
          (t) => THREE.MathUtils.lerp(bRad * 0.56, bRad * 0.12, t),
          1.6,
          { capEnd: true, tipPinch: 0.02 }
        )
      );

      const puffRad = isAncient ? 2.85 : 2.55;
      const puffCount = isAncient ? 5 : 4;
      const cardScale = isAncient ? 4.0 : 3.65;
      addCanopyCloud(endPt, puffRad, puffCount, cardScale);
      addCanopyCloud(forkEnd, puffRad * 0.82, Math.max(3, puffCount - 1), cardScale * 0.9);
    }

    addCanopyCloud(
      new THREE.Vector3(crownTop.x, crownTop.y + (isAncient ? 2.7 : 2.0), crownTop.z),
      isAncient ? 3.7 : 2.75,
      isAncient ? 8 : 6,
      isAncient ? 4.2 : 3.6
    );
    canopyY = trunkHeight + 1.8;
    canopyRadius = isAncient ? 6.6 : 4.9;
  } else if (visualKind === 'birch') {
    baseRadius = 0.28;
    trunkHeight = 9.6;
    const stemCount = variant === 0 ? 2 : 3;

    // Shared flared root cluster gripping terrain beneath the multi-stem birch clump
    const rootCount = 5;
    for (let r = 0; r < rootCount; r++) {
      const ang = (r / rootCount) * Math.PI * 2 + rng.range(-0.25, 0.25);
      const rLen = baseRadius * 2.55 * rng.range(0.9, 1.18);
      const rStart = new THREE.Vector3(Math.cos(ang) * baseRadius * 0.45, 0.46, Math.sin(ang) * baseRadius * 0.45);
      const rMid = new THREE.Vector3(Math.cos(ang) * rLen * 0.55, 0.12, Math.sin(ang) * rLen * 0.55);
      const rEnd = new THREE.Vector3(Math.cos(ang) * rLen, -0.56, Math.sin(ang) * rLen);
      parts.push(
        createOrganicBranchTube(
          [rStart, rMid, rEnd],
          5,
          5,
          (t) => THREE.MathUtils.lerp(baseRadius * 0.52, baseRadius * 0.14, t),
          1.8,
          { capEnd: true }
        )
      );

      // Dark fissured basal root-bark sleeve hugging the root flare
      birchDarkParts.push(
        createOrganicBranchTube(
          [rStart.clone().add(new THREE.Vector3(0, 0.04, 0)), rMid.clone().add(new THREE.Vector3(0, 0.015, 0))],
          4,
          5,
          (t) => THREE.MathUtils.lerp(baseRadius * 0.57, baseRadius * 0.24, t),
          1.4,
          { capEnd: true }
        )
      );
    }

    const crownAnchor = new THREE.Vector3();
    for (let s = 0; s < stemCount; s++) {
      const isLead = s === 0;
      const stemAng = (s / stemCount) * Math.PI * 2 + variant * 0.8 + rng.range(-0.25, 0.25);
      const stemBaseOff = isLead ? 0.04 : 0.14;
      const stemH = isLead ? trunkHeight : trunkHeight * rng.range(0.76, 0.90);
      const stemR = isLead ? baseRadius : baseRadius * rng.range(0.68, 0.80);
      const lean = (isLead ? 0.85 : 1.35) * rng.range(0.85, 1.2);

      const sPts: THREE.Vector3[] = [];
      for (let i = 0; i <= 5; i++) {
        const t = i / 5;
        const arc = Math.pow(t, 1.25) * lean + Math.sin(t * Math.PI * 1.4) * 0.14;
        sPts.push(
          new THREE.Vector3(
            Math.cos(stemAng) * (stemBaseOff + arc),
            THREE.MathUtils.lerp(-0.45, stemH, t),
            Math.sin(stemAng) * (stemBaseOff + arc)
          )
        );
      }
      const sCurve = new THREE.CatmullRomCurve3(sPts);
      parts.push(
        createOrganicBranchTube(
          sPts,
          12,
          7,
          (t, theta) => {
            const taper = THREE.MathUtils.lerp(stemR * 1.24, stemR * 0.22, Math.pow(Math.max(0, t), 0.78));
            const flare = Math.pow(Math.max(0, 1 - t * 3.8), 2.0) * stemR * 0.34;
            const ring = 1 + 0.03 * Math.sin(t * 28.0) + 0.035 * Math.sin(theta * 4 + t * 2.0);
            return (taper + flare) * ring;
          },
          4.0,
          { capEnd: true, tipPinch: 0.04 }
        )
      );

      // Dark rough charcoal bark sleeve on lowest 1.1m of each birch stem
      const basePts = [sCurve.getPointAt(0.02), sCurve.getPointAt(0.08), sCurve.getPointAt(0.15)];
      birchDarkParts.push(
        createOrganicBranchTube(
          basePts,
          5,
          7,
          (t, theta) => {
            const stemT = THREE.MathUtils.lerp(0.02, 0.15, t);
            const r = THREE.MathUtils.lerp(stemR * 1.32, stemR * 0.88, t);
            return r * (1 + 0.07 * Math.sin(theta * 7 + stemT * 10));
          },
          1.6,
          { capEnd: true }
        )
      );

      // Sculpted 3D dark lenticel ring collars along upper-mid trunk & branch scars
      for (let lr = 0; lr < 3; lr++) {
        const ringT = 0.28 + lr * 0.2 + rng.range(-0.04, 0.04);
        const pA = sCurve.getPointAt(ringT - 0.016);
        const pB = sCurve.getPointAt(ringT);
        const pC = sCurve.getPointAt(ringT + 0.016);
        const stemRadAtT = THREE.MathUtils.lerp(stemR * 1.24, stemR * 0.22, Math.pow(ringT, 0.78));
        birchDarkParts.push(
          createOrganicBranchTube(
            [pA, pB, pC],
            2,
            7,
            (t, theta) => {
              const bulge = Math.sin(t * Math.PI);
              const crescent = 0.96 + 0.14 * bulge * (0.55 + 0.45 * Math.sin(theta + lr * 2.1));
              return stemRadAtT * crescent;
            },
            0.5,
            { capStart: false, capEnd: false }
          )
        );
      }

      if (isLead) {
        crownAnchor.copy(sPts[sPts.length - 1]);
      }

      // Graceful ascending curved boughs + wispy weeping fork twigs
      const boughCount = isLead ? 3 : 2;
      for (let b = 0; b < boughCount; b++) {
        const bT = THREE.MathUtils.lerp(0.56, 0.90, (b + 0.3) / boughCount);
        const bStart = sCurve.getPointAt(bT);
        const bAng = stemAng + (b % 2 === 0 ? 0.85 : -0.95) + rng.range(-0.3, 0.3);
        const bLen = (isLead ? 3.4 : 2.6) * rng.range(0.85, 1.15);
        const bMid = new THREE.Vector3(
          bStart.x + Math.cos(bAng) * bLen * 0.55,
          bStart.y + bLen * 0.45,
          bStart.z + Math.sin(bAng) * bLen * 0.55
        );
        const bEnd = new THREE.Vector3(
          bStart.x + Math.cos(bAng + rng.range(-0.18, 0.18)) * bLen,
          bStart.y + bLen * 0.64,
          bStart.z + Math.sin(bAng + rng.range(-0.18, 0.18)) * bLen
        );
        const bRad = stemR * 0.42;
        parts.push(
          createOrganicBranchTube(
            [bStart, bMid, bEnd],
            6,
            5,
            (t) => THREE.MathUtils.lerp(bRad, bRad * 0.16, t),
            1.8,
            { capEnd: true, tipPinch: 0.02 }
          )
        );

        // Wispy arched/drooping fork twig
        const twigAng = bAng + (b % 2 === 0 ? 0.55 : -0.55);
        const twigMid = new THREE.Vector3(
          bMid.x + Math.cos(twigAng) * bLen * 0.34,
          bMid.y + bLen * 0.24,
          bMid.z + Math.sin(twigAng) * bLen * 0.34
        );
        const twigTip = new THREE.Vector3(
          bMid.x + Math.cos(twigAng) * bLen * 0.62,
          bMid.y + bLen * 0.12,
          bMid.z + Math.sin(twigAng) * bLen * 0.62
        );
        parts.push(
          createOrganicBranchTube(
            [bMid, twigMid, twigTip],
            4,
            4,
            (t) => THREE.MathUtils.lerp(bRad * 0.42, 0.015, t),
            1.2,
            { capEnd: true, tipPinch: 0.015 }
          )
        );

        addCanopyCloud(bEnd, 2.05, 4, 3.05);
        addCanopyCloud(twigTip, 1.65, 3, 2.65);
      }

      const stemTop = sPts[sPts.length - 1];
      addCanopyCloud(new THREE.Vector3(stemTop.x, stemTop.y + 1.2, stemTop.z), 2.1, 4, 3.1);
    }

    addCanopyCloud(new THREE.Vector3(crownAnchor.x, crownAnchor.y + 2.0, crownAnchor.z), 2.5, 5, 3.3);
    canopyY = trunkHeight + 1.6;
    canopyRadius = 4.9;
  } else if (visualKind === 'maple') {
    baseRadius = 0.54;
    trunkHeight = 7.8;

    const bendX = rng.range(-0.42, 0.42) + (variant === 0 ? 0.18 : -0.22);
    const bendZ = rng.range(-0.42, 0.42);
    const trunkPts: THREE.Vector3[] = [];
    for (let s = 0; s <= 5; s++) {
      const t = s / 5;
      const arc = Math.sin(t * Math.PI * 0.95);
      trunkPts.push(
        new THREE.Vector3(bendX * arc, THREE.MathUtils.lerp(-0.52, trunkHeight * 0.84, t), bendZ * arc)
      );
    }
    const trunkCurve = new THREE.CatmullRomCurve3(trunkPts);

    parts.push(
      createOrganicBranchTube(
        trunkPts,
        14,
        10,
        (t, theta) => {
          const taper = THREE.MathUtils.lerp(baseRadius * 1.18, baseRadius * 0.46, Math.pow(Math.max(0, t), 0.78));
          const rootFlare = Math.pow(Math.max(0, 1 - t * 2.8), 2.0) * baseRadius * 0.36;
          const forkSwell = Math.exp(-Math.pow((t - 0.88) / 0.14, 2)) * baseRadius * 0.14;
          const flute = 1.0 + 0.055 * Math.sin(theta * 5 + t * 2.5);
          return (taper + rootFlare + forkSwell) * flute;
        },
        3.2,
        { capEnd: true, tipPinch: 0.06 }
      )
    );

    // 5 sweeping maple root flares
    for (let r = 0; r < 5; r++) {
      const ang = (r / 5) * Math.PI * 2 + rng.range(-0.22, 0.22);
      const rLen = baseRadius * 2.45 * rng.range(0.9, 1.15);
      const rStart = new THREE.Vector3(Math.cos(ang) * baseRadius * 0.38, baseRadius * 1.28, Math.sin(ang) * baseRadius * 0.38);
      const rMid = new THREE.Vector3(Math.cos(ang) * rLen * 0.56, baseRadius * 0.34, Math.sin(ang) * rLen * 0.56);
      const rEnd = new THREE.Vector3(Math.cos(ang + rng.range(-0.15, 0.15)) * rLen, -0.68, Math.sin(ang + rng.range(-0.15, 0.15)) * rLen);
      parts.push(
        createOrganicBranchTube(
          [rStart, rMid, rEnd],
          6,
          6,
          (t) => THREE.MathUtils.lerp(baseRadius * 0.52, baseRadius * 0.14, t),
          1.8,
          { capEnd: true }
        )
      );
    }

    // Small weathered lower stub
    const stubAng = rng.range(0, Math.PI * 2);
    const stubOrigin = trunkCurve.getPointAt(0.44);
    parts.push(
      createKnotOrStubGeometry(
        stubOrigin,
        new THREE.Vector3(Math.cos(stubAng), 0.35, Math.sin(stubAng)),
        baseRadius * 1.2,
        baseRadius * 0.22,
        false,
        rng
      )
    );

    // Sculpted sweeping vase/crown primary limbs + bifurcating secondary limbs
    const limbCount = 5;
    for (let b = 0; b < limbCount; b++) {
      const ang = (b / limbCount) * Math.PI * 2 + variant * 0.4 + rng.range(-0.24, 0.24);
      const startPt = trunkCurve.getPointAt(THREE.MathUtils.lerp(0.68, 0.96, b / limbCount));
      const bLen = 4.9 * rng.range(0.88, 1.15);
      // Vase-like upward curve fanning smoothly outward
      const p1 = new THREE.Vector3(
        startPt.x + Math.cos(ang) * bLen * 0.28,
        startPt.y + bLen * 0.42,
        startPt.z + Math.sin(ang) * bLen * 0.28
      );
      const p2 = new THREE.Vector3(
        startPt.x + Math.cos(ang) * bLen * 0.66,
        startPt.y + bLen * 0.62,
        startPt.z + Math.sin(ang) * bLen * 0.66
      );
      const end = new THREE.Vector3(
        startPt.x + Math.cos(ang + rng.range(-0.18, 0.18)) * bLen,
        startPt.y + bLen * 0.54,
        startPt.z + Math.sin(ang + rng.range(-0.18, 0.18)) * bLen
      );
      const bRad = baseRadius * 0.45;
      parts.push(
        createOrganicBranchTube(
          [startPt, p1, p2, end],
          7,
          6,
          (t) => THREE.MathUtils.lerp(bRad, bRad * 0.15, Math.pow(Math.max(0, t), 0.78)),
          2.0,
          { capEnd: true, tipPinch: 0.02 }
        )
      );

      // Forking secondary spreading branch
      const forkAng = ang + (b % 2 === 0 ? 0.62 : -0.62);
      const forkMid = new THREE.Vector3(
        p1.x + Math.cos(forkAng) * bLen * 0.34,
        p1.y + bLen * 0.24,
        p1.z + Math.sin(forkAng) * bLen * 0.34
      );
      const forkEnd = new THREE.Vector3(
        p1.x + Math.cos(forkAng) * bLen * 0.64,
        p1.y + bLen * 0.28,
        p1.z + Math.sin(forkAng) * bLen * 0.64
      );
      parts.push(
        createOrganicBranchTube(
          [p1, forkMid, forkEnd],
          5,
          5,
          (t) => THREE.MathUtils.lerp(bRad * 0.56, bRad * 0.13, t),
          1.5,
          { capEnd: true }
        )
      );

      addCanopyCloud(end, 2.65, 5, 3.65, 0.68);
      addCanopyCloud(forkEnd, 2.25, 4, 3.3, 0.68);
    }

    const topCrown = trunkPts[trunkPts.length - 1];
    addCanopyCloud(new THREE.Vector3(topCrown.x, topCrown.y + 3.0, topCrown.z), 3.1, 7, 3.85, 0.7);
    canopyY = trunkHeight + 1.8;
    canopyRadius = 5.1;
  } else if (visualKind === 'pine') {
    baseRadius = 0.42;
    trunkHeight = 12.5;

    const leanX = (variant === 0 ? 0.22 : -0.18) + rng.range(-0.12, 0.12);
    const leanZ = rng.range(-0.18, 0.18);
    const trunkPts: THREE.Vector3[] = [];
    for (let s = 0; s <= 6; s++) {
      const t = s / 6;
      trunkPts.push(
        new THREE.Vector3(
          leanX * Math.pow(t, 1.3),
          THREE.MathUtils.lerp(-0.55, trunkHeight, t),
          leanZ * Math.pow(t, 1.3)
        )
      );
    }
    const trunkCurve = new THREE.CatmullRomCurve3(trunkPts);

    // Tall straight tapered conical trunk
    parts.push(
      createOrganicBranchTube(
        trunkPts,
        16,
        10,
        (t, theta) => {
          const taper = THREE.MathUtils.lerp(baseRadius * 1.15, baseRadius * 0.10, Math.pow(Math.max(0, t), 0.92));
          const flare = Math.pow(Math.max(0, 1 - t * 3.4), 2.1) * baseRadius * 0.34;
          const plates = 1.0 + 0.045 * Math.sin(theta * 6 + t * 2.2);
          return (taper + flare) * plates;
        },
        4.2,
        { capEnd: true, tipPinch: 0.14 }
      )
    );

    // 5 weathered exposed root claws arching over rocky ground before diving deep
    for (let r = 0; r < 5; r++) {
      const ang = (r / 5) * Math.PI * 2 + rng.range(-0.24, 0.24);
      const rLen = baseRadius * 2.7 * rng.range(0.9, 1.15);
      const rStart = new THREE.Vector3(Math.cos(ang) * baseRadius * 0.4, baseRadius * 1.45, Math.sin(ang) * baseRadius * 0.4);
      const rClawApex = new THREE.Vector3(Math.cos(ang) * rLen * 0.48, baseRadius * 0.72, Math.sin(ang) * rLen * 0.48);
      const rEnd = new THREE.Vector3(Math.cos(ang + rng.range(-0.12, 0.12)) * rLen, -0.78, Math.sin(ang + rng.range(-0.12, 0.12)) * rLen);
      parts.push(
        createOrganicBranchTube(
          [rStart, rClawApex, rEnd],
          6,
          5,
          (t) => THREE.MathUtils.lerp(baseRadius * 0.48, baseRadius * 0.12, t),
          1.8,
          { capEnd: true }
        )
      );
    }

    // Tiered whorled dead lower branch stubs (below living canopy)
    const deadTiers = 2;
    for (let dt = 0; dt < deadTiers; dt++) {
      const frac = THREE.MathUtils.lerp(0.16, 0.28, dt / (deadTiers - 1 || 1));
      const basePt = trunkCurve.getPointAt(frac);
      const stubCount = dt === 0 ? 3 : 4;
      for (let b = 0; b < stubCount; b++) {
        const ang = (b / stubCount) * Math.PI * 2 + dt * 0.9 + rng.range(-0.35, 0.35);
        const sLen = rng.range(0.75, 1.45);
        const mid = new THREE.Vector3(
          basePt.x + Math.cos(ang) * sLen * 0.55,
          basePt.y - sLen * 0.22,
          basePt.z + Math.sin(ang) * sLen * 0.55
        );
        const tip = new THREE.Vector3(
          basePt.x + Math.cos(ang + rng.range(-0.18, 0.18)) * sLen,
          basePt.y - sLen * 0.34,
          basePt.z + Math.sin(ang + rng.range(-0.18, 0.18)) * sLen
        );
        parts.push(
          createOrganicBranchTube(
            [basePt, mid, tip],
            4,
            5,
            (t) => THREE.MathUtils.lerp(0.12, 0.032, t),
            1.4,
            { capEnd: true, tipPinch: 0.02 }
          )
        );
      }
    }

    // Tiered swooping living whorls
    const tiers = 5;
    for (let tier = 0; tier < tiers; tier++) {
      const t = tier / (tiers - 1);
      const frac = THREE.MathUtils.lerp(0.36, 0.94, t);
      const basePt = trunkCurve.getPointAt(frac);
      const tierRad = THREE.MathUtils.lerp(3.85, 1.05, Math.pow(t, 0.85));
      const bCount = tier === tiers - 1 ? 3 : 4;

      for (let b = 0; b < bCount; b++) {
        const ang = (b / bCount) * Math.PI * 2 + tier * 0.72 + variant * 0.4;
        // Swoop gently downward then curl up at the sunlit needle tip
        const mid = new THREE.Vector3(
          basePt.x + Math.cos(ang) * tierRad * 0.56,
          basePt.y - 0.58 * (1 - t * 0.75),
          basePt.z + Math.sin(ang) * tierRad * 0.56
        );
        const tip = new THREE.Vector3(
          basePt.x + Math.cos(ang) * tierRad,
          basePt.y - 0.24 * (1 - t * 0.8),
          basePt.z + Math.sin(ang) * tierRad
        );
        parts.push(
          createOrganicBranchTube(
            [basePt, mid, tip],
            4,
            5,
            (bt) => THREE.MathUtils.lerp(0.15 * (1 - t * 0.52), 0.035, bt),
            1.6,
            { capEnd: true }
          )
        );
        addCanopyCloud(tip, 1.38 * (1 - t * 0.25), 5, 3.05 * (1 - t * 0.18));
        addCanopyCloud(mid, 1.05 * (1 - t * 0.3), 3, 2.55 * (1 - t * 0.2));
      }
    }

    const spireTip = trunkPts[trunkPts.length - 1];
    addCanopyCloud(new THREE.Vector3(spireTip.x, spireTip.y + 0.95, spireTip.z), 1.15, 5, 2.65);
    canopyY = trunkHeight * 0.65;
    canopyRadius = 4.2;
  } else if (visualKind === 'willow') {
    baseRadius = 0.62;
    trunkHeight = 7.4;
    colliderSpecies = 'oak';

    // Lean gracefully along +X so waterside orientation tilts out over the water!
    const leanX = variant === 0 ? 1.25 : 0.95;
    const leanZ = variant === 0 ? 0.22 : -0.28;
    const bolePts = [
      new THREE.Vector3(0, -0.62, 0),
      new THREE.Vector3(leanX * 0.22, 1.05, leanZ * 0.22),
      new THREE.Vector3(leanX * 0.55, 2.35, leanZ * 0.55),
      new THREE.Vector3(leanX * 0.86, 3.65, leanZ * 0.86),
    ];
    const boleCurve = new THREE.CatmullRomCurve3(bolePts);

    // Thick gnarled mossy lower bole
    parts.push(
      createOrganicBranchTube(
        bolePts,
        12,
        12,
        (t, theta) => {
          const taper = THREE.MathUtils.lerp(baseRadius * 1.24, baseRadius * 0.72, Math.pow(Math.max(0, t), 0.8));
          const flare = Math.pow(Math.max(0, 1 - t * 2.5), 2.0) * baseRadius * 0.42;
          const gnarl = 1.0 + 0.08 * Math.sin(theta * 6 + t * 4.5) + 0.04 * Math.cos(theta * 11 - t * 3.0);
          return (taper + flare) * gnarl;
        },
        3.0,
        { capEnd: true, tipPinch: 0.06 }
      )
    );

    // Exposed waterside root tendrils reaching toward the bank and dipping deep
    const rootCount = 6;
    for (let r = 0; r < rootCount; r++) {
      const ang = (r / rootCount) * Math.PI * 2 + rng.range(-0.22, 0.22);
      const waterSideBoost = Math.cos(ang) > 0 ? 1.35 : 0.95;
      const rLen = baseRadius * 2.9 * waterSideBoost * rng.range(0.9, 1.15);
      const rStart = new THREE.Vector3(Math.cos(ang) * baseRadius * 0.36, 0.88, Math.sin(ang) * baseRadius * 0.36);
      const rMid1 = new THREE.Vector3(Math.cos(ang) * rLen * 0.42, 0.30, Math.sin(ang) * rLen * 0.42);
      const rMid2 = new THREE.Vector3(
        Math.cos(ang + (r % 2 === 0 ? 0.16 : -0.16)) * rLen * 0.76,
        0.04,
        Math.sin(ang + (r % 2 === 0 ? 0.16 : -0.16)) * rLen * 0.76
      );
      const rEnd = new THREE.Vector3(
        Math.cos(ang + (r % 2 === 0 ? 0.22 : -0.22)) * rLen,
        -0.88,
        Math.sin(ang + (r % 2 === 0 ? 0.22 : -0.22)) * rLen
      );
      parts.push(
        createOrganicBranchTube(
          [rStart, rMid1, rMid2, rEnd],
          7,
          5,
          (t) => THREE.MathUtils.lerp(baseRadius * 0.44, baseRadius * 0.09, t),
          2.0,
          { capEnd: true }
        )
      );
    }

    // Hollow knot on leaning bole
    const knotOrigin = boleCurve.getPointAt(0.56);
    parts.push(
      createKnotOrStubGeometry(
        knotOrigin,
        new THREE.Vector3(-0.4, 0.35, 0.85),
        baseRadius * 1.15,
        baseRadius * 0.24,
        true,
        rng
      )
    );

    // Split crooked main leader trunks emerging from the gnarled bole
    const splitCount = variant === 0 ? 2 : 3;
    const splitOrigin = boleCurve.getPointAt(0.84);
    const crownTips: THREE.Vector3[] = [];

    for (let s = 0; s < splitCount; s++) {
      const sAng = (s / splitCount) * Math.PI * 1.5 - 0.6 + rng.range(-0.2, 0.2);
      const spread = 1.65;
      const mid = new THREE.Vector3(
        splitOrigin.x + Math.cos(sAng) * spread * 0.55 + 0.35,
        splitOrigin.y + 1.85,
        splitOrigin.z + Math.sin(sAng) * spread * 0.55
      );
      const top = new THREE.Vector3(
        splitOrigin.x + Math.cos(sAng) * spread + 0.55,
        splitOrigin.y + 3.4,
        splitOrigin.z + Math.sin(sAng) * spread
      );
      const sRad = baseRadius * (splitCount === 2 ? 0.52 : 0.44);
      parts.push(
        createOrganicBranchTube(
          [splitOrigin, mid, top],
          7,
          7,
          (t, theta) =>
            THREE.MathUtils.lerp(sRad, sRad * 0.36, t) * (1 + 0.06 * Math.sin(theta * 5 + t * 3)),
          2.2,
          { capEnd: true }
        )
      );
      crownTips.push(mid, top);
    }

    // Draping arched curved primary boughs + cascading weeping curtain foliage
    const boughCount = 6;
    for (let b = 0; b < boughCount; b++) {
      const ang = (b / boughCount) * Math.PI * 2 + rng.range(-0.22, 0.22);
      const anchor = crownTips[b % crownTips.length];
      const waterReach = Math.cos(ang) > 0 ? 1.2 : 0.92;
      const bLen = 4.6 * waterReach * rng.range(0.9, 1.12);

      // Dramatic arch UP then gracefully DOWNWARD toward water
      const p1 = new THREE.Vector3(
        anchor.x + Math.cos(ang) * bLen * 0.34,
        anchor.y + 1.55,
        anchor.z + Math.sin(ang) * bLen * 0.34
      );
      const p2 = new THREE.Vector3(
        anchor.x + Math.cos(ang) * bLen * 0.72,
        anchor.y + 1.28,
        anchor.z + Math.sin(ang) * bLen * 0.72
      );
      const p3 = new THREE.Vector3(
        anchor.x + Math.cos(ang) * bLen,
        anchor.y - 0.55,
        anchor.z + Math.sin(ang) * bLen
      );
      const bRad = baseRadius * 0.30;
      parts.push(
        createOrganicBranchTube(
          [anchor, p1, p2, p3],
          7,
          5,
          (t) => THREE.MathUtils.lerp(bRad, bRad * 0.14, Math.pow(Math.max(0, t), 0.78)),
          2.0,
          { capEnd: true }
        )
      );

      // Secondary draping weeping twig
      const wStart = p1.clone().lerp(p2, 0.65);
      const wAng = ang + (b % 2 === 0 ? 0.42 : -0.42);
      const wMid = new THREE.Vector3(
        wStart.x + Math.cos(wAng) * bLen * 0.28,
        wStart.y - 0.35,
        wStart.z + Math.sin(wAng) * bLen * 0.28
      );
      const wTip = new THREE.Vector3(
        wStart.x + Math.cos(wAng) * bLen * 0.38,
        Math.max(2.1, wStart.y - 1.95),
        wStart.z + Math.sin(wAng) * bLen * 0.38
      );
      parts.push(
        createOrganicBranchTube(
          [wStart, wMid, wTip],
          5,
          4,
          (t) => THREE.MathUtils.lerp(bRad * 0.42, 0.02, t),
          1.4,
          { capEnd: true }
        )
      );

      // Arched crown puff + vertical weeping foliage curtain strands
      addCanopyCloud(p2, 2.25, 4, 3.25);
      for (let drop = 0; drop < 3; drop++) {
        const dropY = Math.max(1.75, p3.y - drop * 0.95);
        addCanopyCloud(new THREE.Vector3(p3.x, dropY, p3.z), 1.35, 3, 2.45 - drop * 0.2, 1.15);
      }
      addCanopyCloud(wTip, 1.35, 3, 2.35, 1.15);
    }

    const highApex = crownTips[crownTips.length - 1];
    addCanopyCloud(new THREE.Vector3(highApex.x, highApex.y + 1.4, highApex.z), 2.75, 5, 3.45);
    canopyY = 7.8;
    canopyRadius = 5.8;
  } else if (visualKind === 'blossom') {
    baseRadius = 0.44;
    trunkHeight = 6.6;

    const bendX = (variant === 0 ? 0.62 : -0.58) + rng.range(-0.18, 0.18);
    const bendZ = rng.range(-0.45, 0.45);
    const trunkPts: THREE.Vector3[] = [];
    for (let s = 0; s <= 5; s++) {
      const t = s / 5;
      trunkPts.push(
        new THREE.Vector3(
          bendX * Math.sin(t * Math.PI * 0.95),
          THREE.MathUtils.lerp(-0.48, trunkHeight * 0.86, t),
          bendZ * Math.sin(t * Math.PI * 0.95)
        )
      );
    }
    const trunkCurve = new THREE.CatmullRomCurve3(trunkPts);

    parts.push(
      createOrganicBranchTube(
        trunkPts,
        14,
        10,
        (t, theta) => {
          const taper = THREE.MathUtils.lerp(baseRadius * 1.18, baseRadius * 0.44, Math.pow(Math.max(0, t), 0.78));
          const flare = Math.pow(Math.max(0, 1 - t * 2.8), 2.0) * baseRadius * 0.36;
          return (taper + flare) * (1 + 0.055 * Math.sin(theta * 5 + t * 3.2));
        },
        3.0,
        { capEnd: true, tipPinch: 0.05 }
      )
    );

    // 4-5 twisting sakura root claws
    for (let r = 0; r < 5; r++) {
      const ang = (r / 5) * Math.PI * 2 + rng.range(-0.24, 0.24);
      const rLen = baseRadius * 2.4 * rng.range(0.9, 1.15);
      const rStart = new THREE.Vector3(Math.cos(ang) * baseRadius * 0.38, baseRadius * 1.25, Math.sin(ang) * baseRadius * 0.38);
      const rMid = new THREE.Vector3(Math.cos(ang + 0.15) * rLen * 0.56, baseRadius * 0.30, Math.sin(ang + 0.15) * rLen * 0.56);
      const rEnd = new THREE.Vector3(Math.cos(ang + 0.25) * rLen, -0.65, Math.sin(ang + 0.25) * rLen);
      parts.push(
        createOrganicBranchTube(
          [rStart, rMid, rEnd],
          6,
          5,
          (t) => THREE.MathUtils.lerp(baseRadius * 0.48, baseRadius * 0.13, t),
          1.8,
          { capEnd: true }
        )
      );
    }

    parts.push(
      createKnotOrStubGeometry(
        trunkCurve.getPointAt(0.45),
        new THREE.Vector3(rng.range(-1, 1), 0.3, rng.range(-1, 1)),
        baseRadius * 1.1,
        baseRadius * 0.2,
        false,
        rng
      )
    );

    // Wide sweeping picturesque cherry limbs + crooked spur forks
    for (let b = 0; b < 5; b++) {
      const ang = (b / 5) * Math.PI * 2 + variant * 0.45 + rng.range(-0.26, 0.26);
      const startPt = trunkCurve.getPointAt(THREE.MathUtils.lerp(0.62, 0.94, b / 5));
      const bLen = 4.35 * rng.range(0.88, 1.16);
      const mid = new THREE.Vector3(
        startPt.x + Math.cos(ang) * bLen * 0.52,
        startPt.y + bLen * 0.28,
        startPt.z + Math.sin(ang) * bLen * 0.52
      );
      const end = new THREE.Vector3(
        startPt.x + Math.cos(ang + rng.range(-0.2, 0.2)) * bLen,
        startPt.y + bLen * 0.42,
        startPt.z + Math.sin(ang + rng.range(-0.2, 0.2)) * bLen
      );
      const bRad = baseRadius * 0.44;
      parts.push(
        createOrganicBranchTube(
          [startPt, mid, end],
          7,
          6,
          (t) => THREE.MathUtils.lerp(bRad, bRad * 0.16, Math.pow(Math.max(0, t), 0.8)),
          1.8,
          { capEnd: true }
        )
      );

      const forkAng = ang + (b % 2 === 0 ? 0.65 : -0.65);
      const forkEnd = new THREE.Vector3(
        mid.x + Math.cos(forkAng) * bLen * 0.52,
        mid.y + bLen * 0.30,
        mid.z + Math.sin(forkAng) * bLen * 0.52
      );
      parts.push(
        createOrganicBranchTube(
          [mid, mid.clone().lerp(forkEnd, 0.5).add(new THREE.Vector3(0, 0.18, 0)), forkEnd],
          5,
          5,
          (t) => THREE.MathUtils.lerp(bRad * 0.52, bRad * 0.12, t),
          1.4,
          { capEnd: true }
        )
      );

      addCanopyCloud(end, 2.45, 4, 3.55, 0.66);
      addCanopyCloud(forkEnd, 2.0, 3, 3.15, 0.66);
    }

    const crownTop = trunkPts[trunkPts.length - 1];
    addCanopyCloud(new THREE.Vector3(crownTop.x, crownTop.y + 2.2, crownTop.z), 2.8, 6, 3.6, 0.68);
    canopyY = trunkHeight + 1.8;
    canopyRadius = 4.9;
  } else {
    // Tall sculpted spiral Italian/Provence cypress framing Lavender hillsides
    baseRadius = 0.30;
    trunkHeight = 11.4;

    const bendX = rng.range(-0.14, 0.14);
    const bendZ = rng.range(-0.14, 0.14);
    const trunkPts: THREE.Vector3[] = [];
    for (let s = 0; s <= 5; s++) {
      const t = s / 5;
      trunkPts.push(
        new THREE.Vector3(
          bendX * Math.sin(t * Math.PI),
          THREE.MathUtils.lerp(-0.48, trunkHeight, t),
          bendZ * Math.sin(t * Math.PI)
        )
      );
    }
    const trunkCurve = new THREE.CatmullRomCurve3(trunkPts);

    parts.push(
      createOrganicBranchTube(
        trunkPts,
        14,
        8,
        (t, theta) => {
          const taper = THREE.MathUtils.lerp(baseRadius * 1.18, baseRadius * 0.12, Math.pow(Math.max(0, t), 0.85));
          const flare = Math.pow(Math.max(0, 1 - t * 3.0), 2.0) * baseRadius * 0.30;
          return (taper + flare) * (1 + 0.06 * Math.sin(theta * 5 + t * 3.0));
        },
        3.2,
        { capEnd: true, tipPinch: 0.1 }
      )
    );

    // 4 compact flared root claws
    for (let r = 0; r < 4; r++) {
      const ang = (r / 4) * Math.PI * 2 + rng.range(-0.25, 0.25);
      const rLen = baseRadius * 2.25;
      parts.push(
        createOrganicBranchTube(
          [
            new THREE.Vector3(Math.cos(ang) * baseRadius * 0.4, baseRadius * 1.2, Math.sin(ang) * baseRadius * 0.4),
            new THREE.Vector3(Math.cos(ang) * rLen * 0.56, baseRadius * 0.26, Math.sin(ang) * rLen * 0.56),
            new THREE.Vector3(Math.cos(ang) * rLen, -0.58, Math.sin(ang) * rLen),
          ],
          5,
          5,
          (t) => THREE.MathUtils.lerp(baseRadius * 0.48, baseRadius * 0.14, t),
          1.6,
          { capEnd: true }
        )
      );
    }

    // Steeply ascending hugged internal cypress boughs
    for (let b = 0; b < 6; b++) {
      const f = THREE.MathUtils.lerp(0.24, 0.78, b / 5);
      const bStart = trunkCurve.getPointAt(f);
      const ang = b * 2.2 + rng.range(-0.25, 0.25);
      const bMid = new THREE.Vector3(
        bStart.x + Math.cos(ang) * 0.45,
        bStart.y + 1.1,
        bStart.z + Math.sin(ang) * 0.45
      );
      const bEnd = new THREE.Vector3(
        bStart.x + Math.cos(ang) * 0.58,
        bStart.y + 2.15,
        bStart.z + Math.sin(ang) * 0.58
      );
      parts.push(
        createOrganicBranchTube(
          [bStart, bMid, bEnd],
          5,
          4,
          (t) => THREE.MathUtils.lerp(baseRadius * 0.34, 0.03, t),
          1.4,
          { capEnd: true }
        )
      );
    }

    const tiers = 6;
    for (let tier = 0; tier < tiers; tier++) {
      const t = tier / (tiers - 1);
      const ty = THREE.MathUtils.lerp(trunkHeight * 0.22, trunkHeight * 0.96, t);
      const tierRad = THREE.MathUtils.lerp(1.45, 0.42, Math.pow(t, 0.72));
      addCanopyCloud(
        new THREE.Vector3(bendX * 0.25, ty, bendZ * 0.25),
        tierRad,
        tier === tiers - 1 ? 3 : 4,
        THREE.MathUtils.lerp(2.65, 1.45, t)
      );
    }
    const tip = trunkPts[trunkPts.length - 1];
    addCanopyCloud(new THREE.Vector3(tip.x, trunkHeight + 0.95, tip.z), 0.65, 3, 1.75);
    canopyY = trunkHeight * 0.68;
    canopyRadius = 2.25;
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error(`Failed to merge tree geometry for ${key}`);
  }
  merged.computeVertexNormals();

  let detailGeo: THREE.BufferGeometry | null = null;
  if (birchDarkParts.length > 0) {
    detailGeo = mergeGeometries(birchDarkParts, false);
    for (const dp of birchDarkParts) dp.dispose();
    if (!detailGeo) {
      throw new Error(`Failed to merge birch detail geometry for ${key}`);
    }
    detailGeo.computeVertexNormals();
  }

  return {
    key,
    visualKind,
    colliderSpecies,
    trunkGeo: merged,
    detailGeo,
    leafSpecs,
    trunkRadius: baseRadius,
    canopyY,
    canopyRadius,
  };
}

/**
 * Spatially sectorized (4x4 = 16 frustum-culled cells) procedural woodland spanning the 1.2km valley
 * across 7 TreeSpecies + waterside Weeping Willows, plus mountain impostor horizon ring.
 */
export class ForestTrees {
  public readonly group = new THREE.Group();
  public readonly colliders: TreeCollider[] = [];
  private readonly bag = new DisposableBag();
  private readonly foliageMat: THREE.ShaderMaterial;
  private readonly handles = new Map<number, TreeInstanceHandle>();
  private readonly canopyLodSectors: Array<{
    mesh: THREE.InstancedMesh;
    cx: number;
    cz: number;
    radius: number;
    geoHigh: THREE.BufferGeometry;
    geoLow: THREE.BufferGeometry;
    isLow: boolean;
  }> = [];

  constructor(scene: THREE.Scene, shared: SharedPainterlyUniforms, brushes: BrushTextureSet) {
    const rng = new SeededRandom(55123);

    const birchLenticelMap = this.bag.add(createBirchBarkDataTexture());

    const protoKeys: PrototypeKey[] = [
      'pine_0',
      'pine_1',
      'oak_0',
      'oak_1',
      'birch_0',
      'birch_1',
      'blossom_0',
      'blossom_1',
      'ancient_0',
      'ancient_1',
      'maple_0',
      'maple_1',
      'cypress_0',
      'willow_0',
      'willow_1',
    ];

    const prototypes: Record<PrototypeKey, TreePrototype> = {
      pine_0: createTreePrototype('pine_0', 'pine', 0, 1101),
      pine_1: createTreePrototype('pine_1', 'pine', 1, 1109),
      oak_0: createTreePrototype('oak_0', 'oak', 0, 2202),
      oak_1: createTreePrototype('oak_1', 'oak', 1, 2213),
      birch_0: createTreePrototype('birch_0', 'birch', 0, 3303),
      birch_1: createTreePrototype('birch_1', 'birch', 1, 3319),
      blossom_0: createTreePrototype('blossom_0', 'blossom', 0, 4404),
      blossom_1: createTreePrototype('blossom_1', 'blossom', 1, 4421),
      ancient_0: createTreePrototype('ancient_0', 'ancient', 0, 5505),
      ancient_1: createTreePrototype('ancient_1', 'ancient', 1, 5527),
      maple_0: createTreePrototype('maple_0', 'maple', 0, 6606),
      maple_1: createTreePrototype('maple_1', 'maple', 1, 6631),
      cypress_0: createTreePrototype('cypress_0', 'cypress', 0, 7707),
      willow_0: createTreePrototype('willow_0', 'willow', 0, 8808),
      willow_1: createTreePrototype('willow_1', 'willow', 1, 8823),
    };

    const barkMats: Record<VisualTreeKind, THREE.ShaderMaterial> = {
      pine: createPainterlySurfaceMaterial(shared, {
        baseColor: 0x623f2b,
        accentColor: 0x392319,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.44,
        rimStrength: 0.28,
        swayAmount: 0.14,
      }),
      oak: createPainterlySurfaceMaterial(shared, {
        baseColor: 0x6b4e36,
        accentColor: 0x433827,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.38,
        rimStrength: 0.28,
        swayAmount: 0.14,
      }),
      birch: createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf2ede0,
        accentColor: 0x26201f,
        brushMap: birchLenticelMap,
        brushScale: 0.56,
        strokeContrast: 0.94,
        rimStrength: 0.34,
        swayAmount: 0.18,
      }),
      blossom: createPainterlySurfaceMaterial(shared, {
        baseColor: 0x5f3c44,
        accentColor: 0x36212e,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.45,
        rimStrength: 0.32,
        swayAmount: 0.16,
      }),
      ancient: createPainterlySurfaceMaterial(shared, {
        baseColor: 0x604e42,
        accentColor: 0x3b6844,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.30,
        rimStrength: 0.30,
        swayAmount: 0.10,
      }),
      maple: createPainterlySurfaceMaterial(shared, {
        baseColor: 0x6a3d2f,
        accentColor: 0x42251d,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.40,
        rimStrength: 0.28,
        swayAmount: 0.14,
      }),
      cypress: createPainterlySurfaceMaterial(shared, {
        baseColor: 0x604b3e,
        accentColor: 0x3c2f29,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.46,
        rimStrength: 0.24,
        swayAmount: 0.20,
      }),
      willow: createPainterlySurfaceMaterial(shared, {
        baseColor: 0x5c513e,
        accentColor: 0x395136,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.38,
        rimStrength: 0.30,
        swayAmount: 0.15,
      }),
    };

    const birchDarkMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x2f2827,
        accentColor: 0x171314,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.65,
        rimStrength: 0.22,
        swayAmount: 0.18,
      })
    );

    for (const k of protoKeys) {
      const p = prototypes[k];
      this.bag.add(p.trunkGeo);
      if (p.detailGeo) this.bag.add(p.detailGeo);
    }
    for (const mat of Object.values(barkMats)) {
      this.bag.add(mat);
    }

    this.foliageMat = createFoliageMaterial(shared, brushes.leafClusterMap, this.bag);

    const SECTOR_GRID = 4;
    const SECTOR_COUNT = SECTOR_GRID * SECTOR_GRID;
    const createEmptySectorRecord = (): Record<PrototypeKey, TreePlacement[]> => ({
      pine_0: [],
      pine_1: [],
      oak_0: [],
      oak_1: [],
      birch_0: [],
      birch_1: [],
      blossom_0: [],
      blossom_1: [],
      ancient_0: [],
      ancient_1: [],
      maple_0: [],
      maple_1: [],
      cypress_0: [],
      willow_0: [],
      willow_1: [],
    });
    const quadrantPlacements = Array.from({ length: SECTOR_COUNT }, createEmptySectorRecord);
    const placedPoints: Array<{ x: number; z: number }> = [];
    let nextId = 1;

    const bridgeCx = getStreamCenterX(BRIDGE_Z);
    const stepCx = getStreamCenterX(STEPPING_STONE_Z);

    const isClearOfStructures = (x: number, z: number): boolean => {
      if (Math.hypot(x, z - 28) < 13.5) return false;
      if (Math.abs(x) < 6.5 && z > -14 && z < 28) return false;
      if (Math.hypot(x - bridgeCx, z - BRIDGE_Z) < 10.5) return false;
      if (Math.hypot(x - stepCx, z - STEPPING_STONE_Z) < 7.5) return false;
      if (Math.abs(z - PIER_Z) < 8.5 && x >= PIER_X_START - 8 && x <= 252) return false;

      for (const lm of WORLD_LANDMARKS) {
        if (Math.hypot(x - lm.x, z - lm.z) < lm.radius + 3.6) {
          return false;
        }
      }
      for (const st of VILLAGE_STRUCTURE_SITES) {
        if (Math.hypot(x - st.x, z - st.z) < st.treeClearRadius) {
          return false;
        }
      }
      return true;
    };

    const isSpacedEnough = (x: number, z: number, minSpacing: number): boolean => {
      const minSpacingSq = minSpacing * minSpacing;
      for (let j = placedPoints.length - 1; j >= 0; j--) {
        const dx = x - placedPoints[j].x;
        const dz = z - placedPoints[j].z;
        if (dx * dx + dz * dz < minSpacingSq) return false;
      }
      return true;
    };

    const registerPlacement = (key: PrototypeKey, x: number, y: number, z: number, rotY: number, scale: number) => {
      const proto = prototypes[key];
      const sx = Math.min(SECTOR_GRID - 1, Math.max(0, Math.floor(((x + WORLD_HALF) / (WORLD_HALF * 2)) * SECTOR_GRID)));
      const sz = Math.min(SECTOR_GRID - 1, Math.max(0, Math.floor(((z + WORLD_HALF) / (WORLD_HALF * 2)) * SECTOR_GRID)));
      const q = sz * SECTOR_GRID + sx;
      const id = nextId++;

      quadrantPlacements[q][key].push({ id, x, y, z, rotY, scale });
      placedPoints.push({ x, z });

      this.colliders.push({
        id,
        x,
        y,
        z,
        radius: proto.trunkRadius * scale * 0.95,
        canopyY: y + proto.canopyY * scale,
        canopyRadius: proto.canopyRadius * scale,
        species: proto.colliderSpecies,
        shakeCooldown: 0,
        hp: 3,
        felled: false,
      });
    };

    const orientationTowardWater = (x: number, z: number): number => {
      const dLake = Math.hypot(x - LAKE_CENTER_X, z - LAKE_CENTER_Z);
      const dPond = Math.hypot(x - 40, z - -18);
      let wx: number;
      let wz: number;
      if (dPond < 28) {
        wx = 40 - x;
        wz = -18 - z;
      } else if (dLake < 72) {
        wx = LAKE_CENTER_X - x;
        wz = LAKE_CENTER_Z - z;
      } else {
        wx = getStreamCenterX(z) - x;
        wz = 0;
      }
      return Math.atan2(-wz, wx) + rng.range(-0.52, 0.52);
    };

    // Pass 1: Scenic waterside Weeping Willows along creek banks, Whispering Pond & Mirror Lake shore
    let willowCount = 0;
    for (let attempt = 0; attempt < 320 && willowCount < 26; attempt++) {
      let x = 0;
      let z = 0;
      if (attempt < 150) {
        z = rng.range(-22, 265);
        const side = attempt % 2 === 0 ? 1 : -1;
        x = getStreamCenterX(z) + side * rng.range(7.2, 13.5);
      } else if (attempt < 290) {
        const ang = rng.range(0, Math.PI * 2);
        const rad = rng.range(43, 63);
        x = LAKE_CENTER_X + Math.cos(ang) * rad;
        z = LAKE_CENTER_Z + Math.sin(ang) * rad;
      } else {
        const ang = rng.range(0, Math.PI * 2);
        const rad = rng.range(19.6, 25.5);
        x = 40 + Math.cos(ang) * rad;
        z = -18 + Math.sin(ang) * rad;
      }

      if (Math.hypot(x, z) > PLAYABLE_RADIUS - 18) continue;
      if (Math.hypot(x - 256, z - 145) < 25) continue;
      if (!isClearOfStructures(x, z)) continue;

      const sample = sampleTerrain(x, z);
      if (sample.height < WATER_LEVEL + 0.42 || sample.height > WATER_LEVEL + 2.25) continue;
      if (sample.pathMask > 0.24 || sample.streamMask > 0.32 || sample.rockiness > 0.62) continue;
      if (sample.biome.dominant === 'highland') continue;
      if (!isSpacedEnough(x, z, 8.6)) continue;

      const key: PrototypeKey = rng.next() < 0.5 ? 'willow_0' : 'willow_1';
      registerPlacement(key, x, sample.height, z, orientationTowardWater(x, z), rng.range(0.88, 1.24));
      willowCount++;
    }

    // Pass 2: Open sunlit storybook forest across all 7 biomes in 16 frustum-culled sectors (980 total trees)
    for (let attempt = 0; attempt < 8500 && placedPoints.length < 980; attempt++) {
      const ang = rng.range(0, Math.PI * 2);
      const innerBias = attempt < 1300;
      const maxR = innerBias ? 190 : PLAYABLE_RADIUS - 16;
      const dist = Math.sqrt(rng.next()) * maxR;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;

      if (!isClearOfStructures(x, z)) continue;

      const sample = sampleTerrain(x, z);
      if (sample.height < WATER_LEVEL + 0.45) continue;
      if (sample.pathMask > 0.28) continue;
      if (sample.streamMask > 0.34) continue;
      if (sample.rockiness > 0.68) continue;

      const dom = sample.biome.dominant;
      const isDenseWood = dom === 'emerald' || dom === 'autumn' || dom === 'mystical' || dom === 'sakura';
      const minSpacing = dom === 'highland' && sample.height > 13.5 ? 10.4 : isDenseWood ? 6.6 : 8.2;
      if (!isSpacedEnough(x, z, minSpacing)) continue;

      const nearWater =
        sample.streamMask > 0.015 &&
        sample.height < WATER_LEVEL + 2.05 &&
        dom !== 'highland' &&
        dom !== 'sakura' &&
        dom !== 'lavender' &&
        Math.hypot(x - 256, z - 145) > 25;

      let key: PrototypeKey;
      if (nearWater && rng.next() < 0.45) {
        key = rng.next() < 0.5 ? 'willow_0' : 'willow_1';
        registerPlacement(key, x, sample.height, z, orientationTowardWater(x, z), rng.range(0.86, 1.24));
        continue;
      }

      let species: TreeSpecies;
      const r = rng.next();
      if (dom === 'autumn') {
        species = r < 0.46 ? 'maple' : r < 0.78 ? 'birch' : 'oak';
      } else if (dom === 'mystical') {
        species = r < 0.44 ? 'blossom' : r < 0.78 ? 'ancient' : 'pine';
      } else if (dom === 'lavender') {
        species = r < 0.56 ? 'cypress' : r < 0.82 ? 'blossom' : 'oak';
      } else if (dom === 'sakura') {
        species = r < 0.62 ? 'blossom' : r < 0.84 ? 'maple' : 'ancient';
      } else if (dom === 'highland') {
        species = r < 0.60 ? 'pine' : r < 0.84 ? 'ancient' : 'birch';
      } else if (dom === 'emerald') {
        species = r < 0.44 ? 'pine' : r < 0.78 ? 'oak' : r < 0.92 ? 'ancient' : 'birch';
      } else {
        species = r < 0.36 ? 'oak' : r < 0.62 ? 'birch' : r < 0.82 ? 'blossom' : 'pine';
      }

      if (species === 'cypress') {
        key = 'cypress_0';
      } else {
        const v = rng.next() < 0.5 ? '0' : '1';
        key = `${species}_${v}` as PrototypeKey;
      }

      registerPlacement(key, x, sample.height, z, rng.range(0, Math.PI * 2), rng.range(0.86, 1.34));
    }

    const dummy = new THREE.Object3D();
    const rotMat = new THREE.Matrix4();
    const tmpOffset = new THREE.Vector3();
    const tmpNormal = new THREE.Vector3();
    const tmpColor = new THREE.Color();

    // Build per-sector instanced trunk + detail + canopy meshes for smooth 16-cell frustum culling
    for (let q = 0; q < SECTOR_COUNT; q++) {
      const qRec = quadrantPlacements[q];
      let qLeafTotal = 0;
      const sectorLeafPending: Array<{ treeId: number; leafStart: number; leafCount: number }> = [];

      for (const key of protoKeys) {
        const list = qRec[key];
        if (list.length === 0) continue;
        const proto = prototypes[key];
        const barkMat = barkMats[proto.visualKind];
        const trunkInst = this.bag.add(
          new THREE.InstancedMesh(proto.trunkGeo, barkMat, list.length)
        );
        trunkInst.castShadow = true;
        trunkInst.receiveShadow = true;

        const detailInst = proto.detailGeo
          ? this.bag.add(new THREE.InstancedMesh(proto.detailGeo, birchDarkMat, list.length))
          : null;
        if (detailInst) {
          detailInst.castShadow = false;
          detailInst.receiveShadow = true;
        }

        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          dummy.position.set(p.x, p.y, p.z);
          dummy.rotation.set(0, p.rotY, 0);
          dummy.scale.setScalar(p.scale);
          dummy.updateMatrix();
          trunkInst.setMatrixAt(i, dummy.matrix);
          if (detailInst) detailInst.setMatrixAt(i, dummy.matrix);

          this.handles.set(p.id, {
            trunkInst,
            trunkIdx: i,
            detailInst,
            leafInst: null,
            leafStart: 0,
            leafCount: 0,
            proto,
            barkMat,
            savedTrunkMat4: null,
            savedLeafMat4s: null,
          });

          const shade = rng.range(0.90, 1.10);
          const warmth = rng.range(-0.04, 0.04);
          tmpColor.setRGB(
            THREE.MathUtils.clamp(shade + warmth, 0.78, 1.16),
            THREE.MathUtils.clamp(shade + rng.range(-0.02, 0.02), 0.78, 1.16),
            THREE.MathUtils.clamp(shade - warmth, 0.78, 1.16)
          );
          trunkInst.setColorAt(i, tmpColor);
        }
        trunkInst.instanceMatrix.needsUpdate = true;
        if (trunkInst.instanceColor) trunkInst.instanceColor.needsUpdate = true;
        trunkInst.computeBoundingSphere();
        trunkInst.matrixAutoUpdate = false;
        trunkInst.updateMatrix();
        this.group.add(trunkInst);

        if (detailInst) {
          detailInst.instanceMatrix.needsUpdate = true;
          detailInst.computeBoundingSphere();
          detailInst.matrixAutoUpdate = false;
          detailInst.updateMatrix();
          this.group.add(detailInst);
        }

        qLeafTotal += list.length * proto.leafSpecs.length;
      }

      if (qLeafTotal === 0) continue;

      const cardGeo = this.bag.add(createCanopyCardGeometry(false));
      const canopyNormals = new Float32Array(qLeafTotal * 3);
      const leafDepths = new Float32Array(qLeafTotal);
      const phases = new Float32Array(qLeafTotal);
      const leafInst = this.bag.add(new THREE.InstancedMesh(cardGeo, this.foliageMat, qLeafTotal));

      let idx = 0;
      for (const key of protoKeys) {
        const list = qRec[key];
        const proto = prototypes[key];
        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          const leafStart = idx;
          rotMat.makeRotationY(p.rotY);
          const treeHue = rng.range(-0.025, 0.025);
          const treeLight = rng.range(-0.04, 0.05);

          for (let k = 0; k < proto.leafSpecs.length; k++) {
            const spec = proto.leafSpecs[k];
            tmpOffset.copy(spec.offset).multiplyScalar(p.scale).applyMatrix4(rotMat);
            tmpNormal.copy(spec.normal).applyMatrix4(rotMat).normalize();

            dummy.position.set(p.x + tmpOffset.x, p.y + tmpOffset.y, p.z + tmpOffset.z);
            dummy.rotation.set(rng.range(-0.35, 0.35), rng.range(0, Math.PI * 2), rng.range(-0.35, 0.35));
            dummy.scale.setScalar(spec.scale * p.scale);
            dummy.updateMatrix();
            leafInst.setMatrixAt(idx, dummy.matrix);

            tmpColor.copy(spec.tint).offsetHSL(treeHue, 0, treeLight);
            leafInst.setColorAt(idx, tmpColor);

            canopyNormals[idx * 3] = tmpNormal.x;
            canopyNormals[idx * 3 + 1] = tmpNormal.y;
            canopyNormals[idx * 3 + 2] = tmpNormal.z;
            leafDepths[idx] = spec.depth;
            phases[idx] = rng.next();
            idx++;
          }
          sectorLeafPending.push({ treeId: p.id, leafStart, leafCount: proto.leafSpecs.length });
        }
      }

      for (const item of sectorLeafPending) {
        const h = this.handles.get(item.treeId);
        if (h) {
          h.leafInst = leafInst;
          h.leafStart = item.leafStart;
          h.leafCount = item.leafCount;
        }
      }

      cardGeo.setAttribute('aCanopyNormal', new THREE.InstancedBufferAttribute(canopyNormals, 3));
      cardGeo.setAttribute('aLeafDepth', new THREE.InstancedBufferAttribute(leafDepths, 1));
      cardGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
      leafInst.instanceMatrix.needsUpdate = true;
      if (leafInst.instanceColor) leafInst.instanceColor.needsUpdate = true;
      leafInst.computeBoundingSphere();
      leafInst.matrixAutoUpdate = false;
      leafInst.updateMatrix();
      this.group.add(leafInst);

      if (PERF_FLAGS.opt_meshopt_foliage_lods && leafInst.boundingSphere) {
        const lowGeo = this.bag.add(createCanopyCardGeometry(true));
        lowGeo.setAttribute('aCanopyNormal', cardGeo.attributes.aCanopyNormal);
        lowGeo.setAttribute('aLeafDepth', cardGeo.attributes.aLeafDepth);
        lowGeo.setAttribute('aPhase', cardGeo.attributes.aPhase);
        this.canopyLodSectors.push({
          mesh: leafInst,
          cx: leafInst.boundingSphere.center.x,
          cz: leafInst.boundingSphere.center.z,
          radius: leafInst.boundingSphere.radius,
          geoHigh: cardGeo,
          geoLow: lowGeo,
          isLow: false,
        });
      }
    }

    this.buildDistantImpostorRing(rng);
    this.group.matrixAutoUpdate = false;
    this.group.updateMatrix();
    scene.add(this.group);
  }

  private buildDistantImpostorRing(rng: SeededRandom): void {
    const wedges = 8;
    const totalCount = 450;
    const perWedge = Math.ceil(totalCount / wedges);
    const geo = new THREE.PlaneGeometry(16, 20);
    geo.translate(0, 9.0, 0);
    const cross = geo.clone();
    cross.rotateY(Math.PI * 0.5);
    const baseMerged = this.bag.add(mergeGeometries([geo, cross], false)!);
    geo.dispose();
    cross.dispose();

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    const palette = [0x265c45, 0x3b7849, 0xb8742c, 0x6f5599, 0xd4769c, 0x2c6352];

    for (let w = 0; w < wedges; w++) {
      const startIdx = w * perWedge;
      const wCount = Math.min(perWedge, totalCount - startIdx);
      if (wCount <= 0) continue;

      const wedgeGeo = this.bag.add(baseMerged.clone());
      const canopyNormals = new Float32Array(wCount * 3);
      const leafDepths = new Float32Array(wCount);
      const phases = new Float32Array(wCount);

      const impInst = this.bag.add(new THREE.InstancedMesh(wedgeGeo, this.foliageMat, wCount));
      impInst.frustumCulled = true;
      impInst.matrixAutoUpdate = false;

      for (let j = 0; j < wCount; j++) {
        const i = startIdx + j;
        const ang = (i / totalCount) * Math.PI * 2 + rng.range(-0.04, 0.04);
        const dist = rng.range(PLAYABLE_RADIUS - 32, WORLD_HALF - 16);
        const x = Math.cos(ang) * dist;
        const z = Math.sin(ang) * dist;
        const sample = sampleTerrain(x, z);

        dummy.position.set(x, sample.height - 1.0, z);
        dummy.rotation.set(0, rng.range(0, Math.PI * 2), 0);
        dummy.scale.set(rng.range(1.0, 1.95), rng.range(1.1, 2.0), rng.range(1.0, 1.95));
        dummy.updateMatrix();
        impInst.setMatrixAt(j, dummy.matrix);

        col.setHex(rng.pick(palette)).offsetHSL(rng.range(-0.03, 0.03), 0, rng.range(-0.05, 0.05));
        impInst.setColorAt(j, col);

        canopyNormals[j * 3] = 0;
        canopyNormals[j * 3 + 1] = 0.85;
        canopyNormals[j * 3 + 2] = 0.52;
        leafDepths[j] = 0.65;
        phases[j] = rng.next();
      }

      wedgeGeo.setAttribute('aCanopyNormal', new THREE.InstancedBufferAttribute(canopyNormals, 3));
      wedgeGeo.setAttribute('aLeafDepth', new THREE.InstancedBufferAttribute(leafDepths, 1));
      wedgeGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
      impInst.instanceMatrix.needsUpdate = true;
      if (impInst.instanceColor) impInst.instanceColor.needsUpdate = true;
      impInst.computeBoundingSphere();
      impInst.updateMatrix();
      this.group.add(impInst);
    }
  }

  public hideTreeInstance(treeId: number): { trunkGeo: THREE.BufferGeometry; barkMat: THREE.Material; trunkMatrix: THREE.Matrix4 } | null {
    const h = this.handles.get(treeId);
    if (!h) return null;
    if (!h.savedTrunkMat4) {
      h.savedTrunkMat4 = new THREE.Matrix4();
      h.trunkInst.getMatrixAt(h.trunkIdx, h.savedTrunkMat4);
    }
    h.trunkInst.setMatrixAt(h.trunkIdx, _zeroTreeMatrix);
    h.trunkInst.instanceMatrix.needsUpdate = true;

    if (h.detailInst) {
      h.detailInst.setMatrixAt(h.trunkIdx, _zeroTreeMatrix);
      h.detailInst.instanceMatrix.needsUpdate = true;
    }

    if (h.leafInst && h.leafCount > 0) {
      if (!h.savedLeafMat4s) {
        h.savedLeafMat4s = [];
        for (let i = 0; i < h.leafCount; i++) {
          const m = new THREE.Matrix4();
          h.leafInst.getMatrixAt(h.leafStart + i, m);
          h.savedLeafMat4s.push(m);
        }
      }
      for (let i = 0; i < h.leafCount; i++) {
        h.leafInst.setMatrixAt(h.leafStart + i, _zeroTreeMatrix);
      }
      h.leafInst.instanceMatrix.needsUpdate = true;
    }

    return {
      trunkGeo: h.proto.trunkGeo,
      barkMat: h.barkMat,
      trunkMatrix: h.savedTrunkMat4.clone(),
    };
  }

  public restoreTreeInstance(treeId: number): void {
    const h = this.handles.get(treeId);
    if (!h || !h.savedTrunkMat4) return;
    h.trunkInst.setMatrixAt(h.trunkIdx, h.savedTrunkMat4);
    h.trunkInst.instanceMatrix.needsUpdate = true;
    if (h.detailInst) {
      h.detailInst.setMatrixAt(h.trunkIdx, h.savedTrunkMat4);
      h.detailInst.instanceMatrix.needsUpdate = true;
    }
    if (h.leafInst && h.savedLeafMat4s) {
      for (let i = 0; i < h.savedLeafMat4s.length; i++) {
        h.leafInst.setMatrixAt(h.leafStart + i, h.savedLeafMat4s[i]);
      }
      h.leafInst.instanceMatrix.needsUpdate = true;
    }
  }

  public updateLOD(cameraPos: THREE.Vector3): void {
    const lodMinEdgeDist = 140;
    for (let i = 0; i < this.canopyLodSectors.length; i++) {
      const s = this.canopyLodSectors[i];
      const dx = s.cx - cameraPos.x;
      const dz = s.cz - cameraPos.z;
      const edgeDist = Math.hypot(dx, dz) - s.radius;
      const useLow = edgeDist > lodMinEdgeDist;
      if (useLow !== s.isLow) {
        s.isLow = useLow;
        s.mesh.geometry = useLow ? s.geoLow : s.geoHigh;
      }
    }
  }

  public dispose(): void {
    this.bag.dispose();
  }
}
