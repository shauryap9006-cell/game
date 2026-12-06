import * as THREE from 'three';
import {
  BiomeWeights,
  WATER_LEVEL,
  WORLD_HALF,
  createTerrainSampleScratch,
  sampleTerrainInto,
} from '../utils/noise';
import { SeededRandom } from '../utils/random';

export type FlowerSpecies = 'cosmos' | 'sunflower' | 'bluebell' | 'lavender' | 'poppy';

export const COL_MEADOW = new THREE.Color('#80b83a');
export const COL_EMERALD = new THREE.Color('#2f7841');
export const COL_AUTUMN = new THREE.Color('#c97a2e');
export const COL_MYSTICAL = new THREE.Color('#3b6e8c');
export const COL_LAVENDER = new THREE.Color('#7861ad');
export const COL_HIGHLAND = new THREE.Color('#5f8769');
export const COL_SAKURA = new THREE.Color('#88b36b');

export const SPECIES_PALETTES: Record<FlowerSpecies, Record<BiomeWeights['dominant'], readonly number[]>> = {
  cosmos: {
    meadow: [0xf78bb2, 0xfff8ea, 0xffb3c8, 0xffd766, 0xf26d95],
    emerald: [0xfff6e5, 0xf7b8d0, 0xffe48f, 0xd9f5d0],
    autumn: [0xfff0d4, 0xf7a75c, 0xf27d52, 0xffcf6b],
    mystical: [0xe6d4ff, 0x9ef0eb, 0xf5a8de, 0xfff2fc],
    lavender: [0xf5e8ff, 0xe2a8f5, 0xfff7ee, 0xc79ef7],
    highland: [0xf4f7ff, 0xc7dcff, 0xffe99c],
    sakura: [0xffb7d5, 0xffe6f2, 0xf582b4, 0xfff6fa],
  },
  sunflower: {
    meadow: [0xffc72c, 0xffda47, 0xf5a41d, 0xffb724],
    emerald: [0xf5c838, 0xffe066, 0xe8a825],
    autumn: [0xf59d1a, 0xeb7823, 0xffc736, 0xd9611e],
    mystical: [0xf7d863, 0xffea8a],
    lavender: [0xffd04d, 0xf7b63b],
    highland: [0xffcf45, 0xf2b12e],
    sakura: [0xffd459, 0xffe380],
  },
  bluebell: {
    meadow: [0x5b89f7, 0x7aa4ff, 0x4b6ee3, 0x96b9ff],
    emerald: [0x4c78f0, 0x6c96ff, 0x3b62d6, 0x8cb8ff],
    autumn: [0x6a86e8, 0x8ca2f5],
    mystical: [0x47f0df, 0x6bb0ff, 0x9978ff, 0x70f5ea],
    lavender: [0x7685f7, 0x988cff, 0x6270e6],
    highland: [0x6ca2ff, 0xa8caff, 0x5280e8],
    sakura: [0x829eff, 0xb0b8ff],
  },
  lavender: {
    meadow: [0x8c6be8, 0xa988f5, 0x7454cf],
    emerald: [0x7f65d9, 0x9c82eb],
    autumn: [0x8e67c9, 0xa67dd9],
    mystical: [0x9f6ef5, 0xc78cff, 0x7c70f0],
    lavender: [0x815ce6, 0xa67ff7, 0x6743c4, 0xc8a3ff, 0x946ef0],
    highland: [0x8f74e0, 0xb294f2, 0x775cc7],
    sakura: [0xb485ed, 0xd4a6fa, 0x996ee0],
  },
  poppy: {
    meadow: [0xf24738, 0xff6e3b, 0xffc238, 0xeb3630, 0xfff0d1],
    emerald: [0xed493b, 0xf7794a, 0xfff2dc],
    autumn: [0xe8482c, 0xf57d27, 0xffb336, 0xc93524],
    mystical: [0xf7edf7, 0xd696f2, 0xff9ec8],
    lavender: [0xf77ca4, 0xffb8cf, 0xf55b6c],
    highland: [0xf54e3d, 0xffda59, 0xf7f9ff, 0xff8247],
    sakura: [0xff82a9, 0xffb5cb, 0xf75976, 0xfff2f7],
  },
};

export function createTileRng(tx: number, tz: number, salt: number): SeededRandom {
  let h = (Math.imul(tx, 374761393) + Math.imul(tz, 668265263) + salt) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  const rng = new SeededRandom(((h ^ (h >>> 16)) >>> 0) || 1);
  rng.next();
  return rng;
}

export function getSpeciesAffinity(species: FlowerSpecies, b: BiomeWeights): number {
  switch (species) {
    case 'cosmos':
      return b.meadow * 1.0 + b.sakura * 1.0 + b.emerald * 0.62 + b.lavender * 0.45 + b.autumn * 0.42 + b.highland * 0.38 + b.mystical * 0.25;
    case 'sunflower':
      return b.meadow * 0.96 + b.autumn * 1.0 + b.highland * 0.42 + b.sakura * 0.24 + b.emerald * 0.16;
    case 'bluebell':
      return b.emerald * 1.0 + b.mystical * 1.0 + b.highland * 0.78 + b.meadow * 0.52 + b.lavender * 0.42 + b.sakura * 0.28;
    case 'lavender':
      return b.lavender * 1.0 + b.mystical * 0.66 + b.highland * 0.60 + b.meadow * 0.40 + b.sakura * 0.48;
    case 'poppy':
      return b.meadow * 0.92 + b.autumn * 0.95 + b.highland * 0.85 + b.sakura * 0.52 + b.emerald * 0.36 + b.lavender * 0.25 + b.mystical * 0.20;
  }
}

export function isInsideSiteFloors(x: number, z: number, pad: number, siteFloors: Float32Array): boolean {
  for (let i = 0; i < siteFloors.length; i += 3) {
    const dx = x - siteFloors[i];
    const dz = z - siteFloors[i + 1];
    const r = siteFloors[i + 2] + pad;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

export interface GrassChunkBuildInput {
  tx: number;
  tz: number;
  tileSize: number;
  perChunk: number;
  saltOffset: number;
  farBoostXZ: number;
  farBoostY: number;
  siteFloors: Float32Array;
  mowPatches: Float32Array; // [x, z, rSq, ...]
}

export interface FlowerChunkBuildInput {
  species: FlowerSpecies;
  minScale: number;
  maxScale: number;
  tx: number;
  tz: number;
  tileSize: number;
  perChunk: number;
  scaleBoost: number;
  saltOffset: number;
}

export interface ChunkBuildResult {
  vis: number;
  minY: number;
  maxY: number;
}

const _pos = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _color = new THREE.Color();
const _sample = createTerrainSampleScratch();

export function buildGrassChunkArrays(
  inp: GrassChunkBuildInput,
  matricesOut: Float32Array,
  colorsOut: Float32Array
): ChunkBuildResult {
  const cx = (inp.tx + 0.5) * inp.tileSize;
  const cz = (inp.tz + 0.5) * inp.tileSize;
  const tileRng = createTileRng(inp.tx, inp.tz, inp.saltOffset);
  let vis = 0;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < inp.perChunk; i++) {
    const lx = (tileRng.next() - 0.5) * inp.tileSize;
    const lz = (tileRng.next() - 0.5) * inp.tileSize;
    const wx = cx + lx;
    const wz = cz + lz;

    if (Math.abs(wx) > WORLD_HALF - 18 || Math.abs(wz) > WORLD_HALF - 18) continue;
    const s = sampleTerrainInto(wx, wz, _sample);
    if (
      s.height < WATER_LEVEL + 0.08 ||
      s.streamMask > 0.56 ||
      s.pathMask > 0.84 ||
      s.rockiness > 0.90 ||
      isInsideSiteFloors(wx, wz, -0.35, inp.siteFloors)
    ) {
      continue;
    }

    const yaw = tileRng.next() * Math.PI * 2;
    const tiltX = (tileRng.next() - 0.5) * 0.22;
    const tiltZ = (tileRng.next() - 0.5) * 0.22;
    const sXZ = (0.92 + tileRng.next() * 0.32) * inp.farBoostXZ;
    const sY = (0.94 + tileRng.next() * 0.44) * inp.farBoostY;
    const hueShift = (tileRng.next() - 0.5) * 0.096;

    let mowed = false;
    for (let m = 0; m < inp.mowPatches.length; m += 3) {
      const mdx = wx - inp.mowPatches[m];
      const mdz = wz - inp.mowPatches[m + 1];
      if (mdx * mdx + mdz * mdz < inp.mowPatches[m + 2]) {
        mowed = true;
        break;
      }
    }
    if (mowed) continue;

    const pathScale = s.pathMask > 0.45 ? Math.max(0.46, 1 - (s.pathMask - 0.45) * 1.25) : 1.0;
    const slopeScale = s.rockiness > 0.68 ? Math.max(0.50, 1 - (s.rockiness - 0.68) * 1.45) : 1.0;
    const edgeScale = pathScale * slopeScale;
    const py = s.height - 0.045;

    _pos.set(lx, py, lz);
    _quat.setFromEuler(_euler.set(tiltX, yaw, tiltZ));
    _scale.set(sXZ * edgeScale, sY * edgeScale, sXZ * edgeScale);
    _mat.compose(_pos, _quat, _scale);
    _mat.toArray(matricesOut, vis * 16);

    const b = s.biome;
    _color.setRGB(
      COL_MEADOW.r * b.meadow + COL_EMERALD.r * b.emerald + COL_AUTUMN.r * b.autumn + COL_MYSTICAL.r * b.mystical + COL_LAVENDER.r * b.lavender + COL_HIGHLAND.r * b.highland + COL_SAKURA.r * b.sakura,
      COL_MEADOW.g * b.meadow + COL_EMERALD.g * b.emerald + COL_AUTUMN.g * b.autumn + COL_MYSTICAL.g * b.mystical + COL_LAVENDER.g * b.lavender + COL_HIGHLAND.g * b.highland + COL_SAKURA.g * b.sakura,
      COL_MEADOW.b * b.meadow + COL_EMERALD.b * b.emerald + COL_AUTUMN.b * b.autumn + COL_MYSTICAL.b * b.mystical + COL_LAVENDER.b * b.lavender + COL_HIGHLAND.b * b.highland + COL_SAKURA.b * b.sakura
    );
    _color.offsetHSL(hueShift, 0.04, hueShift * 1.4);
    const cOff = vis * 3;
    colorsOut[cOff] = _color.r;
    colorsOut[cOff + 1] = _color.g;
    colorsOut[cOff + 2] = _color.b;

    if (py < minY) minY = py;
    if (py + 0.85 * sY * edgeScale > maxY) maxY = py + 0.85 * sY * edgeScale;
    vis++;
  }

  return { vis, minY, maxY };
}

export function buildFlowerChunkArrays(
  inp: FlowerChunkBuildInput,
  matricesOut: Float32Array,
  petalColorsOut: Float32Array,
  stemColorsOut: Float32Array
): ChunkBuildResult {
  const cx = (inp.tx + 0.5) * inp.tileSize;
  const cz = (inp.tz + 0.5) * inp.tileSize;
  const tileRng = createTileRng(inp.tx, inp.tz, inp.saltOffset);
  let vis = 0;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < inp.perChunk; i++) {
    const lx = (tileRng.next() - 0.5) * inp.tileSize;
    const lz = (tileRng.next() - 0.5) * inp.tileSize;
    const wx = cx + lx;
    const wz = cz + lz;
    if (Math.abs(wx) > WORLD_HALF - 20 || Math.abs(wz) > WORLD_HALF - 20) continue;

    const s = sampleTerrainInto(wx, wz, _sample);
    if (s.height < WATER_LEVEL + 0.18 || s.streamMask > 0.42 || s.pathMask > 0.62 || s.rockiness > 0.72) {
      continue;
    }

    const affinity = getSpeciesAffinity(inp.species, s.biome);
    const seed = Math.floor(tileRng.next() * 10000);
    const hash = ((seed * 73 + Math.abs(inp.tx * 31 + inp.tz * 17 + i * 7)) % 100) / 100;
    if (hash > Math.min(1.0, affinity)) continue;

    const yaw = tileRng.next() * Math.PI * 2;
    const tiltX = (tileRng.next() - 0.5) * 0.16;
    const tiltZ = (tileRng.next() - 0.5) * 0.16;
    const sc = (inp.minScale + tileRng.next() * (inp.maxScale - inp.minScale)) * inp.scaleBoost;
    const fEdge = s.pathMask > 0.25 ? 0.72 : 1.0;
    const py = s.height - 0.025;

    _pos.set(lx, py, lz);
    _quat.setFromEuler(_euler.set(tiltX, yaw, tiltZ));
    _scale.setScalar(sc * fEdge);
    _mat.compose(_pos, _quat, _scale);
    _mat.toArray(matricesOut, vis * 16);

    const pal = SPECIES_PALETTES[inp.species][s.biome.dominant];
    const hex = pal[seed % pal.length];
    _color.setHex(hex).offsetHSL(((seed % 11) - 5) * 0.004, 0, 0.01);
    const cOff = vis * 3;
    petalColorsOut[cOff] = _color.r;
    petalColorsOut[cOff + 1] = _color.g;
    petalColorsOut[cOff + 2] = _color.b;

    if (inp.species === 'lavender') {
      stemColorsOut[cOff] = 0.84;
      stemColorsOut[cOff + 1] = 0.96;
      stemColorsOut[cOff + 2] = 0.88;
    } else {
      const gShift = ((seed % 9) - 4) * 0.025;
      stemColorsOut[cOff] = 0.95 + gShift;
      stemColorsOut[cOff + 1] = 1.0 + gShift * 0.5;
      stemColorsOut[cOff + 2] = 0.92;
    }

    if (py < minY) minY = py;
    if (py + 1.1 * sc > maxY) maxY = py + 1.1 * sc;
    vis++;
  }

  return { vis, minY, maxY };
}
