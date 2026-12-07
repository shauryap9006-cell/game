import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { FOLIAGE_FRAGMENT_SHADER, FOLIAGE_VERTEX_SHADER } from '../shaders/foliage.glsl';
import { getBakedDerivTexture } from '../textures/brushAtlas';

export interface Disposable {
  dispose(): void;
}

/**
 * Deduplicated resource tracker so shared geometries/materials/textures are disposed cleanly once.
 */
export class DisposableBag implements Disposable {
  private readonly items = new Set<Disposable>();

  public add<T extends Disposable>(item: T): T {
    this.items.add(item);
    return item;
  }

  public addMany(...items: Disposable[]): void {
    for (const item of items) {
      this.items.add(item);
    }
  }

  public delete(item: Disposable): void {
    this.items.delete(item);
  }

  public dispose(): void {
    for (const item of this.items) {
      item.dispose();
    }
    this.items.clear();
  }
}

export interface PaintedMeshOptions {
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: number | [number, number, number];
  castShadow?: boolean;
  receiveShadow?: boolean;
  name?: string;
}

export function addPaintedMesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material | THREE.Material[],
  bag: DisposableBag,
  options: PaintedMeshOptions = {}
): THREE.Mesh {
  bag.add(geometry);
  if (Array.isArray(material)) {
    for (const m of material) bag.add(m);
  } else {
    bag.add(material);
  }

  const mesh = new THREE.Mesh(geometry, material);
  if (options.position) mesh.position.set(...options.position);
  if (options.rotation) mesh.rotation.set(...options.rotation);
  if (typeof options.scale === 'number') {
    mesh.scale.setScalar(options.scale);
  } else if (options.scale) {
    mesh.scale.set(...options.scale);
  }
  mesh.castShadow = options.castShadow ?? true;
  mesh.receiveShadow = options.receiveShadow ?? true;
  if (options.name) mesh.name = options.name;
  parent.add(mesh);
  return mesh;
}

/**
 * Creates a domed 5-plane interlocking foliage cluster rosette (40 tris total)
 * with curved leaf-cloud cupping so tree crowns look plush and volumetric up close
 * and from overhead/underneath angles while staying lean for instancing.
 */
export function createCanopyCardGeometry(lowDetail = false): THREE.BufferGeometry {
  const planes: THREE.BufferGeometry[] = [];
  const configs: Array<[number, number, number]> = [
    [0.0, 0.22, 0.0],
    [Math.PI * 0.25, -0.26, 0.24],
    [Math.PI * 0.5, 0.34, -0.22],
    [Math.PI * 0.75, -0.20, -0.30],
    [Math.PI * 0.12, -Math.PI * 0.42, 0.14],
  ];

  for (let i = 0; i < configs.length; i++) {
    const [ry, rx, rz] = configs[i];
    let p: THREE.BufferGeometry;
    if (lowDetail) {
      // 5-vertex 4-triangle domed card for distant canopy LOD sectors (-50% tris)
      p = new THREE.BufferGeometry();
      const h = 0.53;
      p.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(
          [
            -h, -h, 0,
             h, -h, 0,
             h,  h, 0,
            -h,  h, 0,
             0,  0, 0.22,
          ],
          3
        )
      );
      p.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1, 0.5, 0.5], 2));
      p.setIndex([0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]);
    } else {
      p = new THREE.PlaneGeometry(1.06, 1.06, 2, 2);
      const pos = p.attributes.position as THREE.BufferAttribute;
      for (let v = 0; v < pos.count; v++) {
        const vx = pos.getX(v);
        const vy = pos.getY(v);
        const r2 = Math.min(1, (vx * vx + vy * vy) * 2.2);
        pos.setZ(v, (1 - r2) * 0.22);
      }
    }
    p.rotateY(ry);
    p.rotateX(rx);
    p.rotateZ(rz);
    planes.push(p);
  }

  const merged = mergeGeometries(planes, false)!;
  for (const p of planes) p.dispose();
  merged.computeVertexNormals();
  return merged;
}

/**
 * Welds split hard-edge vertices so back-face ink outlines extrude smoothly without corner gaps.
 */
export function createWeldedOutlineGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const clean = source.clone();
  clean.deleteAttribute('normal');
  clean.deleteAttribute('uv');
  clean.deleteAttribute('tangent');
  const welded = mergeVertices(clean, 1e-4);
  clean.dispose();
  welded.computeVertexNormals();
  return welded;
}

/**
 * Smooth LatheGeometry with seam-welded normals and optional radial pleating/fluting.
 */
export function createPleatedLatheGeometry(
  points: THREE.Vector2[],
  radialSegments: number,
  pleatAmp = 0,
  pleatCount = 0
): THREE.BufferGeometry {
  const geo = new THREE.LatheGeometry(points, radialSegments);
  if (pleatAmp > 0 && pleatCount > 0) {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const pz = pos.getZ(i);
      const u = uv.getX(i);
      const v = uv.getY(i);
      const r = Math.hypot(px, pz);
      if (r > 1e-4) {
        const theta = u * Math.PI * 2;
        const fade = Math.max(0, 1 - v * 1.15);
        const factor = 1 + (Math.sin(theta * pleatCount) * pleatAmp * fade) / r;
        pos.setX(i, px * factor);
        pos.setZ(i, pz * factor);
      }
    }
  }
  geo.computeVertexNormals();
  const normAttr = geo.attributes.normal as THREE.BufferAttribute;
  const ringVerts = points.length;
  for (let p = 0; p < ringVerts; p++) {
    const first = p;
    const last = radialSegments * ringVerts + p;
    if (last < normAttr.count) {
      const nx = normAttr.getX(first) + normAttr.getX(last);
      const ny = normAttr.getY(first) + normAttr.getY(last);
      const nz = normAttr.getZ(first) + normAttr.getZ(last);
      const len = Math.hypot(nx, ny, nz) || 1;
      normAttr.setXYZ(first, nx / len, ny / len, nz / len);
      normAttr.setXYZ(last, nx / len, ny / len, nz / len);
    }
  }
  normAttr.needsUpdate = true;
  return geo;
}

/**
 * Subdivided faceted-and-stratified boulder/cliff rock geometry with rich natural relief.
 */
export function createChiseledRockGeometry(detail = 2, seed = 1, yScale = 0.78): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1.0, detail);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ridgeA = Math.sin(x * 3.1 + seed) * Math.cos(z * 2.9 - seed * 0.7) * 0.16;
    const ridgeB = Math.sin((x + z) * 5.2 + y * 4.1 + seed * 1.9) * 0.08;
    const strata = Math.sin(y * 7.5 + x * 1.4 + seed) * 0.055;
    const flatTop = y > 0.45 ? 1 - (y - 0.45) * 0.25 : 1.0;
    const scale = 1.0 + ridgeA + ridgeB + strata;
    pos.setXYZ(i, x * scale, y * scale * yScale * flatTop, z * scale);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Subdivided weathered & beveled stone monolith / ashlar block for ruins and megaliths.
 */
export function createSculptedStoneBlock(
  width: number,
  height: number,
  depth: number,
  segsW = 4,
  segsH = 6,
  segsD = 4,
  chiselAmp = 0.055,
  seed = 1
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(width, height, depth, segsW, segsH, segsD);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const hw = width * 0.5;
  const hh = height * 0.5;
  const hd = depth * 0.5;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const nx = Math.abs(x) / Math.max(0.01, hw);
    const ny = Math.abs(y) / Math.max(0.01, hh);
    const nz = Math.abs(z) / Math.max(0.01, hd);
    // Crisp ashlar bevel along edges & corners + weathered chisel pitting
    const edgeChamfer =
      Math.max(0, nx + ny - 1.76) * 0.055 +
      Math.max(0, nz + ny - 1.76) * 0.055 +
      Math.max(0, nx + nz - 1.76) * 0.055;
    const cornerMask = Math.min(0.24, Math.max(0, nx + ny + nz - 2.08) * 0.16 + edgeChamfer);
    const taper = 1 - Math.max(0, y / Math.max(0.1, hh)) * 0.055;
    const chisel =
      (Math.sin(x * 3.7 + y * 2.9 + seed) * Math.cos(z * 4.1 - y * 2.1) +
        Math.sin((x + z) * 6.5 + seed * 1.7) * 0.42 +
        Math.cos(y * 8.4 + seed * 2.3) * 0.22) *
      chiselAmp;
    x = x * taper * (1 - cornerMask) + chisel * (x >= 0 ? 1 : -1);
    y = y * (1 - cornerMask * 0.45) + chisel * 0.35;
    z = z * taper * (1 - cornerMask) + chisel * (z >= 0 ? 1 : -1);
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Upturned swept-eave Irimoya pagoda roof with hip ridges, tile ribs, eave fascia,
 * and closed underside soffit so viewing from beneath shows sculpted eaves.
 */
export function createCurvedPagodaRoofGeometry(
  radius: number,
  height: number,
  radialSegs = 28,
  ringSegs = 10
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const ringVerts = radialSegs + 1;
  const ribFreq = Math.max(8, Math.round(radialSegs * 0.5));
  const eaveThick = Math.max(0.045, height * 0.075);

  const evalRingPoint = (theta: number, v: number): { rad: number; y: number; corner: number } => {
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const sqDist = Math.max(Math.abs(cosT), Math.abs(sinT), 1e-4);
    const cornerFactor = Math.min(1, Math.abs(cosT * sinT) * 2.0);
    const planRad = (radius / sqDist) * (0.94 + 0.14 * cornerFactor);
    const rad = planRad * v;
    const baseSlopeY = (1 - Math.pow(v, 0.72)) * height;
    const tipLift = Math.pow(v, 2.8) * height * (0.14 + 0.26 * cornerFactor);
    return { rad, y: baseSlopeY + tipLift - height * 0.35, corner: cornerFactor };
  };

  // 1. Upper roof surface (r = 0..ringSegs)
  for (let r = 0; r <= ringSegs; r++) {
    const v = r / ringSegs;
    for (let j = 0; j <= radialSegs; j++) {
      const u = j / radialSegs;
      const theta = u * Math.PI * 2 + Math.PI * 0.25;
      const { rad, y, corner } = evalRingPoint(theta, v);
      const tileWave = Math.cos(theta * ribFreq) * 0.012 * height * Math.sqrt(v);
      const hipRidge = Math.pow(corner, 4.0) * 0.042 * height * Math.sin(v * Math.PI);
      positions.push(Math.cos(theta) * rad, y + tileWave + hipRidge, Math.sin(theta) * rad);
      uvs.push(u * 2, v);
    }
  }

  // 2. Eave fascia rim + closed underside soffit rings (4 rings returning from eave to center)
  const underSteps = 4;
  for (let s = 0; s <= underSteps; s++) {
    const t = 1 - s / underSteps; // 1 = outer eave lower edge, 0 = inner apex ceiling
    const uScale = s === 0 ? 1.0 : t;
    for (let j = 0; j <= radialSegs; j++) {
      const u = j / radialSegs;
      const theta = u * Math.PI * 2 + Math.PI * 0.25;
      const { rad, y } = evalRingPoint(theta, uScale);
      const underY = y - eaveThick * (0.45 + 0.55 * t);
      positions.push(Math.cos(theta) * rad, underY, Math.sin(theta) * rad);
      uvs.push(u * 2, 1 + (1 - t) * 0.5);
    }
  }

  const totalRings = ringSegs + 1 + underSteps;
  for (let r = 0; r < totalRings; r++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = r * ringVerts + j;
      const b = (r + 1) * ringVerts + j;
      const c = (r + 1) * ringVerts + (j + 1);
      const d = r * ringVerts + (j + 1);
      indices.push(a, d, b, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Weld radial seam normals at j=0 and j=radialSegs across every ring
  const normAttr = geo.attributes.normal as THREE.BufferAttribute;
  for (let r = 0; r <= totalRings; r++) {
    const first = r * ringVerts;
    const last = first + radialSegs;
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

export function createFoliageMaterial(
  shared: SharedPainterlyUniforms,
  leafAtlas: THREE.Texture,
  bag?: DisposableBag
): THREE.ShaderMaterial {
  const leafDeriv = getBakedDerivTexture(leafAtlas);
  const useBaked = PERF_FLAGS.opt_baked_brush_derivatives && leafDeriv !== null;
  const mat = new THREE.ShaderMaterial({
    defines: useBaked ? { USE_BAKED_DERIV: '' } : undefined,
    uniforms: {
      uLeafAtlas: { value: leafAtlas },
      uLeafDerivMap: { value: leafDeriv ?? leafAtlas },
      uTime: shared.uTime,
      uWindDir: shared.uWindDir,
      uWindStrength: shared.uWindStrength,
      uHeroPos: shared.uHeroPos,
      uShakePos: shared.uShakePos,
      uShakeStrength: shared.uShakeStrength,
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uShadowTint: shared.uShadowTint,
      uSkyColor: shared.uSkyColor,
      uFogColor: shared.uFogColor,
      uSunGlowColor: shared.uSunGlowColor,
      uFogDensity: shared.uFogDensity,
      uShimmerStrength: shared.uShimmerStrength,
      uNightFactor: shared.uNightFactor,
    },
    vertexShader: FOLIAGE_VERTEX_SHADER,
    fragmentShader: FOLIAGE_FRAGMENT_SHADER,
    side: THREE.DoubleSide,
  });
  bag?.add(mat);
  return mat;
}

export interface CanopyClusterSpec {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  nx: number;
  ny: number;
  nz: number;
  depth: number;
  phase: number;
  color: THREE.Color;
}

export function createCanopyCloudInstancedMesh(
  clusters: CanopyClusterSpec[],
  material: THREE.ShaderMaterial,
  bag: DisposableBag
): THREE.InstancedMesh {
  const cardGeo = bag.add(createCanopyCardGeometry());
  const total = clusters.length;
  const canopyNormals = new Float32Array(total * 3);
  const leafDepths = new Float32Array(total);
  const phases = new Float32Array(total);
  const inst = new THREE.InstancedMesh(cardGeo, material, total);
  inst.frustumCulled = PERF_FLAGS.opt_draw_batching_culling;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < total; i++) {
    const c = clusters[i];
    dummy.position.set(c.x, c.y, c.z);
    dummy.rotation.set(c.rotX, c.rotY, c.rotZ);
    dummy.scale.setScalar(c.scale);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    inst.setColorAt(i, c.color);

    canopyNormals[i * 3] = c.nx;
    canopyNormals[i * 3 + 1] = c.ny;
    canopyNormals[i * 3 + 2] = c.nz;
    leafDepths[i] = c.depth;
    phases[i] = c.phase;
  }

  cardGeo.setAttribute('aCanopyNormal', new THREE.InstancedBufferAttribute(canopyNormals, 3));
  cardGeo.setAttribute('aLeafDepth', new THREE.InstancedBufferAttribute(leafDepths, 1));
  cardGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  if (PERF_FLAGS.opt_draw_batching_culling) {
    inst.computeBoundingSphere();
    if (inst.boundingSphere) inst.boundingSphere.radius += 3.5;
    inst.matrixAutoUpdate = false;
  }
  return inst;
}

/**
 * Generates a continuous, smooth tapered organic tube along curve points using
 * parallel-transport frames (zero cylinder joint seams, zero Frenet flip glitches).
 */
export function createTaperedTubeGeometry(
  points: THREE.Vector3[],
  tubularSegments: number,
  radialSegments: number,
  radiusFn: (t: number, angle: number) => number,
  uvVRepeat = 3.0
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const ringVerts = radialSegments + 1;
  const vertCount = (tubularSegments + 1) * ringVerts;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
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

    // Right-handed triad: cross(normal, tangent) ensures (a, b, d) winds outward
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

      const r = radiusFn(t, theta);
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

function normalizeForMerge(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = geo.index ? geo.toNonIndexed() : geo;
  if (out !== geo) geo.dispose();
  if (!out.getAttribute('normal')) {
    out.computeVertexNormals();
  }
  if (!out.getAttribute('uv')) {
    const count = out.getAttribute('position').count;
    out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const key of Object.keys(out.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      out.deleteAttribute(key);
    }
  }
  return out;
}

function mergeNormalizedParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized = parts.map(normalizeForMerge);
  const merged = mergeGeometries(normalized, false);
  for (const n of normalized) n.dispose();
  if (!merged) {
    throw new Error('Failed to merge normalized geometry parts in sharedMesh');
  }
  merged.computeVertexNormals();
  return merged;
}

/**
 * Chamfered rectangular timber beam, plank, lintel, or shutter centered at the origin
 * with exact outer dimensions [width, height, depth] and 45-degree beveled edges.
 */
export function createChamferedBeamGeometry(
  width: number,
  height: number,
  depth: number,
  bevel = 0.025
): THREE.BufferGeometry {
  const b = Math.min(bevel, width * 0.22, height * 0.22, depth * 0.22);
  if (b <= 1e-4) {
    return new THREE.BoxGeometry(width, height, depth);
  }
  const iw = Math.max(0.001, width - 2 * b);
  const ih = Math.max(0.001, height - 2 * b);
  const id = Math.max(0.001, depth - 2 * b);
  const hw = iw * 0.5;
  const hh = ih * 0.5;

  const shape = new THREE.Shape();
  shape.moveTo(-hw, -hh);
  shape.lineTo(hw, -hh);
  shape.lineTo(hw, hh);
  shape.lineTo(-hw, hh);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: id,
    steps: 1,
    bevelEnabled: true,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 1,
  });
  geo.translate(0, 0, -id * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Carved storybook concave S-scroll timber corbel / knee-brace centered at the origin.
 * -Z mounts flush to the wall, +Z projects forward supporting the top beam at +Y.
 */
export function createCarvedCorbelGeometry(
  width: number,
  height: number,
  depth: number
): THREE.BufferGeometry {
  const b = Math.min(0.018, width * 0.16, height * 0.1, depth * 0.1);
  const iw = Math.max(0.002, width - 2 * b);
  const hh = Math.max(0.01, height * 0.5 - b);
  const hd = Math.max(0.01, depth * 0.5 - b);

  const shape = new THREE.Shape();
  shape.moveTo(-hd, hh);
  shape.lineTo(hd, hh);
  shape.lineTo(hd, hh - height * 0.18);
  shape.bezierCurveTo(hd * 0.35, hh - height * 0.24, -hd * 0.08, -hh + height * 0.34, -hd * 0.22, -hh);
  shape.lineTo(-hd, -hh);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: iw,
    steps: 1,
    bevelEnabled: b > 1e-4,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 1,
    curveSegments: 10,
  });
  geo.translate(0, 0, -iw * 0.5);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Tapered trapezoidal arch voussoir stone block (innerWidth at -height/2, outerWidth at +height/2)
 * with chamfered edges and position-keyed weathered chiseling.
 */
export function createVoussoirBlockGeometry(
  innerWidth: number,
  outerWidth: number,
  height: number,
  depth: number,
  bevel = 0.024,
  chiselAmp = 0.014,
  seed = 1
): THREE.BufferGeometry {
  const b = Math.min(bevel, innerWidth * 0.2, outerWidth * 0.2, height * 0.2, depth * 0.2);
  const ih = Math.max(0.004, height - 2 * b);
  const id = Math.max(0.004, depth - 2 * b);
  const hBot = Math.max(0.004, innerWidth * 0.5 - b);
  const hTop = Math.max(0.004, outerWidth * 0.5 - b);
  const hh = ih * 0.5;

  const shape = new THREE.Shape();
  shape.moveTo(-hBot, -hh);
  shape.lineTo(hBot, -hh);
  shape.lineTo(hTop, hh);
  shape.lineTo(-hTop, hh);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: id,
    steps: 2,
    bevelEnabled: b > 1e-4,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 1,
  });
  geo.translate(0, 0, -id * 0.5);

  if (chiselAmp > 0) {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const pit =
        (Math.sin(x * 7.3 + y * 5.9 + seed) * Math.cos(z * 6.7 - x * 3.1) +
          Math.sin((x + y + z) * 11.4 + seed * 1.9) * 0.35) *
        chiselAmp;
      const len = Math.hypot(x, y, z) || 1;
      pos.setXYZ(i, x + (x / len) * pit, y + (y / len) * pit * 0.65, z + (z / len) * pit);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Classical weathered fluted stone column shaft centered at y = 0 [-height/2, +height/2]
 * with torus base/necking collars, subtle entasis swell, and closed end caps.
 */
export function createFlutedColumnGeometry(
  radiusBottom: number,
  radiusTop: number,
  height: number,
  flutes = 12,
  fluteDepth = 0.032,
  radialSegs = 36,
  heightSegs = 14,
  seed = 1
): THREE.BufferGeometry {
  const ringVerts = radialSegs + 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const hh = height * 0.5;

  for (let i = 0; i <= heightSegs; i++) {
    const t = i / heightSegs;
    const y = THREE.MathUtils.lerp(-hh, hh, t);
    const baseR = THREE.MathUtils.lerp(radiusBottom, radiusTop, t);
    const entasis = Math.sin(t * Math.PI) * radiusBottom * 0.055;
    const baseCollar = Math.exp(-Math.pow((t - 0.06) * 20, 2)) * radiusBottom * 0.14;
    const topCollar = Math.exp(-Math.pow((t - 0.92) * 22, 2)) * radiusTop * 0.13;
    const fluteMask = THREE.MathUtils.smoothstep(t, 0.10, 0.18) * (1 - THREE.MathUtils.smoothstep(t, 0.82, 0.90));

    for (let j = 0; j <= radialSegs; j++) {
      const u = j / radialSegs;
      const theta = u * Math.PI * 2;
      const flute = -fluteDepth * Math.max(0, Math.cos(theta * flutes)) * fluteMask;
      const wear = Math.sin(theta * 5 + t * 9 + seed) * Math.cos(t * 13 - theta * 3) * 0.009;
      const r = Math.max(0.05, baseR + entasis + baseCollar + topCollar + flute + wear);
      positions.push(Math.cos(theta) * r, y, Math.sin(theta) * r);
      uvs.push(u * 2, t * 3);
    }
  }

  for (let i = 0; i < heightSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  // Closed bottom and top end caps
  const botCenterIdx = positions.length / 3;
  positions.push(0, -hh, 0);
  uvs.push(0.5, 0.5);
  const topCenterIdx = positions.length / 3;
  positions.push(0, hh, 0);
  uvs.push(0.5, 0.5);

  const topRingStart = heightSegs * ringVerts;
  for (let j = 0; j < radialSegs; j++) {
    indices.push(botCenterIdx, j, j + 1);
    indices.push(topCenterIdx, topRingStart + j + 1, topRingStart + j);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Weld radial seam normals along the shaft
  const normAttr = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i <= heightSegs; i++) {
    const first = i * ringVerts;
    const last = first + radialSegs;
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
 * Storybook shingled roof slope (-Z = upper ridge, +Z = lower upturned eave) with subtle
 * saddle sag, carved bargeboard end trim, and staggered overlapping wooden/slate shingles.
 */
export function createShingledRoofSlopeGeometry(
  width: number,
  slopeLen: number,
  thickness: number,
  rows = 5,
  cols = 11,
  sag = 0.085,
  seed = 1
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const evalCurveY = (x: number, z: number): number => {
    const u = THREE.MathUtils.clamp(x / Math.max(0.1, width * 0.5), -1, 1);
    const v = THREE.MathUtils.clamp((z + slopeLen * 0.5) / Math.max(0.1, slopeLen), 0, 1);
    const ridgeSag = -sag * Math.cos(u * Math.PI * 0.5);
    const eaveFlare = sag * 0.9 * Math.pow(v, 2.6);
    return ridgeSag + eaveFlare;
  };

  // Base curved plank roof slab
  const deck = new THREE.BoxGeometry(width, thickness * 0.72, slopeLen, Math.max(6, cols), 1, Math.max(4, rows));
  const dPos = deck.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < dPos.count; i++) {
    const x = dPos.getX(i);
    const y = dPos.getY(i);
    const z = dPos.getZ(i);
    dPos.setY(i, y + evalCurveY(x, z));
  }
  deck.computeVertexNormals();
  parts.push(deck);

  // Carved bargeboard edge strips along left/right gables
  const bargeW = 0.16;
  for (const sx of [-1, 1]) {
    const barge = createChamferedBeamGeometry(bargeW, thickness * 1.15, slopeLen + 0.08, 0.02);
    barge.translate(sx * (width * 0.5 - bargeW * 0.4), -thickness * 0.1 + sag * 0.18, 0.02);
    parts.push(barge);
  }

  // Overlapping stepped courses of beveled shingles
  const tileW = (width - bargeW * 1.4) / cols;
  const tileD = (slopeLen / rows) * 1.24;
  const tileT = Math.max(0.045, thickness * 0.28);
  const baseTile = createChamferedBeamGeometry(tileW * 0.93, tileT, tileD, 0.012);

  for (let r = 0; r < rows; r++) {
    const rowT = (r + 0.52) / rows;
    const z = THREE.MathUtils.lerp(-slopeLen * 0.45, slopeLen * 0.46, rowT);
    const stagger = (r % 2) * (tileW * 0.45);
    for (let c = 0; c < cols; c++) {
      let x = -width * 0.5 + bargeW * 0.7 + (c + 0.5) * tileW + stagger;
      if (x > width * 0.5 - bargeW * 0.75) {
        x -= width - bargeW * 1.5;
      }
      const hJit = Math.sin(r * 13.7 + c * 7.3 + seed) * 0.012;
      const tiltJit = Math.cos(r * 5.1 + c * 9.7 + seed) * 0.035;
      const yawJit = Math.sin(r * 8.3 - c * 4.1 + seed) * 0.03;
      const tile = baseTile.clone();
      tile.rotateX(-0.075 + tiltJit);
      tile.rotateY(yawJit);
      tile.translate(x, thickness * 0.42 + evalCurveY(x, z) + hJit, z);
      parts.push(tile);
    }
  }
  baseTile.dispose();

  return mergeNormalizedParts(parts);
}

/**
 * Ornate multi-part lantern housing cage (base pan, corner mullions, cornice, pagoda cap, ring)
 * centered at the origin, designed to enclose a warm glowing crystal/amber core.
 */
export function createLanternHousingGeometry(
  radius: number,
  height: number,
  pillars = 6
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const pan = new THREE.CylinderGeometry(radius * 0.88, radius * 0.54, height * 0.16, pillars);
  pan.translate(0, -height * 0.42, 0);
  parts.push(pan);

  const collar = new THREE.CylinderGeometry(radius * 0.98, radius * 0.82, height * 0.12, pillars);
  collar.translate(0, height * 0.24, 0);
  parts.push(collar);

  const cap = new THREE.ConeGeometry(radius * 1.36, height * 0.34, pillars);
  cap.translate(0, height * 0.45, 0);
  parts.push(cap);

  const ring = new THREE.TorusGeometry(radius * 0.22, Math.max(0.015, radius * 0.065), 6, 12);
  ring.translate(0, height * 0.65, 0);
  parts.push(ring);

  const postR = Math.max(0.016, radius * 0.09);
  const postRing = radius * 0.82;
  for (let i = 0; i < pillars; i++) {
    const ang = (i / pillars) * Math.PI * 2;
    const post = new THREE.CylinderGeometry(postR * 0.85, postR, height * 0.62, 6);
    post.translate(Math.cos(ang) * postRing, -height * 0.08, Math.sin(ang) * postRing);
    parts.push(post);
  }

  return mergeNormalizedParts(parts);
}

/**
 * Mortared riverstone chimney / foundation stack with staggered rounded cobbles protruding
 * around a tapered core shaft.
 */
export function createRiverstoneStackGeometry(
  width: number,
  height: number,
  depth: number,
  courses = 7,
  stonesPerSide = 3,
  seed = 1
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const core = createSculptedStoneBlock(width * 0.9, height, depth * 0.9, 3, 6, 3, 0.025, seed);
  parts.push(core);

  const stoneProto = createChiseledRockGeometry(1, seed + 3.1, 0.7);
  const capSlab = createChamferedBeamGeometry(width * 1.12, Math.min(0.24, height * 0.08), depth * 1.12, 0.03);
  capSlab.translate(0, height * 0.5 - Math.min(0.12, height * 0.04), 0);
  parts.push(capSlab);

  const basePlinth = createChamferedBeamGeometry(width * 1.08, Math.min(0.32, height * 0.12), depth * 1.08, 0.03);
  basePlinth.translate(0, -height * 0.5 + Math.min(0.16, height * 0.06), 0);
  parts.push(basePlinth);

  const courseH = (height * 0.84) / courses;
  for (let c = 0; c < courses; c++) {
    const t = c / Math.max(1, courses - 1);
    const y = THREE.MathUtils.lerp(-height * 0.40, height * 0.40, t);
    const taper = 1 - t * 0.06;
    const hw = width * 0.44 * taper;
    const hd = depth * 0.44 * taper;
    const stagger = (c % 2) * 0.5;

    for (let s = 0; s < stonesPerSide; s++) {
      const u = ((s + stagger + 0.5) / stonesPerSide - 0.5) * 1.65;
      const sx = THREE.MathUtils.clamp(u, -0.82, 0.82) * hw;
      const sz = THREE.MathUtils.clamp(u, -0.82, 0.82) * hd;
      const rad = Math.min(hw, hd) * (0.28 + 0.09 * Math.sin(c * 4.3 + s * 7.1 + seed));
      const ry = (c * 1.7 + s * 2.3 + seed) % (Math.PI * 2);

      for (const side of [-1, 1]) {
        const frontBack = stoneProto.clone();
        frontBack.scale(rad * 1.35, courseH * 0.62, rad * 0.95);
        frontBack.rotateY(ry);
        frontBack.translate(sx, y, side * hd);
        parts.push(frontBack);

        const leftRight = stoneProto.clone();
        leftRight.scale(rad * 0.95, courseH * 0.62, rad * 1.35);
        leftRight.rotateY(ry + 0.8);
        leftRight.translate(side * hw, y, sz);
        parts.push(leftRight);
      }
    }
  }
  stoneProto.dispose();

  return mergeNormalizedParts(parts);
}

/**
 * Organic tapered tube with helical bark crevices and subtle gnarl swellings along the curve.
 */
export function createBarkCreviceTubeGeometry(
  points: THREE.Vector3[],
  tubularSegments: number,
  radialSegments: number,
  baseRadiusFn: (t: number) => number,
  creviceAmp = 0.075,
  crevices = 6,
  twist = 2.6,
  uvVRepeat = 3.2
): THREE.BufferGeometry {
  return createTaperedTubeGeometry(
    points,
    tubularSegments,
    radialSegments,
    (t, theta) => {
      const baseR = baseRadiusFn(t);
      const furrow = Math.sin(theta * crevices + t * twist) * creviceAmp;
      const knot = Math.exp(-Math.pow((t - 0.34) * 10, 2)) * 0.08 * Math.max(0, Math.cos(theta - 0.8));
      return Math.max(0.012, baseR * (1 + furrow + knot));
    },
    uvVRepeat
  );
}
