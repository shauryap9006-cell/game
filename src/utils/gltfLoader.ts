import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';

const GLB_URL_ALIASES: Record<string, string> = {
  '/models/structures/smithy_s3.glb': '/models/structures/smithy.glb',
};

const sharedGltfPromises = new Map<string, Promise<GLTF>>();
const sharedTextureCache = new Map<string, THREE.Texture>();
let probeCanvas: HTMLCanvasElement | null = null;
let sharedRequestsCount = 0;
let deduplicatedTexturesCount = 0;
let aliasedRequestsCount = 0;

export function canonicalizeGltfUrl(url: string): string {
  if (PERF_FLAGS.opt_ktx2_asset_cache && GLB_URL_ALIASES[url]) {
    aliasedRequestsCount++;
    return GLB_URL_ALIASES[url];
  }
  return url;
}

function fingerprintTexture(tex: THREE.Texture): string | null {
  const img = tex.image as { width?: number; height?: number; src?: string } | undefined;
  if (!img || !img.width || !img.height || typeof document === 'undefined') return null;
  if (img.src) return `${img.width}x${img.height}:${img.src}:${tex.colorSpace}`;
  if (!probeCanvas) {
    probeCanvas = document.createElement('canvas');
    probeCanvas.width = 8;
    probeCanvas.height = 8;
  }
  const ctx = probeCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.clearRect(0, 0, 8, 8);
    ctx.drawImage(img as CanvasImageSource, 0, 0, 8, 8);
    const data = ctx.getImageData(0, 0, 8, 8).data;
    let h1 = 2166136261;
    let h2 = 0;
    for (let i = 0; i < data.length; i += 4) {
      h1 ^= (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      h1 = Math.imul(h1, 16777619) >>> 0;
      h2 = ((h2 << 5) - h2 + data[i + 3] + i) | 0;
    }
    return `${img.width}x${img.height}:${h1.toString(16)}:${h2.toString(16)}:${tex.colorSpace}:${tex.flipY ? 1 : 0}`;
  } catch {
    return null;
  }
}

export function deduplicateGltfTextures(root: THREE.Object3D): void {
  if (!PERF_FLAGS.opt_ktx2_asset_cache) return;
  const texKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap'] as const;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i] as unknown as Record<string, unknown>;
      for (const key of texKeys) {
        const tex = m[key] as THREE.Texture | undefined;
        if (!tex || !tex.isTexture) continue;
        const fp = fingerprintTexture(tex);
        if (!fp) continue;
        const cached = sharedTextureCache.get(fp);
        if (cached && cached !== tex) {
          m[key] = cached;
          cached.userData.sharedCached = true;
          tex.dispose();
          deduplicatedTexturesCount++;
        } else if (!cached) {
          tex.userData.sharedCached = true;
          sharedTextureCache.set(fp, tex);
        }
      }
    }
  });
}

/** Creates a GLTFLoader configured with Meshopt decompression for optimized GLB assets. */
export function createConfiguredGltfLoader(): GLTFLoader {
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
}

function markObjectResourcesShared(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) {
      mesh.geometry.userData.sharedCached = true;
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (mat) {
        mat.userData.sharedCached = true;
      }
    }
  });
}

/**
 * Loads a GLB once via canonical URL aliasing, deduplicating embedded GPU textures across
 * models and cloning scene graphs safely per caller.
 */
export function loadSharedGltf(url: string, loader?: GLTFLoader): Promise<GLTF> {
  if (!PERF_FLAGS.opt_ktx2_asset_cache) {
    return (loader ?? createConfiguredGltfLoader()).loadAsync(url);
  }
  const canonical = canonicalizeGltfUrl(url);
  sharedRequestsCount++;
  let pending = sharedGltfPromises.get(canonical);
  if (!pending) {
    const gl = loader ?? createConfiguredGltfLoader();
    pending = gl.loadAsync(canonical).then((gltf) => {
      deduplicateGltfTextures(gltf.scene);
      markObjectResourcesShared(gltf.scene);
      return gltf;
    });
    sharedGltfPromises.set(canonical, pending);
  }
  return pending.then((gltf) => ({
    ...gltf,
    scene: SkeletonUtils.clone(gltf.scene) as THREE.Group,
  }));
}

export function disposeObjectGpuResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry && !mesh.geometry.userData?.sharedCached) {
      mesh.geometry.dispose();
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat || mat.userData?.sharedCached) continue;
      const m = mat as unknown as Record<string, unknown>;
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
        const tex = m[k] as THREE.Texture | undefined;
        if (tex && tex.isTexture && !tex.userData?.sharedCached) {
          tex.dispose();
        }
      }
      mat.dispose();
    }
  });
}

export function getAssetCacheStats(): {
  cachedGltfs: number;
  cachedUniqueTextures: number;
  deduplicatedTextures: number;
  aliasedRequests: number;
  sharedRequests: number;
} {
  return {
    cachedGltfs: sharedGltfPromises.size,
    cachedUniqueTextures: sharedTextureCache.size,
    deduplicatedTextures: deduplicatedTexturesCount,
    aliasedRequests: aliasedRequestsCount,
    sharedRequests: sharedRequestsCount,
  };
}
