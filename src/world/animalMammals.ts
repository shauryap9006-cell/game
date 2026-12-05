import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createPleatedLatheGeometry, createTaperedTubeGeometry } from './sharedMesh';

export interface MammalBuildPalette {
  furMat: THREE.Material;
  creamMat: THREE.Material;
  darkMat: THREE.Material; // hooves, dark paw socks, sheep face, fox/deer nose
  earInnerMat: THREE.Material; // pink/peach inner ears & rabbit nose
  antlerMat: THREE.Material; // deer antlers & ram spiral horns
  eyeMat: THREE.Material;
  catchlightMat: THREE.Material;
}

export type AddAnimalMeshFn = (
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  pos: [number, number, number],
  rot?: [number, number, number],
  scale?: [number, number, number],
  outline?: boolean
) => THREE.Mesh;

export interface BuiltMammalRig {
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  earL?: THREE.Object3D;
  earR?: THREE.Object3D;
  tail?: THREE.Object3D;
  legs?: THREE.Object3D[]; // length 4 [FL, FR, BL, BR]
}

export interface MammalGeoCache {
  rabbit: Record<string, THREE.BufferGeometry>;
  fox: Record<string, THREE.BufferGeometry>;
  deer: Record<string, THREE.BufferGeometry>;
  sheep: Record<string, THREE.BufferGeometry>;
}

interface DisposableBagLike {
  add<T extends { dispose(): void }>(item: T): T;
}

interface LoftSpec {
  points: THREE.Vector3[];
  tubularSegments: number;
  radialSegments: number;
  /** Lateral half-width (along X when planarYZ=true). */
  rxFn: (t: number, theta: number) => number;
  /** Dorsal/ventral half-height (along local dorsal axis). Defaults to rxFn. */
  ryFn?: (t: number, theta: number) => number;
  uvVRepeat?: number;
  capStart?: number;
  capEnd?: number;
  /** Keeps lateral axis locked to +X for curves in the YZ symmetry plane. */
  planarYZ?: boolean;
}

function sinCrownBoost(theta: number, amount: number): number {
  const s = Math.sin(theta);
  return s > 0 ? 1 + s * amount : 1 - Math.abs(s) * (amount * 0.4);
}

/**
 * Averages vertex normals across coincident 3D positions so UV seams, cap poles,
 * and merged lobes extrude cleanly under BackSide ink outlines without cracks.
 */
function smoothSharedNormals(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  geo.computeVertexNormals();
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const buckets = new Map<string, [number, number, number]>();

  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * 1e4)}_${Math.round(pos.getY(i) * 1e4)}_${Math.round(pos.getZ(i) * 1e4)}`;
    const acc = buckets.get(key);
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    if (acc) {
      acc[0] += nx;
      acc[1] += ny;
      acc[2] += nz;
    } else {
      buckets.set(key, [nx, ny, nz]);
    }
  }

  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * 1e4)}_${Math.round(pos.getY(i) * 1e4)}_${Math.round(pos.getZ(i) * 1e4)}`;
    const acc = buckets.get(key)!;
    const len = Math.hypot(acc[0], acc[1], acc[2]);
    if (len > 1e-6) {
      norm.setXYZ(i, acc[0] / len, acc[1] / len, acc[2] / len);
    } else {
      norm.setXYZ(i, 0, 1, 0);
    }
  }
  norm.needsUpdate = true;
  return geo;
}

/**
 * Merges multiple BufferGeometries after normalizing attributes so BufferGeometryUtils
 * always succeeds cleanly and shares smooth normals across welded boundaries.
 */
function mergeCleanGeometries(geos: THREE.BufferGeometry[], weldNormals = true): THREE.BufferGeometry {
  const normalized = geos.map((g) => {
    const nonIdx = g.index ? g.toNonIndexed() : g.clone();
    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
    if (!nonIdx.attributes.uv) {
      const count = nonIdx.attributes.position.count;
      nonIdx.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    return nonIdx;
  });
  const merged = mergeGeometries(normalized, false);
  for (const n of normalized) n.dispose();
  for (const g of geos) g.dispose();
  if (!merged) {
    throw new Error('mergeCleanGeometries failed to merge geometries');
  }
  return weldNormals ? smoothSharedNormals(merged) : merged;
}

/**
 * Watertight sculpted anatomical loft along a 3D CatmullRom spline with independent
 * lateral/dorsal shaping, optional YZ symmetry locking, and rounded end-cap poles.
 */
function createSculptedLoftGeometry(spec: LoftSpec): THREE.BufferGeometry {
  const {
    points,
    tubularSegments,
    radialSegments,
    rxFn,
    ryFn = rxFn,
    uvVRepeat = 2.0,
    capStart = 0.015,
    capEnd = 0.015,
    planarYZ = true,
  } = spec;

  const curve = new THREE.CatmullRomCurve3(points);
  const ringVerts = radialSegments + 1;
  const ringCount = tubularSegments + 1;
  const hasStartCap = capStart > 0;
  const hasEndCap = capEnd > 0;
  const totalVerts = ringCount * ringVerts + (hasStartCap ? 1 : 0) + (hasEndCap ? 1 : 0);

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices: number[] = [];

  const tangentPrev = curve.getTangentAt(0).normalize();
  const upRef = Math.abs(tangentPrev.y) > 0.92 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const normal = planarYZ
    ? new THREE.Vector3(1, 0, 0)
    : new THREE.Vector3().crossVectors(upRef, tangentPrev).normalize();
  const binormal = new THREE.Vector3();
  const tangentCurr = new THREE.Vector3();
  const rotAxis = new THREE.Vector3();
  const rotQuat = new THREE.Quaternion();
  const center = new THREE.Vector3();

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    curve.getPointAt(t, center);
    curve.getTangentAt(t, tangentCurr).normalize();

    if (planarYZ) {
      normal.set(1, 0, 0);
      binormal.crossVectors(normal, tangentCurr).normalize();
    } else {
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
    }

    for (let j = 0; j <= radialSegments; j++) {
      const u = j / radialSegments;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const rx = Math.max(0.002, rxFn(t, theta));
      const ry = Math.max(0.002, ryFn(t, theta));

      const px = center.x + cosT * rx * normal.x + sinT * ry * binormal.x;
      const py = center.y + cosT * rx * normal.y + sinT * ry * binormal.y;
      const pz = center.z + cosT * rx * normal.z + sinT * ry * binormal.z;

      const vIdx = i * ringVerts + j;
      positions[vIdx * 3] = px;
      positions[vIdx * 3 + 1] = py;
      positions[vIdx * 3 + 2] = pz;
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

  let nextExtra = ringCount * ringVerts;
  if (hasStartCap) {
    const startCenter = curve.getPointAt(0);
    const startTan = curve.getTangentAt(0).normalize();
    const poleIdx = nextExtra++;
    positions[poleIdx * 3] = startCenter.x - startTan.x * capStart;
    positions[poleIdx * 3 + 1] = startCenter.y - startTan.y * capStart;
    positions[poleIdx * 3 + 2] = startCenter.z - startTan.z * capStart;
    uvs[poleIdx * 2] = 0.5;
    uvs[poleIdx * 2 + 1] = 0;
    for (let j = 0; j < radialSegments; j++) {
      indices.push(poleIdx, j, j + 1);
    }
  }

  if (hasEndCap) {
    const endCenter = curve.getPointAt(1);
    const endTan = curve.getTangentAt(1).normalize();
    const poleIdx = nextExtra++;
    positions[poleIdx * 3] = endCenter.x + endTan.x * capEnd;
    positions[poleIdx * 3 + 1] = endCenter.y + endTan.y * capEnd;
    positions[poleIdx * 3 + 2] = endCenter.z + endTan.z * capEnd;
    uvs[poleIdx * 2] = 0.5;
    uvs[poleIdx * 2 + 1] = uvVRepeat;
    const baseRing = tubularSegments * ringVerts;
    for (let j = 0; j < radialSegments; j++) {
      indices.push(poleIdx, baseRing + j + 1, baseRing + j);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return smoothSharedNormals(geo);
}

/**
 * Concave-front cupped ear blade (rabbit spoon ear, fox triangle ear, deer tulip ear, sheep drop ear).
 * Spine rises along +Y; -Z is front concave face, +Z is convex back.
 */
function createCuppedEarGeometry(
  length: number,
  maxWidth: number,
  thickness: number,
  cupDepth: number,
  tipCurveZ: number,
  widthCurve: (t: number) => number,
  yStart = 0,
  zBias = 0
): THREE.BufferGeometry {
  const segsT = 8;
  const segsR = 10;
  const ringVerts = segsR + 1;
  const positions = new Float32Array(((segsT + 1) * ringVerts + 2) * 3);
  const uvs = new Float32Array(((segsT + 1) * ringVerts + 2) * 2);
  const indices: number[] = [];

  for (let i = 0; i <= segsT; i++) {
    const t = i / segsT;
    const y = yStart + t * length;
    const normT = y / Math.max(0.01, yStart + length);
    const zCurve = Math.sin(normT * Math.PI * 0.85) * tipCurveZ + zBias;
    const halfW = Math.max(0.002, maxWidth * widthCurve(t));
    const halfThick = Math.max(0.002, thickness * (1 - t * 0.68));
    const cup = cupDepth * Math.sin(t * Math.PI);

    for (let j = 0; j <= segsR; j++) {
      const u = j / segsR;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const centerBowl = 1 - cosT * cosT;
      let zOffset = sinT * halfThick;
      if (sinT < 0) {
        zOffset += centerBowl * cup * (-sinT);
      } else {
        zOffset += centerBowl * cup * 0.35 * sinT;
      }

      const vIdx = i * ringVerts + j;
      positions[vIdx * 3] = cosT * halfW;
      positions[vIdx * 3 + 1] = y;
      positions[vIdx * 3 + 2] = zCurve + zOffset;
      uvs[vIdx * 2] = u;
      uvs[vIdx * 2 + 1] = t;
    }
  }

  for (let i = 0; i < segsT; i++) {
    for (let j = 0; j < segsR; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  const basePole = (segsT + 1) * ringVerts;
  positions[basePole * 3] = 0;
  positions[basePole * 3 + 1] = yStart - 0.004;
  positions[basePole * 3 + 2] = zBias;
  uvs[basePole * 2] = 0.5;
  uvs[basePole * 2 + 1] = 0;
  for (let j = 0; j < segsR; j++) {
    indices.push(basePole, j, j + 1);
  }

  const tipPole = basePole + 1;
  positions[tipPole * 3] = 0;
  positions[tipPole * 3 + 1] = yStart + length + 0.006;
  positions[tipPole * 3 + 2] = Math.sin(Math.PI * 0.85) * tipCurveZ + zBias;
  uvs[tipPole * 2] = 0.5;
  uvs[tipPole * 2 + 1] = 1;
  const topRing = segsT * ringVerts;
  for (let j = 0; j < segsR; j++) {
    indices.push(tipPole, topRing + j + 1, topRing + j);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return smoothSharedNormals(geo);
}

/**
 * Sculpted cloven hoof (two distinct rounded toe halves with front cleft + rear heel pad).
 * Origin at top ankle joint (y = 0), resting flat at y = -height.
 */
function createClovenHoofGeometry(width: number, height: number, depth: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const toeW = width * 0.44;

  for (const side of [-1, 1]) {
    const toe = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, -height),
        new THREE.Vector2(toeW, -height),
        new THREE.Vector2(toeW * 1.08, -height * 0.58),
        new THREE.Vector2(toeW * 0.84, -height * 0.08),
        new THREE.Vector2(0.0, 0.0),
      ],
      8
    );
    toe.scale(0.88, 1.0, (depth / Math.max(0.01, toeW * 2)) * 1.15);
    toe.translate(side * width * 0.25, 0, -depth * 0.14);
    parts.push(toe);
  }

  const heel = new THREE.SphereGeometry(width * 0.42, 8, 6);
  heel.scale(0.95, (height * 0.52) / Math.max(0.01, width * 0.42), 0.85);
  heel.translate(0, -height * 0.36, depth * 0.16);
  parts.push(heel);

  return mergeCleanGeometries(parts, true);
}

/**
 * Sculpted multi-toed rounded paw pad resting flat on y = 0 (centered horizontally).
 */
function createSculptedPawGeometry(width: number, height: number, length: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const base = new THREE.SphereGeometry(0.5, 9, 7);
  base.scale(width, height, length * 0.86);
  base.translate(0, height * 0.45, length * 0.08);
  parts.push(base);

  const toeOffsets = [-0.28, 0, 0.28];
  for (let i = 0; i < toeOffsets.length; i++) {
    const t = new THREE.SphereGeometry(0.5, 7, 6);
    const centerBoost = i === 1 ? 1.12 : 0.94;
    t.scale(width * 0.36, height * 0.72 * centerBoost, length * 0.38 * centerBoost);
    t.translate(toeOffsets[i] * width, height * 0.36, -length * (0.34 + (i === 1 ? 0.06 : 0)));
    parts.push(t);
  }
  return mergeCleanGeometries(parts, true);
}

/**
 * Continuous bumpy cloud-fleece volume displaced by deterministic spherical puff domes,
 * giving sheep a true soft billowing outline without internal Z-fighting intersections.
 */
function createCloudFleeceGeometry(
  rx: number,
  ry: number,
  rz: number,
  puffCenters: ReadonlyArray<[number, number, number, number]>,
  wSegs = 20,
  hSegs = 14
): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1.0, wSegs, hSegs);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);

    let puffBoost = 0;
    for (let k = 0; k < puffCenters.length; k++) {
      const [cx, cy, cz, strength] = puffCenters[k];
      const dot = ux * cx + uy * cy + uz * cz;
      if (dot > 0) {
        const lobe = Math.pow(dot, 3.2);
        puffBoost = Math.max(puffBoost, lobe * strength);
      }
    }
    const microCurl = Math.sin(ux * 11.0 + uz * 9.0) * Math.cos(uy * 10.0) * 0.032;
    const scale = 1.0 + puffBoost + microCurl;
    pos.setXYZ(i, ux * rx * scale, uy * ry * scale, uz * rz * scale);
  }

  return smoothSharedNormals(geo);
}

/**
 * Creates symmetric left/right eye sphere pair and outward-facing catchlight pair in one mesh each.
 */
function createEyeAndCatchlightPairs(
  eyeRadius: number,
  eyePos: [number, number, number],
  eyeScale: [number, number, number],
  catchRadius: number,
  catchOffset: [number, number, number]
): { eyePair: THREE.BufferGeometry; catchlightPair: THREE.BufferGeometry } {
  const eyes: THREE.BufferGeometry[] = [];
  const catches: THREE.BufferGeometry[] = [];

  for (const side of [-1, 1]) {
    const e = new THREE.SphereGeometry(eyeRadius, 9, 7);
    e.scale(eyeScale[0], eyeScale[1], eyeScale[2]);
    e.rotateY(side * 0.14);
    e.translate(side * eyePos[0], eyePos[1], eyePos[2]);
    eyes.push(e);

    const c = new THREE.SphereGeometry(catchRadius, 6, 5);
    c.translate(
      side * (eyePos[0] + catchOffset[0]),
      eyePos[1] + catchOffset[1],
      eyePos[2] + catchOffset[2]
    );
    catches.push(c);
  }

  return {
    eyePair: mergeCleanGeometries(eyes, false),
    catchlightPair: mergeCleanGeometries(catches, false),
  };
}

function buildRabbitGeos(): Record<string, THREE.BufferGeometry> {
  // Pear-shaped arched spine from rump (+Z) to chest (-Z) merged cleanly with haunches & legs
  const torso = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.21, 0.25),
      new THREE.Vector3(0, 0.235, 0.12),
      new THREE.Vector3(0, 0.22, -0.04),
      new THREE.Vector3(0, 0.20, -0.17),
    ],
    tubularSegments: 14,
    radialSegments: 14,
    rxFn: (t) => {
      const profile = Math.sin(Math.pow(Math.max(0, t), 0.72) * Math.PI * 0.92 + 0.14);
      const rumpBoost = 1 + 0.24 * Math.exp(-Math.pow((t - 0.24) * 3.8, 2));
      return profile * 0.168 * rumpBoost;
    },
    ryFn: (t, theta) => {
      const profile = Math.sin(Math.pow(Math.max(0, t), 0.72) * Math.PI * 0.92 + 0.14);
      const dorsalArch = Math.sin(theta) > 0 ? 1.05 : 0.88;
      return profile * 0.165 * dorsalArch;
    },
    capStart: 0.032,
    capEnd: 0.028,
  });

  const bodyParts: THREE.BufferGeometry[] = [torso];
  for (const side of [-1, 1]) {
    const haunch = createSculptedLoftGeometry({
      points: [
        new THREE.Vector3(0, 0.05, 0.03),
        new THREE.Vector3(0, 0.01, 0.0),
        new THREE.Vector3(0, -0.07, -0.04),
      ],
      tubularSegments: 7,
      radialSegments: 9,
      rxFn: (t) => Math.sin(t * Math.PI * 0.82 + 0.28) * 0.068,
      ryFn: (t) => Math.sin(t * Math.PI * 0.82 + 0.28) * 0.105,
      capStart: 0.015,
      capEnd: 0.018,
    });
    haunch.rotateZ(side * 0.08);
    haunch.rotateX(0.22);
    haunch.translate(side * 0.135, 0.14, 0.13);
    bodyParts.push(haunch);

    const hindFoot = createSculptedPawGeometry(0.078, 0.044, 0.185);
    hindFoot.rotateY(side * -0.08);
    hindFoot.translate(side * 0.135, 0.0, 0.10);
    bodyParts.push(hindFoot);

    const foreArm = createTaperedTubeGeometry(
      [new THREE.Vector3(0, 0.14, 0.02), new THREE.Vector3(0, 0.07, 0.0), new THREE.Vector3(0, 0.022, -0.015)],
      6,
      8,
      (t) => THREE.MathUtils.lerp(0.042, 0.026, t),
      1.0
    );
    foreArm.translate(side * 0.088, 0.0, -0.155);
    bodyParts.push(foreArm);

    const frontPaw = createSculptedPawGeometry(0.068, 0.042, 0.092);
    frontPaw.rotateY(side * 0.06);
    frontPaw.translate(side * 0.092, 0.0, -0.18);
    bodyParts.push(frontPaw);
  }
  const bodyFur = mergeCleanGeometries(bodyParts, false);

  const belly = createPleatedLatheGeometry(
    [
      new THREE.Vector2(0, -0.17),
      new THREE.Vector2(0.11, -0.12),
      new THREE.Vector2(0.135, 0.02),
      new THREE.Vector2(0.10, 0.14),
      new THREE.Vector2(0, 0.17),
    ],
    12
  );
  belly.rotateX(Math.PI * 0.5);
  belly.scale(0.95, 0.72, 1.0);

  // Multi-lobed cotton-puff tail
  const tailPuffA = new THREE.SphereGeometry(0.068, 9, 7);
  tailPuffA.translate(0, 0.01, 0.035);
  const tailPuffB = new THREE.SphereGeometry(0.052, 8, 6);
  tailPuffB.translate(-0.028, 0.028, 0.052);
  const tailPuffC = new THREE.SphereGeometry(0.052, 8, 6);
  tailPuffC.translate(0.028, 0.028, 0.052);
  const tail = mergeCleanGeometries([tailPuffA, tailPuffB, tailPuffC], true);

  // Sculpted rabbit cranium + plump sculpted cheeks merged cleanly
  const cranium = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, -0.04, 0.09),
      new THREE.Vector3(0, 0.01, 0.01),
      new THREE.Vector3(0, 0.01, -0.08),
      new THREE.Vector3(0, -0.018, -0.165),
    ],
    tubularSegments: 11,
    radialSegments: 12,
    rxFn: (t) => {
      const base = Math.sin(t * Math.PI * 0.86 + 0.24) * 0.132;
      const cheekSwell = Math.exp(-Math.pow((t - 0.58) * 4.5, 2)) * 0.022;
      return base + cheekSwell;
    },
    ryFn: (t, theta) => Math.sin(t * Math.PI * 0.86 + 0.24) * 0.128 * sinCrownBoost(theta, 0.14),
    capStart: 0.024,
    capEnd: 0.016,
  });
  const cheekL = new THREE.SphereGeometry(0.072, 10, 8);
  cheekL.scale(1.06, 0.88, 1.05);
  cheekL.translate(-0.072, -0.025, -0.075);
  const cheekR = new THREE.SphereGeometry(0.072, 10, 8);
  cheekR.scale(1.06, 0.88, 1.05);
  cheekR.translate(0.072, -0.025, -0.075);
  const head = mergeCleanGeometries([cranium, cheekL, cheekR], false);

  const muzzleL = new THREE.SphereGeometry(0.044, 9, 7);
  muzzleL.scale(1.12, 0.86, 0.92);
  muzzleL.translate(-0.026, -0.036, -0.148);
  const muzzleR = new THREE.SphereGeometry(0.044, 9, 7);
  muzzleR.scale(1.12, 0.86, 0.92);
  muzzleR.translate(0.026, -0.036, -0.148);
  const muzzlePair = mergeCleanGeometries([muzzleL, muzzleR], false);

  const nose = new THREE.SphereGeometry(0.024, 9, 7);
  nose.scale(1.15, 0.82, 0.85);

  const { eyePair, catchlightPair } = createEyeAndCatchlightPairs(
    0.025,
    [0.092, 0.042, -0.105],
    [0.85, 1.05, 1.05],
    0.0085,
    [0.007, 0.010, -0.016]
  );

  const earOuter = createCuppedEarGeometry(0.30, 0.052, 0.022, 0.016, 0.024, (t) =>
    Math.sin(t * Math.PI * 0.88 + 0.24)
  );
  // Concentrically aligned inner ear baked with exact local offset so rotation matches earOuter
  const earInner = createCuppedEarGeometry(
    0.24,
    0.032,
    0.008,
    0.006,
    0.020,
    (t) => Math.sin(t * Math.PI * 0.88 + 0.22),
    0.024,
    -0.010
  );

  return {
    bodyFur,
    belly,
    tail,
    head,
    muzzlePair,
    nose,
    eyePair,
    catchlightPair,
    earOuter,
    earInner,
  };
}

function buildFoxGeos(): Record<string, THREE.BufferGeometry> {
  // Athletic S-contoured woodland fox body (rump +Z -> tucked loin -> deep chest -> shoulders -Z)
  const torso = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.44, 0.37),
      new THREE.Vector3(0, 0.425, 0.14),
      new THREE.Vector3(0, 0.43, -0.13),
      new THREE.Vector3(0, 0.47, -0.34),
    ],
    tubularSegments: 16,
    radialSegments: 14,
    rxFn: (t) => {
      const haunch = Math.exp(-Math.pow((t - 0.18) * 4.4, 2)) * 0.032;
      const waist = -Math.exp(-Math.pow((t - 0.48) * 4.2, 2)) * 0.018;
      const chest = Math.exp(-Math.pow((t - 0.78) * 3.8, 2)) * 0.034;
      return Math.sin(t * Math.PI * 0.90 + 0.16) * 0.145 + haunch + waist + chest;
    },
    ryFn: (t, theta) => {
      const base = Math.sin(t * Math.PI * 0.90 + 0.16) * 0.155;
      const ribDepth = Math.sin(theta) < 0 ? Math.exp(-Math.pow((t - 0.76) * 3.4, 2)) * 0.042 : 0;
      const waistTuck = Math.sin(theta) < 0 ? -Math.exp(-Math.pow((t - 0.42) * 4.5, 2)) * 0.025 : 0;
      return base + ribDepth + waistTuck;
    },
    capStart: 0.03,
    capEnd: 0.032,
  });

  // Plush cream chest ruff
  const chestRuff = createPleatedLatheGeometry(
    [
      new THREE.Vector2(0.0, -0.18),
      new THREE.Vector2(0.115, -0.12),
      new THREE.Vector2(0.168, -0.01),
      new THREE.Vector2(0.135, 0.11),
      new THREE.Vector2(0.0, 0.16),
    ],
    14,
    0.012,
    9
  );
  chestRuff.scale(0.95, 1.0, 0.85);

  const legFrontUpper = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.02, 0.0),
      new THREE.Vector3(0, -0.10, 0.018),
      new THREE.Vector3(0, -0.20, 0.005),
    ],
    tubularSegments: 7,
    radialSegments: 9,
    rxFn: (t) => THREE.MathUtils.lerp(0.056, 0.032, Math.pow(t, 0.65)),
    ryFn: (t) => THREE.MathUtils.lerp(0.068, 0.036, Math.pow(t, 0.65)),
    capStart: 0.02,
    capEnd: 0.01,
  });

  const legHindUpper = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.02, -0.01),
      new THREE.Vector3(0, -0.10, -0.032),
      new THREE.Vector3(0, -0.20, 0.022),
    ],
    tubularSegments: 7,
    radialSegments: 9,
    rxFn: (t) => THREE.MathUtils.lerp(0.064, 0.034, Math.pow(t, 0.65)),
    ryFn: (t) => THREE.MathUtils.lerp(0.088, 0.040, Math.pow(t, 0.65)),
    capStart: 0.025,
    capEnd: 0.01,
  });

  const sockTube = createTaperedTubeGeometry(
    [new THREE.Vector3(0, -0.18, 0.01), new THREE.Vector3(0, -0.28, 0.004), new THREE.Vector3(0, -0.352, -0.008)],
    6,
    8,
    (t) => THREE.MathUtils.lerp(0.032, 0.025, t),
    1.0
  );
  const pawPad = createSculptedPawGeometry(0.056, 0.034, 0.072);
  pawPad.translate(0, -0.37, -0.022);
  const legSock = mergeCleanGeometries([sockTube, pawPad], false);

  // Seamless sculpted cranium + tapered pointed snout
  const cranium = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, -0.06, 0.11),
      new THREE.Vector3(0, 0.01, 0.02),
      new THREE.Vector3(0, 0.015, -0.09),
      new THREE.Vector3(0, -0.015, -0.18),
    ],
    tubularSegments: 11,
    radialSegments: 12,
    rxFn: (t) => Math.sin(t * Math.PI * 0.85 + 0.25) * 0.132,
    ryFn: (t, theta) => Math.sin(t * Math.PI * 0.85 + 0.25) * 0.125 * sinCrownBoost(theta, 0.12),
    capStart: 0.025,
    capEnd: 0.018,
  });
  const snout = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, -0.018, -0.13),
      new THREE.Vector3(0, -0.026, -0.23),
      new THREE.Vector3(0, -0.032, -0.32),
    ],
    tubularSegments: 8,
    radialSegments: 10,
    rxFn: (t) => THREE.MathUtils.lerp(0.072, 0.022, Math.pow(t, 0.82)),
    ryFn: (t, theta) => THREE.MathUtils.lerp(0.062, 0.020, Math.pow(t, 0.82)) * sinCrownBoost(theta, 0.15),
    capStart: 0.014,
    capEnd: 0.012,
  });
  const headFur = mergeCleanGeometries([cranium, snout], false);

  // White cheek fur ruffs + lower jaw merged into one cream face ruff geometry
  const cheekRuffR = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, -0.02, -0.09),
      new THREE.Vector3(0.082, -0.03, -0.04),
      new THREE.Vector3(0.118, -0.01, 0.045),
    ],
    tubularSegments: 8,
    radialSegments: 8,
    rxFn: (t) => Math.sin(t * Math.PI * 0.85 + 0.25) * 0.052,
    ryFn: (t) => Math.sin(t * Math.PI * 0.85 + 0.25) * 0.044,
    capStart: 0.012,
    capEnd: 0.022,
    planarYZ: false,
  });
  const cheekRuffL = cheekRuffR.clone();
  cheekRuffL.scale(-1, 1, 1);
  if (cheekRuffL.index) {
    const idx = cheekRuffL.index;
    for (let i = 0; i < idx.count; i += 3) {
      const b = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, b);
    }
    idx.needsUpdate = true;
    cheekRuffL.computeVertexNormals();
  }
  const lowerJaw = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, -0.052, -0.11),
      new THREE.Vector3(0, -0.054, -0.21),
      new THREE.Vector3(0, -0.048, -0.295),
    ],
    tubularSegments: 6,
    radialSegments: 8,
    rxFn: (t) => THREE.MathUtils.lerp(0.062, 0.018, t),
    ryFn: (t) => THREE.MathUtils.lerp(0.032, 0.012, t),
    capStart: 0.01,
    capEnd: 0.01,
  });
  const faceCream = mergeCleanGeometries([cheekRuffR, cheekRuffL, lowerJaw], false);

  const nose = new THREE.SphereGeometry(0.024, 9, 7);
  nose.scale(1.12, 0.88, 0.95);
  const noseHighlight = new THREE.SphereGeometry(0.0065, 6, 5);

  const { eyePair, catchlightPair } = createEyeAndCatchlightPairs(
    0.024,
    [0.078, 0.040, -0.128],
    [0.92, 0.96, 1.08],
    0.008,
    [0.006, 0.010, -0.015]
  );

  const earOuter = createCuppedEarGeometry(0.22, 0.064, 0.024, 0.018, -0.008, (t) =>
    THREE.MathUtils.lerp(1.0, 0.12, Math.pow(t, 0.85))
  );
  const earInner = createCuppedEarGeometry(
    0.16,
    0.038,
    0.009,
    0.006,
    -0.006,
    (t) => THREE.MathUtils.lerp(0.95, 0.14, Math.pow(t, 0.85)),
    0.022,
    -0.009
  );
  // Concentric dark ear-tip cap matching outer ear blade taper over top 35%
  const earTip = createCuppedEarGeometry(
    0.082,
    0.027,
    0.013,
    0.005,
    -0.008,
    (t) => THREE.MathUtils.lerp(1.0, 0.10, Math.pow(t, 0.88)),
    0.145,
    0.0
  );

  // Lush S-curved multi-segment bushy tail + white brush tip
  const tailBody = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.0, 0.0),
      new THREE.Vector3(0, -0.025, 0.16),
      new THREE.Vector3(0, 0.035, 0.34),
      new THREE.Vector3(0, 0.095, 0.48),
    ],
    tubularSegments: 12,
    radialSegments: 12,
    rxFn: (t, theta) => Math.sin(t * Math.PI * 0.78 + 0.32) * 0.122 * (1 + Math.sin(theta * 5.0) * 0.045),
    ryFn: (t, theta) => Math.sin(t * Math.PI * 0.78 + 0.32) * 0.128 * (1 + Math.sin(theta * 5.0) * 0.045),
    capStart: 0.02,
    capEnd: 0.015,
  });

  const tailTip = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.08, 0.42),
      new THREE.Vector3(0, 0.135, 0.56),
      new THREE.Vector3(0, 0.185, 0.69),
    ],
    tubularSegments: 8,
    radialSegments: 10,
    rxFn: (t) => Math.cos(t * Math.PI * 0.48) * 0.105,
    capStart: 0.02,
    capEnd: 0.028,
  });

  return {
    torso,
    chestRuff,
    legFrontUpper,
    legHindUpper,
    legSock,
    headFur,
    faceCream,
    nose,
    noseHighlight,
    eyePair,
    catchlightPair,
    earOuter,
    earInner,
    earTip,
    tailBody,
    tailTip,
  };
}

function buildDeerGeos(): Record<string, THREE.BufferGeometry> {
  // Deep-chested slender stag/doe torso from rump (+Z) to chest/withers (-Z)
  const torso = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 1.05, 0.57),
      new THREE.Vector3(0, 1.04, 0.24),
      new THREE.Vector3(0, 1.03, -0.14),
      new THREE.Vector3(0, 1.08, -0.49),
    ],
    tubularSegments: 16,
    radialSegments: 14,
    rxFn: (t) => {
      const base = Math.sin(t * Math.PI * 0.92 + 0.14) * 0.24;
      const haunch = Math.exp(-Math.pow((t - 0.18) * 4.5, 2)) * 0.052;
      const waist = -Math.exp(-Math.pow((t - 0.46) * 4.4, 2)) * 0.022;
      const shoulder = Math.exp(-Math.pow((t - 0.78) * 3.8, 2)) * 0.048;
      return base + haunch + waist + shoulder;
    },
    ryFn: (t, theta) => {
      const base = Math.sin(t * Math.PI * 0.92 + 0.14) * 0.255;
      const brisket = Math.sin(theta) < 0 ? Math.exp(-Math.pow((t - 0.75) * 3.5, 2)) * 0.068 : 0;
      const bellyTuck = Math.sin(theta) < 0 ? -Math.exp(-Math.pow((t - 0.36) * 4.4, 2)) * 0.036 : 0;
      return base + brisket + bellyTuck;
    },
    capStart: 0.04,
    capEnd: 0.045,
  });

  // Pale fluffy belly & chest brisket pad
  const belly = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.92, 0.34),
      new THREE.Vector3(0, 0.87, 0.02),
      new THREE.Vector3(0, 0.87, -0.28),
      new THREE.Vector3(0, 0.94, -0.48),
    ],
    tubularSegments: 10,
    radialSegments: 10,
    rxFn: (t) => Math.sin(t * Math.PI * 0.88 + 0.18) * 0.155,
    ryFn: (t) => Math.sin(t * Math.PI * 0.88 + 0.18) * 0.095,
    capStart: 0.02,
    capEnd: 0.025,
  });

  const legFrontUpper = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.02, 0.0),
      new THREE.Vector3(0, -0.22, 0.012),
      new THREE.Vector3(0, -0.44, 0.018),
      new THREE.Vector3(0, -0.66, 0.005),
      new THREE.Vector3(0, -0.825, -0.005),
    ],
    tubularSegments: 10,
    radialSegments: 9,
    rxFn: (t) => {
      const base = THREE.MathUtils.lerp(0.088, 0.028, Math.pow(t, 0.56));
      const knee = Math.exp(-Math.pow((t - 0.52) * 11, 2)) * 0.012;
      const fetlock = Math.exp(-Math.pow((t - 0.94) * 14, 2)) * 0.009;
      return base + knee + fetlock;
    },
    ryFn: (t) => {
      const base = THREE.MathUtils.lerp(0.115, 0.030, Math.pow(t, 0.56));
      const knee = Math.exp(-Math.pow((t - 0.52) * 11, 2)) * 0.014;
      return base + knee;
    },
    capStart: 0.028,
    capEnd: 0.01,
  });

  const legHindUpper = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.03, 0.0),
      new THREE.Vector3(0, -0.22, -0.045),
      new THREE.Vector3(0, -0.46, 0.075),
      new THREE.Vector3(0, -0.67, 0.025),
      new THREE.Vector3(0, -0.825, -0.005),
    ],
    tubularSegments: 10,
    radialSegments: 9,
    rxFn: (t) => THREE.MathUtils.lerp(0.102, 0.028, Math.pow(t, 0.55)) + Math.exp(-Math.pow((t - 0.50) * 10, 2)) * 0.014,
    ryFn: (t) => THREE.MathUtils.lerp(0.145, 0.032, Math.pow(t, 0.55)) + Math.exp(-Math.pow((t - 0.50) * 10, 2)) * 0.018,
    capStart: 0.032,
    capEnd: 0.01,
  });

  const hoof = createClovenHoofGeometry(0.068, 0.105, 0.088);

  // Graceful S-curved neck + refined skull/muzzle merged cleanly
  const neck = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, -0.10, 0.06),
      new THREE.Vector3(0, 0.14, 0.02),
      new THREE.Vector3(0, 0.34, -0.09),
      new THREE.Vector3(0, 0.49, -0.18),
    ],
    tubularSegments: 11,
    radialSegments: 11,
    rxFn: (t) => THREE.MathUtils.lerp(0.165, 0.092, Math.pow(t, 0.72)),
    ryFn: (t) => THREE.MathUtils.lerp(0.205, 0.105, Math.pow(t, 0.72)),
    capStart: 0.03,
    capEnd: 0.024,
  });

  const skull = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, -0.02, 0.11),
      new THREE.Vector3(0, 0.02, 0.01),
      new THREE.Vector3(0, -0.01, -0.11),
      new THREE.Vector3(0, -0.055, -0.23),
      new THREE.Vector3(0, -0.072, -0.305),
    ],
    tubularSegments: 12,
    radialSegments: 12,
    rxFn: (t) => {
      const brow = Math.exp(-Math.pow((t - 0.34) * 3.6, 2)) * 0.118;
      const taper = THREE.MathUtils.lerp(0.095, 0.032, Math.pow(t, 0.85));
      return Math.max(brow, taper);
    },
    ryFn: (t, theta) => {
      const brow = Math.exp(-Math.pow((t - 0.34) * 3.6, 2)) * 0.122;
      const taper = THREE.MathUtils.lerp(0.095, 0.036, Math.pow(t, 0.85));
      return Math.max(brow, taper) * sinCrownBoost(theta, 0.14);
    },
    capStart: 0.025,
    capEnd: 0.014,
  });
  skull.translate(0, 0.51, -0.23);
  const headFur = mergeCleanGeometries([neck, skull], false);

  const throatBib = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, -0.12, -0.06),
      new THREE.Vector3(0, 0.12, -0.08),
      new THREE.Vector3(0, 0.35, -0.18),
    ],
    tubularSegments: 8,
    radialSegments: 8,
    rxFn: (t) => THREE.MathUtils.lerp(0.105, 0.056, t),
    ryFn: (t) => THREE.MathUtils.lerp(0.055, 0.032, t),
    capStart: 0.015,
    capEnd: 0.015,
  });
  const muzzlePad = new THREE.SphereGeometry(0.034, 9, 7);
  muzzlePad.scale(1.12, 0.72, 1.45);
  muzzlePad.translate(0, 0.425, -0.485);
  const headCream = mergeCleanGeometries([throatBib, muzzlePad], false);

  const nose = new THREE.SphereGeometry(0.028, 9, 7);
  nose.scale(1.08, 0.82, 0.92);
  const noseHighlight = new THREE.SphereGeometry(0.007, 6, 5);

  const { eyePair, catchlightPair } = createEyeAndCatchlightPairs(
    0.029,
    [0.098, 0.525, -0.305],
    [0.82, 1.0, 1.08],
    0.009,
    [0.007, 0.010, -0.018]
  );

  const earOuter = createCuppedEarGeometry(0.24, 0.068, 0.022, 0.020, -0.014, (t) =>
    Math.sin(t * Math.PI * 0.88 + 0.25)
  );
  const earInner = createCuppedEarGeometry(
    0.18,
    0.042,
    0.008,
    0.006,
    -0.010,
    (t) => Math.sin(t * Math.PI * 0.88 + 0.22),
    0.024,
    -0.009
  );

  const buildAntlerRack = (side: -1 | 1): THREE.BufferGeometry => {
    const branches: THREE.BufferGeometry[] = [];
    const burr = new THREE.TorusGeometry(0.026, 0.010, 6, 9);
    burr.rotateX(Math.PI * 0.5);
    branches.push(burr);

    branches.push(
      createSculptedLoftGeometry({
        points: [
          new THREE.Vector3(0, 0.0, 0.0),
          new THREE.Vector3(side * 0.06, 0.14, 0.04),
          new THREE.Vector3(side * 0.17, 0.28, 0.08),
          new THREE.Vector3(side * 0.22, 0.44, 0.02),
          new THREE.Vector3(side * 0.16, 0.56, -0.08),
        ],
        tubularSegments: 12,
        radialSegments: 6,
        rxFn: (t) => THREE.MathUtils.lerp(0.026, 0.007, Math.pow(t, 0.75)),
        capStart: 0.008,
        capEnd: 0.014,
        planarYZ: false,
      })
    );

    branches.push(
      createSculptedLoftGeometry({
        points: [
          new THREE.Vector3(side * 0.045, 0.10, 0.03),
          new THREE.Vector3(side * 0.075, 0.17, -0.06),
          new THREE.Vector3(side * 0.065, 0.25, -0.14),
        ],
        tubularSegments: 7,
        radialSegments: 5,
        rxFn: (t) => THREE.MathUtils.lerp(0.017, 0.005, t),
        capStart: 0.005,
        capEnd: 0.01,
        planarYZ: false,
      })
    );

    branches.push(
      createSculptedLoftGeometry({
        points: [
          new THREE.Vector3(side * 0.155, 0.26, 0.07),
          new THREE.Vector3(side * 0.19, 0.36, -0.03),
          new THREE.Vector3(side * 0.16, 0.47, -0.11),
        ],
        tubularSegments: 7,
        radialSegments: 5,
        rxFn: (t) => THREE.MathUtils.lerp(0.016, 0.005, t),
        capStart: 0.005,
        capEnd: 0.01,
        planarYZ: false,
      })
    );

    branches.push(
      createSculptedLoftGeometry({
        points: [
          new THREE.Vector3(side * 0.205, 0.40, 0.04),
          new THREE.Vector3(side * 0.265, 0.51, 0.02),
          new THREE.Vector3(side * 0.27, 0.60, -0.02),
        ],
        tubularSegments: 6,
        radialSegments: 5,
        rxFn: (t) => THREE.MathUtils.lerp(0.014, 0.005, t),
        capStart: 0.004,
        capEnd: 0.01,
        planarYZ: false,
      })
    );

    return mergeCleanGeometries(branches, true);
  };

  const tailFlag = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.0, 0.0),
      new THREE.Vector3(0, -0.02, 0.11),
      new THREE.Vector3(0, 0.01, 0.21),
    ],
    tubularSegments: 8,
    radialSegments: 9,
    rxFn: (t) => Math.sin(t * Math.PI * 0.85 + 0.25) * 0.088,
    ryFn: (t) => Math.sin(t * Math.PI * 0.85 + 0.25) * 0.036,
    capStart: 0.014,
    capEnd: 0.022,
  });

  const tailStripe = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.022, 0.02),
      new THREE.Vector3(0, 0.008, 0.10),
      new THREE.Vector3(0, 0.024, 0.17),
    ],
    tubularSegments: 6,
    radialSegments: 6,
    rxFn: (t) => Math.sin(t * Math.PI * 0.85 + 0.2) * 0.038,
    ryFn: (t) => Math.sin(t * Math.PI * 0.85 + 0.2) * 0.020,
    capStart: 0.008,
    capEnd: 0.012,
  });

  // All 6 fawn flank spots merged into one draw call
  const spotParts: THREE.BufferGeometry[] = [];
  const spotCoords: Array<[number, number, number]> = [
    [0.245, 1.15, 0.06],
    [0.255, 1.10, 0.24],
    [0.225, 1.19, 0.36],
  ];
  for (const [sx, sy, sz] of spotCoords) {
    for (const side of [-1, 1]) {
      const sp = new THREE.SphereGeometry(0.036, 7, 5);
      sp.scale(0.35, 0.72, 1.15);
      sp.rotateZ(side * -0.18);
      sp.translate(side * sx, sy, sz);
      spotParts.push(sp);
    }
  }
  const fawnSpots = mergeCleanGeometries(spotParts, false);

  return {
    torso,
    belly,
    legFrontUpper,
    legHindUpper,
    hoof,
    headFur,
    headCream,
    nose,
    noseHighlight,
    eyePair,
    catchlightPair,
    earOuter,
    earInner,
    antlerL: buildAntlerRack(-1),
    antlerR: buildAntlerRack(1),
    tailFlag,
    tailStripe,
    fawnSpots,
  };
}

function buildSheepGeos(): Record<string, THREE.BufferGeometry> {
  const cloudPuffs: ReadonlyArray<[number, number, number, number]> = [
    [0, 0.92, 0.18, 0.12],
    [0, 0.86, -0.36, 0.14],
    [0, 0.25, -0.92, 0.13],
    [0, -0.35, -0.86, 0.11],
    [0, 0.35, 0.88, 0.14],
    [0, -0.30, 0.85, 0.11],
    [-0.86, 0.28, -0.28, 0.13],
    [0.86, 0.28, -0.28, 0.13],
    [-0.88, 0.24, 0.36, 0.14],
    [0.88, 0.24, 0.36, 0.14],
    [-0.78, -0.42, 0.0, 0.11],
    [0.78, -0.42, 0.0, 0.11],
    [-0.58, 0.72, 0.08, 0.13],
    [0.58, 0.72, 0.08, 0.13],
    [-0.55, 0.65, -0.48, 0.11],
    [0.55, 0.65, -0.48, 0.11],
  ];
  const fleeceBody = createCloudFleeceGeometry(0.355, 0.325, 0.445, cloudPuffs, 20, 14);

  const fleeceChest = createCloudFleeceGeometry(
    0.24,
    0.22,
    0.20,
    [
      [0, -0.4, -0.8, 0.14],
      [-0.7, 0.2, -0.5, 0.12],
      [0.7, 0.2, -0.5, 0.12],
      [0, 0.7, -0.4, 0.11],
    ],
    12,
    9
  );
  fleeceChest.translate(0, 0.54, -0.28);

  const fleeceRump = createCloudFleeceGeometry(
    0.26,
    0.24,
    0.22,
    [
      [0, 0.5, 0.8, 0.14],
      [-0.7, 0.1, 0.6, 0.12],
      [0.7, 0.1, 0.6, 0.12],
    ],
    12,
    9
  );
  fleeceRump.translate(0, 0.57, 0.30);
  const fleeceLayers = mergeCleanGeometries([fleeceChest, fleeceRump], false);

  const fleeceCollar = createCloudFleeceGeometry(
    0.18,
    0.16,
    0.15,
    [
      [0, 0.8, 0.3, 0.14],
      [-0.8, 0.2, 0.0, 0.12],
      [0.8, 0.2, 0.0, 0.12],
      [0, -0.7, -0.4, 0.10],
    ],
    12,
    9
  );
  fleeceCollar.translate(0, -0.03, 0.095);

  const fleeceTopTuft = createCloudFleeceGeometry(
    0.135,
    0.095,
    0.125,
    [
      [0, 0.8, -0.4, 0.16],
      [-0.7, 0.4, -0.3, 0.14],
      [0.7, 0.4, -0.3, 0.14],
      [0, 0.6, 0.6, 0.12],
    ],
    12,
    9
  );
  fleeceTopTuft.rotateX(0.18);
  fleeceTopTuft.translate(0, 0.135, -0.015);
  const headWool = mergeCleanGeometries([fleeceCollar, fleeceTopTuft], false);

  const legWoolCuff = createCloudFleeceGeometry(
    0.092,
    0.088,
    0.092,
    [
      [0.8, -0.2, 0.3, 0.14],
      [-0.8, -0.2, 0.3, 0.14],
      [0, -0.4, -0.8, 0.14],
    ],
    10,
    7
  );

  // Sturdy dark sheep leg shaft + cloven hoof merged cleanly (pivot y=0.42 -> ground y=0.0)
  const legShaft = createTaperedTubeGeometry(
    [new THREE.Vector3(0, -0.04, 0.0), new THREE.Vector3(0, -0.20, 0.008), new THREE.Vector3(0, -0.348, -0.004)],
    6,
    8,
    (t) => THREE.MathUtils.lerp(0.054, 0.036, t) + Math.exp(-Math.pow((t - 0.55) * 10, 2)) * 0.006,
    1.0
  );
  const hoof = createClovenHoofGeometry(0.082, 0.075, 0.095);
  hoof.translate(0, -0.345, -0.004);
  const legDark = mergeCleanGeometries([legShaft, hoof], false);

  const head = createSculptedLoftGeometry({
    points: [
      new THREE.Vector3(0, 0.01, 0.10),
      new THREE.Vector3(0, 0.025, 0.0),
      new THREE.Vector3(0, -0.01, -0.11),
      new THREE.Vector3(0, -0.068, -0.205),
    ],
    tubularSegments: 10,
    radialSegments: 12,
    rxFn: (t) => Math.sin(t * Math.PI * 0.82 + 0.28) * 0.128,
    ryFn: (t, theta) => {
      const base = Math.sin(t * Math.PI * 0.82 + 0.28) * 0.132;
      const romanBridge = Math.sin(theta) > 0 ? Math.exp(-Math.pow((t - 0.65) * 4.0, 2)) * 0.018 : 0;
      return base + romanBridge;
    },
    capStart: 0.024,
    capEnd: 0.018,
  });

  const muzzleTip = new THREE.SphereGeometry(0.032, 8, 6);
  muzzleTip.scale(1.18, 0.72, 0.85);

  const { eyePair, catchlightPair } = createEyeAndCatchlightPairs(
    0.025,
    [0.098, 0.034, -0.115],
    [0.88, 0.92, 1.05],
    0.008,
    [0.007, 0.009, -0.015]
  );

  const earOuter = createCuppedEarGeometry(0.165, 0.046, 0.016, 0.012, 0.018, (t) =>
    Math.sin(t * Math.PI * 0.82 + 0.28)
  );
  const earInner = createCuppedEarGeometry(
    0.125,
    0.028,
    0.007,
    0.004,
    0.012,
    (t) => Math.sin(t * Math.PI * 0.82 + 0.26),
    0.020,
    -0.007
  );

  const buildRamHorn = (side: -1 | 1): THREE.BufferGeometry => {
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= 12; k++) {
      const u = k / 12;
      const angle = u * Math.PI * 1.65;
      const curlRadius = 0.115 - u * 0.028;
      const spreadX = side * (0.045 + u * 0.095 + Math.sin(u * Math.PI) * 0.032);
      const y = Math.sin(angle + 0.45) * curlRadius - 0.02;
      const z = -Math.cos(angle + 0.45) * curlRadius * 1.08 + 0.08;
      pts.push(new THREE.Vector3(spreadX, y, z));
    }
    return createSculptedLoftGeometry({
      points: pts,
      tubularSegments: 16,
      radialSegments: 7,
      rxFn: (t) => THREE.MathUtils.lerp(0.040, 0.010, Math.pow(t, 0.72)) * (1 + Math.sin(t * Math.PI * 20) * 0.09),
      capStart: 0.01,
      capEnd: 0.012,
      planarYZ: false,
    });
  };

  const tail = createCloudFleeceGeometry(
    0.088,
    0.095,
    0.105,
    [
      [0, 0.4, 0.8, 0.16],
      [-0.6, -0.3, 0.6, 0.14],
      [0.6, -0.3, 0.6, 0.14],
    ],
    10,
    8
  );

  return {
    fleeceBody,
    fleeceLayers,
    headWool,
    legWoolCuff,
    legDark,
    head,
    muzzleTip,
    eyePair,
    catchlightPair,
    earOuter,
    earInner,
    hornL: buildRamHorn(-1),
    hornR: buildRamHorn(1),
    tail,
  };
}

/**
 * Builds and registers all shared procedural mammal geometry prototypes once per world.
 */
export function createMammalGeoCache(bag: DisposableBagLike): MammalGeoCache {
  const cache: MammalGeoCache = {
    rabbit: buildRabbitGeos(),
    fox: buildFoxGeos(),
    deer: buildDeerGeos(),
    sheep: buildSheepGeos(),
  };

  for (const speciesGroup of Object.values(cache) as Array<Record<string, THREE.BufferGeometry>>) {
    for (const geo of Object.values(speciesGroup)) {
      bag.add(geo);
    }
  }
  return cache;
}

/**
 * Builds an articulated storybook Woodland Rabbit with plump cheeks, pink nose pad,
 * glossy catchlight eyes, curved inner/outer ear pivots, muscular haunches & cotton tail.
 */
export function buildDetailedRabbit(
  x: number,
  y: number,
  z: number,
  cache: MammalGeoCache,
  pal: MammalBuildPalette,
  addMesh: AddAnimalMeshFn,
  scale = 1.0
): BuiltMammalRig {
  const g = cache.rabbit;
  const root = new THREE.Group();
  root.position.set(x, y, z);

  const body = new THREE.Group();
  body.name = 'body';
  root.add(body);

  addMesh(body, g.bodyFur, pal.furMat, [0, 0, 0]);
  addMesh(body, g.belly, pal.creamMat, [0, 0.14, -0.02], undefined, undefined, false);

  const tail = new THREE.Group();
  tail.name = 'tailPivot';
  tail.position.set(0, 0.195, 0.255);
  body.add(tail);
  addMesh(tail, g.tail, pal.creamMat, [0, 0, 0]);

  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 0.305, -0.195);
  body.add(head);

  addMesh(head, g.head, pal.furMat, [0, 0, 0]);
  addMesh(head, g.muzzlePair, pal.creamMat, [0, 0, 0], undefined, undefined, false);
  addMesh(head, g.nose, pal.earInnerMat, [0, -0.018, -0.184], undefined, undefined, false);
  addMesh(head, g.eyePair, pal.eyeMat, [0, 0, 0], undefined, undefined, false);
  addMesh(head, g.catchlightPair, pal.catchlightMat, [0, 0, 0], undefined, undefined, false);

  const earL = new THREE.Group();
  earL.name = 'earL';
  earL.position.set(-0.068, 0.11, 0.015);
  const earR = new THREE.Group();
  earR.name = 'earR';
  earR.position.set(0.068, 0.11, 0.015);
  head.add(earL, earR);

  addMesh(earL, g.earOuter, pal.furMat, [0, 0, 0], [0.22, 0.14, 0.20]);
  addMesh(earL, g.earInner, pal.earInnerMat, [0, 0, 0], [0.22, 0.14, 0.20], undefined, false);
  addMesh(earR, g.earOuter, pal.furMat, [0, 0, 0], [0.22, -0.14, -0.20]);
  addMesh(earR, g.earInner, pal.earInnerMat, [0, 0, 0], [0.22, -0.14, -0.20], undefined, false);

  root.scale.setScalar(scale);

  return { root, body, head, earL, earR, tail };
}

/**
 * Builds an articulated Woodland Fox with tapered snout, wet black nose, white cheek ruffs,
 * glossy eyes, outer+inner+tipped ears, 4 paw-socked legs & S-curved white-tipped bushy tail.
 */
export function buildDetailedFox(
  x: number,
  y: number,
  z: number,
  cache: MammalGeoCache,
  pal: MammalBuildPalette,
  addMesh: AddAnimalMeshFn
): BuiltMammalRig {
  const g = cache.fox;
  const root = new THREE.Group();
  root.position.set(x, y, z);

  const body = new THREE.Group();
  body.name = 'body';
  root.add(body);

  addMesh(body, g.torso, pal.furMat, [0, 0, 0]);
  addMesh(body, g.chestRuff, pal.creamMat, [0, 0.42, -0.285], [0.28, 0, 0], undefined, false);

  const legSpecs: Array<{ name: string; pos: [number, number, number]; upper: THREE.BufferGeometry }> = [
    { name: 'legFL', pos: [-0.115, 0.37, -0.245], upper: g.legFrontUpper },
    { name: 'legFR', pos: [0.115, 0.37, -0.245], upper: g.legFrontUpper },
    { name: 'legBL', pos: [-0.120, 0.37, 0.245], upper: g.legHindUpper },
    { name: 'legBR', pos: [0.120, 0.37, 0.245], upper: g.legHindUpper },
  ];
  const legs: THREE.Object3D[] = [];
  for (const ls of legSpecs) {
    const pivot = new THREE.Group();
    pivot.name = ls.name;
    pivot.position.set(ls.pos[0], ls.pos[1], ls.pos[2]);
    addMesh(pivot, ls.upper, pal.furMat, [0, 0, 0]);
    addMesh(pivot, g.legSock, pal.darkMat, [0, 0, 0]);
    body.add(pivot);
    legs.push(pivot);
  }

  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 0.56, -0.39);
  body.add(head);

  addMesh(head, g.headFur, pal.furMat, [0, 0, 0]);
  addMesh(head, g.faceCream, pal.creamMat, [0, 0, 0], undefined, undefined, false);
  addMesh(head, g.nose, pal.darkMat, [0, -0.032, -0.335], undefined, undefined, false);
  addMesh(head, g.noseHighlight, pal.catchlightMat, [0.005, -0.021, -0.348], undefined, undefined, false);
  addMesh(head, g.eyePair, pal.eyeMat, [0, 0, 0], undefined, undefined, false);
  addMesh(head, g.catchlightPair, pal.catchlightMat, [0, 0, 0], undefined, undefined, false);

  const earL = new THREE.Group();
  earL.name = 'earL';
  earL.position.set(-0.088, 0.115, 0.005);
  const earR = new THREE.Group();
  earR.name = 'earR';
  earR.position.set(0.088, 0.115, 0.005);
  head.add(earL, earR);

  addMesh(earL, g.earOuter, pal.furMat, [0, 0, 0], [0.08, 0.15, 0.20]);
  addMesh(earL, g.earInner, pal.earInnerMat, [0, 0, 0], [0.08, 0.15, 0.20], undefined, false);
  addMesh(earL, g.earTip, pal.darkMat, [0, 0, 0], [0.08, 0.15, 0.20], undefined, false);

  addMesh(earR, g.earOuter, pal.furMat, [0, 0, 0], [0.08, -0.15, -0.20]);
  addMesh(earR, g.earInner, pal.earInnerMat, [0, 0, 0], [0.08, -0.15, -0.20], undefined, false);
  addMesh(earR, g.earTip, pal.darkMat, [0, 0, 0], [0.08, -0.15, -0.20], undefined, false);

  const tail = new THREE.Group();
  tail.name = 'tailPivot';
  tail.position.set(0, 0.45, 0.355);
  body.add(tail);
  addMesh(tail, g.tailBody, pal.furMat, [0, 0, 0]);
  addMesh(tail, g.tailTip, pal.creamMat, [0, 0, 0]);

  return { root, body, head, earL, earR, tail, legs };
}

/**
 * Builds an articulated Meadow Deer / Stag with sleek sculpted haunches & shoulders,
 * arched neck + cream throat bib, slender upper+lower legs with cloven dark hooves,
 * expressive eyes/ears, white tail flag, and branching stag antlers.
 */
export function buildDetailedDeer(
  x: number,
  y: number,
  z: number,
  cache: MammalGeoCache,
  pal: MammalBuildPalette,
  addMesh: AddAnimalMeshFn,
  hasAntlers: boolean
): BuiltMammalRig {
  const g = cache.deer;
  const root = new THREE.Group();
  root.position.set(x, y, z);

  const body = new THREE.Group();
  body.name = 'body';
  root.add(body);

  addMesh(body, g.torso, pal.furMat, [0, 0, 0]);
  addMesh(body, g.belly, pal.creamMat, [0, 0, 0], undefined, undefined, false);

  if (!hasAntlers) {
    addMesh(body, g.fawnSpots, pal.creamMat, [0, 0, 0], undefined, undefined, false);
  }

  const legSpecs: Array<{ name: string; pos: [number, number, number]; upper: THREE.BufferGeometry }> = [
    { name: 'legFL', pos: [-0.185, 0.92, -0.42], upper: g.legFrontUpper },
    { name: 'legFR', pos: [0.185, 0.92, -0.42], upper: g.legFrontUpper },
    { name: 'legBL', pos: [-0.190, 0.92, 0.42], upper: g.legHindUpper },
    { name: 'legBR', pos: [0.190, 0.92, 0.42], upper: g.legHindUpper },
  ];
  const legs: THREE.Object3D[] = [];
  for (const ls of legSpecs) {
    const pivot = new THREE.Group();
    pivot.name = ls.name;
    pivot.position.set(ls.pos[0], ls.pos[1], ls.pos[2]);
    addMesh(pivot, ls.upper, pal.furMat, [0, 0, 0]);
    addMesh(pivot, g.hoof, pal.darkMat, [0, -0.815, -0.005]);
    body.add(pivot);
    legs.push(pivot);
  }

  const tail = new THREE.Group();
  tail.name = 'tailPivot';
  tail.position.set(0, 1.13, 0.59);
  body.add(tail);
  addMesh(tail, g.tailFlag, pal.creamMat, [0, 0, 0]);
  addMesh(tail, g.tailStripe, pal.furMat, [0, 0, 0], undefined, undefined, false);

  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 1.16, -0.50);
  body.add(head);

  addMesh(head, g.headFur, pal.furMat, [0, 0, 0]);
  addMesh(head, g.headCream, pal.creamMat, [0, 0, 0], undefined, undefined, false);
  addMesh(head, g.nose, pal.darkMat, [0, 0.445, -0.545], undefined, undefined, false);
  addMesh(head, g.noseHighlight, pal.catchlightMat, [0.006, 0.456, -0.562], undefined, undefined, false);
  addMesh(head, g.eyePair, pal.eyeMat, [0, 0, 0], undefined, undefined, false);
  addMesh(head, g.catchlightPair, pal.catchlightMat, [0, 0, 0], undefined, undefined, false);

  const earL = new THREE.Group();
  earL.name = 'earL';
  earL.position.set(-0.115, 0.59, -0.155);
  const earR = new THREE.Group();
  earR.name = 'earR';
  earR.position.set(0.115, 0.59, -0.155);
  head.add(earL, earR);

  addMesh(earL, g.earOuter, pal.furMat, [0, 0, 0], [-0.15, 0.32, 0.68]);
  addMesh(earL, g.earInner, pal.earInnerMat, [0, 0, 0], [-0.15, 0.32, 0.68], undefined, false);
  addMesh(earR, g.earOuter, pal.furMat, [0, 0, 0], [-0.15, -0.32, -0.68]);
  addMesh(earR, g.earInner, pal.earInnerMat, [0, 0, 0], [-0.15, -0.32, -0.68], undefined, false);

  if (hasAntlers) {
    addMesh(head, g.antlerL, pal.antlerMat, [-0.072, 0.63, -0.18]);
    addMesh(head, g.antlerR, pal.antlerMat, [0.072, 0.63, -0.18]);
  }

  root.scale.setScalar(hasAntlers ? 1.05 : 0.92);

  return { root, body, head, earL, earR, tail, legs };
}

/**
 * Builds a fluffy Highland Sheep / Ram with layered billowing cloud-fleece clusters,
 * darker sculpted face mask, wool top-tuft, curved ears, ridged spiral ram horns,
 * sturdy cloven-hooved legs, and wagging stub tail.
 */
export function buildDetailedSheep(
  x: number,
  y: number,
  z: number,
  cache: MammalGeoCache,
  pal: MammalBuildPalette,
  addMesh: AddAnimalMeshFn,
  hasHorns: boolean
): BuiltMammalRig {
  const g = cache.sheep;
  const root = new THREE.Group();
  root.position.set(x, y, z);

  const body = new THREE.Group();
  body.name = 'body';
  root.add(body);

  addMesh(body, g.fleeceBody, pal.furMat, [0, 0.57, 0.02]);
  addMesh(body, g.fleeceLayers, pal.furMat, [0, 0, 0], undefined, undefined, false);

  const legSpecs: Array<{ name: string; pos: [number, number, number] }> = [
    { name: 'legFL', pos: [-0.165, 0.42, -0.23] },
    { name: 'legFR', pos: [0.165, 0.42, -0.23] },
    { name: 'legBL', pos: [-0.165, 0.42, 0.23] },
    { name: 'legBR', pos: [0.165, 0.42, 0.23] },
  ];
  const legs: THREE.Object3D[] = [];
  for (const ls of legSpecs) {
    const pivot = new THREE.Group();
    pivot.name = ls.name;
    pivot.position.set(ls.pos[0], ls.pos[1], ls.pos[2]);
    addMesh(pivot, g.legWoolCuff, pal.furMat, [0, -0.02, 0], undefined, undefined, false);
    addMesh(pivot, g.legDark, pal.darkMat, [0, 0, 0]);
    body.add(pivot);
    legs.push(pivot);
  }

  const tail = new THREE.Group();
  tail.name = 'tailPivot';
  tail.position.set(0, 0.55, 0.435);
  body.add(tail);
  addMesh(tail, g.tail, pal.furMat, [0, -0.045, 0.075], [0.35, 0, 0]);

  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 0.67, -0.425);
  body.add(head);

  addMesh(head, g.head, pal.darkMat, [0, 0, 0]);
  addMesh(head, g.headWool, pal.furMat, [0, 0, 0], undefined, undefined, false);
  addMesh(head, g.muzzleTip, pal.earInnerMat, [0, -0.068, -0.21], undefined, undefined, false);
  addMesh(head, g.eyePair, pal.eyeMat, [0, 0, 0], undefined, undefined, false);
  addMesh(head, g.catchlightPair, pal.catchlightMat, [0, 0, 0], undefined, undefined, false);

  const earL = new THREE.Group();
  earL.name = 'earL';
  earL.position.set(-0.125, 0.038, 0.005);
  const earR = new THREE.Group();
  earR.name = 'earR';
  earR.position.set(0.125, 0.038, 0.005);
  head.add(earL, earR);

  addMesh(earL, g.earOuter, pal.darkMat, [0, 0, 0], [0.12, 0.18, 1.92]);
  addMesh(earL, g.earInner, pal.earInnerMat, [0, 0, 0], [0.12, 0.18, 1.92], undefined, false);
  addMesh(earR, g.earOuter, pal.darkMat, [0, 0, 0], [0.12, -0.18, -1.92]);
  addMesh(earR, g.earInner, pal.earInnerMat, [0, 0, 0], [0.12, -0.18, -1.92], undefined, false);

  if (hasHorns) {
    addMesh(head, g.hornL, pal.antlerMat, [-0.055, 0.08, 0.01]);
    addMesh(head, g.hornR, pal.antlerMat, [0.055, 0.08, 0.01]);
  }

  root.scale.setScalar(hasHorns ? 1.04 : 0.92);

  return { root, body, head, earL, earR, tail, legs };
}
