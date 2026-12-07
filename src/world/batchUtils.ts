import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import type { DisposableBag } from './sharedMesh';

const _invRoot = new THREE.Matrix4();
const _relMat = new THREE.Matrix4();
const _posVec = new THREE.Vector3();
const _tmpMat = new THREE.Matrix4();
const _tmpCol = new THREE.Color();

interface MergeBucketEntry {
  mesh: THREE.Mesh;
  relMatrix: THREE.Matrix4;
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder: number;
  material: THREE.Material;
}

function isSkippedOrDescendant(obj: THREE.Object3D, root: THREE.Object3D, skipNodes: Set<THREE.Object3D>): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur && cur !== root) {
    if (skipNodes.has(cur)) return true;
    cur = cur.parent;
  }
  return skipNodes.has(root);
}

/**
 * Merges static single THREE.Mesh descendants under `root` sharing `(material, castShadow, receiveShadow, spatialCell)`,
 * baking relative transforms directly into geometry vertices and freezing static transforms (`matrixAutoUpdate = false`).
 */
export function consolidateStaticMeshesByMaterial(
  root: THREE.Object3D,
  skipNodes: Set<THREE.Object3D>,
  bag: DisposableBag,
  cellSize = 0
): number {
  root.updateMatrixWorld(true);
  _invRoot.copy(root.matrixWorld).invert();

  const buckets = new Map<string, MergeBucketEntry[]>();
  const singleStatic: THREE.Object3D[] = [];

  root.traverse((obj) => {
    if (obj === root || isSkippedOrDescendant(obj, root, skipNodes)) return;
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) {
      singleStatic.push(obj);
      return;
    }
    if (
      !mesh.visible ||
      (mesh as THREE.InstancedMesh).isInstancedMesh ||
      (mesh as THREE.SkinnedMesh).isSkinnedMesh ||
      Array.isArray(mesh.material) ||
      !mesh.geometry ||
      !mesh.geometry.attributes.position
    ) {
      return;
    }

    const rel = _relMat.multiplyMatrices(_invRoot, mesh.matrixWorld).clone();
    if (rel.determinant() <= 1e-6) {
      singleStatic.push(mesh);
      return;
    }

    const mat = mesh.material as THREE.Material;
    let cellSuffix = '';
    if (cellSize > 0) {
      const e = rel.elements;
      const cx = Math.floor(e[12] / cellSize);
      const cz = Math.floor(e[14] / cellSize);
      cellSuffix = `|${cx},${cz}`;
    }
    const key = `${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}${cellSuffix}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push({
      mesh,
      relMatrix: rel,
      castShadow: mesh.castShadow,
      receiveShadow: mesh.receiveShadow,
      renderOrder: mesh.renderOrder,
      material: mat,
    });
  });

  let eliminated = 0;

  for (const entries of buckets.values()) {
    if (entries.length < 2) {
      entries[0].mesh.matrixAutoUpdate = false;
      continue;
    }

    const allHaveIndex = entries.every((e) => e.mesh.geometry.index !== null);
    const prepared: THREE.BufferGeometry[] = [];
    for (let i = 0; i < entries.length; i++) {
      const src = entries[i].mesh.geometry;
      const g = allHaveIndex || src.index === null ? src.clone() : src.toNonIndexed();
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) {
        g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      }
      // Keep core attributes only so morph/skin/extra attributes never split or fail mergeGeometries
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          g.deleteAttribute(attrName);
        }
      }
      g.applyMatrix4(entries[i].relMatrix);
      prepared.push(g);
    }

    const rawMerged = mergeGeometries(prepared, false);
    for (let i = 0; i < prepared.length; i++) {
      prepared[i].dispose();
    }
    if (!rawMerged) continue;

    let merged = rawMerged;
    if (PERF_FLAGS.opt_meshopt_foliage_lods) {
      const dedup = mergeVertices(rawMerged, 1e-4);
      rawMerged.dispose();
      merged = dedup;
    }

    merged.computeBoundingSphere();
    bag.add(merged);

    const first = entries[0];
    const combined = new THREE.Mesh(merged, first.material);
    combined.castShadow = first.castShadow;
    combined.receiveShadow = first.receiveShadow;
    combined.renderOrder = first.renderOrder;
    combined.frustumCulled = true;
    combined.matrixAutoUpdate = false;
    combined.updateMatrix();
    root.add(combined);

    for (let i = 0; i < entries.length; i++) {
      const m = entries[i].mesh;
      m.parent?.remove(m);
    }
    eliminated += entries.length - 1;
  }

  for (let i = 0; i < singleStatic.length; i++) {
    const o = singleStatic[i];
    if (o.parent && o.children.length === 0 && !(o as THREE.Mesh).isMesh) {
      o.parent.remove(o);
    } else {
      o.matrixAutoUpdate = false;
    }
  }
  root.updateMatrixWorld(true);
  return eliminated;
}

/**
 * Splits a world-spanning static `InstancedMesh` into sparse spatial sector `InstancedMesh`es
 * so behind-camera / off-frustum sectors are dropped before rasterization.
 */
export function splitInstancedMeshBySector(
  parent: THREE.Object3D,
  src: THREE.InstancedMesh,
  bag: DisposableBag,
  cellSize: number,
  padRadius = 2.5
): THREE.InstancedMesh[] {
  const count = src.count;
  if (count === 0) {
    src.dispose();
    return [];
  }
  if (cellSize <= 0) {
    src.frustumCulled = true;
    src.matrixAutoUpdate = false;
    src.computeBoundingSphere();
    parent.add(src);
    return [src];
  }

  const buckets = new Map<number, number[]>();
  const hasColor = src.instanceColor !== null;

  for (let i = 0; i < count; i++) {
    src.getMatrixAt(i, _tmpMat);
    const x = _tmpMat.elements[12];
    const z = _tmpMat.elements[14];
    const cx = Math.floor(x / cellSize);
    const cz = Math.floor(z / cellSize);
    const key = ((cx + 2048) << 12) | ((cz + 2048) & 0xfff);
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(i);
  }

  const out: THREE.InstancedMesh[] = [];
  for (const indices of buckets.values()) {
    const mesh = bag.add(new THREE.InstancedMesh(src.geometry, src.material, indices.length));
    mesh.castShadow = src.castShadow;
    mesh.receiveShadow = src.receiveShadow;
    mesh.renderOrder = src.renderOrder;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let j = 0; j < indices.length; j++) {
      const idx = indices[j];
      src.getMatrixAt(idx, _tmpMat);
      mesh.setMatrixAt(j, _tmpMat);
      const px = _tmpMat.elements[12];
      const py = _tmpMat.elements[13];
      const pz = _tmpMat.elements[14];
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (pz < minZ) minZ = pz;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (pz > maxZ) maxZ = pz;

      if (hasColor) {
        src.getColorAt(idx, _tmpCol);
        mesh.setColorAt(j, _tmpCol);
      }
    }

    const midX = (minX + maxX) * 0.5;
    const midY = (minY + maxY) * 0.5;
    const midZ = (minZ + maxZ) * 0.5;
    let maxR = 0;
    for (let j = 0; j < indices.length; j++) {
      mesh.getMatrixAt(j, _tmpMat);
      _posVec.set(_tmpMat.elements[12] - midX, _tmpMat.elements[13] - midY, _tmpMat.elements[14] - midZ);
      const d = _posVec.length();
      if (d > maxR) maxR = d;
    }

    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(midX, midY, midZ), maxR + padRadius);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    parent.add(mesh);
    out.push(mesh);
  }

  bag.delete(src);
  src.dispose();
  return out;
}

/**
 * Merges static opaque `ShaderMaterial` child meshes under an articulated pivot across distinct
 * `(uBaseColor, uAccentColor, uRimStrength)` values by baking colors/rim into vertex attributes
 * (`USE_VERTEX_ACCENT`), collapsing multi-part procedural wildlife limbs/heads to 1 draw each.
 */
export function consolidatePivotWithVertexAccent(
  root: THREE.Object3D,
  skipNodes: Set<THREE.Object3D>,
  bag: DisposableBag
): number {
  root.updateMatrixWorld(true);
  _invRoot.copy(root.matrixWorld).invert();

  const buckets = new Map<string, MergeBucketEntry[]>();

  root.traverse((obj) => {
    if (obj === root || isSkippedOrDescendant(obj, root, skipNodes)) return;
    const mesh = obj as THREE.Mesh;
    if (
      !mesh.isMesh ||
      (mesh as THREE.InstancedMesh).isInstancedMesh ||
      (mesh as THREE.SkinnedMesh).isSkinnedMesh ||
      Array.isArray(mesh.material) ||
      !mesh.geometry ||
      !mesh.geometry.attributes.position
    ) {
      return;
    }

    const sm = mesh.material as THREE.ShaderMaterial;
    const u = sm.uniforms;
    if (
      !sm.isShaderMaterial ||
      !u ||
      !u.uBaseColor ||
      !u.uAccentColor ||
      !u.uBrushMap ||
      !u.uRimStrength ||
      (u.uUseAlphaMap && (u.uUseAlphaMap.value as number) > 0.5) ||
      (u.uEmissiveStrength && (u.uEmissiveStrength.value as number) > 0.001) ||
      (u.uNightEmissiveBoost && (u.uNightEmissiveBoost.value as number) > 0.001) ||
      (u.uSwayAmount && (u.uSwayAmount.value as number) > 0.001) ||
      (u.uReactHero && (u.uReactHero.value as number) > 0.5)
    ) {
      return;
    }

    const rel = _relMat.multiplyMatrices(_invRoot, mesh.matrixWorld).clone();
    if (rel.determinant() <= 1e-6) return;

    const brushTex = u.uBrushMap.value as THREE.Texture | null;
    const brushId = brushTex ? brushTex.uuid : 'none';
    const brushScale = (u.uBrushScale?.value as number | undefined) ?? 0.35;
    const colorJitter = (u.uColorJitter?.value as number | undefined) ?? 0.091;
    const outlineBoost = (u.uOutlineBoost?.value as number | undefined) ?? 0.0;
    const key = `${brushId}|${sm.side}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${brushScale.toFixed(3)}|${colorJitter.toFixed(3)}|${outlineBoost.toFixed(3)}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push({
      mesh,
      relMatrix: rel,
      castShadow: mesh.castShadow,
      receiveShadow: mesh.receiveShadow,
      renderOrder: mesh.renderOrder,
      material: sm,
    });
  });

  let eliminated = 0;
  for (const entries of buckets.values()) {
    if (entries.length < 2) continue;

    const allHaveIndex = entries.every((e) => e.mesh.geometry.index !== null);
    const prepared: THREE.BufferGeometry[] = [];
    for (let i = 0; i < entries.length; i++) {
      const src = entries[i].mesh.geometry;
      const g = allHaveIndex || src.index === null ? src.clone() : src.toNonIndexed();
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) {
        g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      }
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          g.deleteAttribute(attrName);
        }
      }
      g.applyMatrix4(entries[i].relMatrix);

      const u = (entries[i].material as THREE.ShaderMaterial).uniforms;
      const baseC = u.uBaseColor.value as THREE.Color;
      const accC = u.uAccentColor.value as THREE.Color;
      const rim = u.uRimStrength.value as number;
      const vCount = g.attributes.position.count;
      const baseArr = new Float32Array(vCount * 3);
      const accArr = new Float32Array(vCount * 4);
      for (let v = 0; v < vCount; v++) {
        const i3 = v * 3;
        baseArr[i3] = baseC.r;
        baseArr[i3 + 1] = baseC.g;
        baseArr[i3 + 2] = baseC.b;
        const i4 = v * 4;
        accArr[i4] = accC.r;
        accArr[i4 + 1] = accC.g;
        accArr[i4 + 2] = accC.b;
        accArr[i4 + 3] = rim;
      }
      g.setAttribute('aBaseColor', new THREE.BufferAttribute(baseArr, 3));
      g.setAttribute('aAccentRim', new THREE.BufferAttribute(accArr, 4));
      prepared.push(g);
    }

    const merged = mergeGeometries(prepared, false);
    for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
    if (!merged) continue;

    merged.computeBoundingSphere();
    bag.add(merged);

    const first = entries[0];
    const firstMat = first.material as THREE.ShaderMaterial;
    // Construct directly with shared uniform references so ShaderMaterial.clone() never serializes textures/userData
    const clonedMat = new THREE.ShaderMaterial({
      vertexShader: firstMat.vertexShader,
      fragmentShader: firstMat.fragmentShader,
      side: firstMat.side,
      transparent: firstMat.transparent,
      depthWrite: firstMat.depthWrite,
      depthTest: firstMat.depthTest,
      defines: { ...(firstMat.defines || {}), USE_VERTEX_ACCENT: '' },
      uniforms: { ...firstMat.uniforms },
    });
    bag.add(clonedMat);

    const combined = new THREE.Mesh(merged, clonedMat);
    combined.castShadow = first.castShadow;
    combined.receiveShadow = first.receiveShadow;
    combined.renderOrder = first.renderOrder;
    combined.frustumCulled = true;
    root.add(combined);

    for (let i = 0; i < entries.length; i++) {
      const m = entries[i].mesh;
      m.parent?.remove(m);
    }
    eliminated += entries.length - 1;
  }

  return eliminated;
}
