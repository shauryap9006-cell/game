import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { TERRAIN_FRAGMENT_SHADER, TERRAIN_VERTEX_SHADER } from '../shaders/terrain.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { WORLD_SIZE, getTerrainNormal, sampleTerrain } from '../utils/noise';
import { DisposableBag } from './sharedMesh';

const CHUNK_GRID = 6;
const CHUNK_SIZE = WORLD_SIZE / CHUNK_GRID; // 200m per chunk over 1200x1200

/**
 * 6x6 frustum-culled terrain chunk grid spanning 1,200 x 1,200 world units with
 * seamless analytical boundary normals across every chunk edge and LOD transition.
 */
export class PaintedTerrain {
  public readonly group = new THREE.Group();
  public readonly material: THREE.ShaderMaterial;
  private readonly bag = new DisposableBag();

  constructor(scene: THREE.Scene, shared: SharedPainterlyUniforms, brushes: BrushTextureSet) {
    const terrainDefines: Record<string, string> = {};
    if (PERF_FLAGS.opt_baked_brush_derivatives) terrainDefines.USE_BAKED_DERIV = '';
    if (PERF_FLAGS.feat_water_wetness_underwater) terrainDefines.USE_WATER_WETNESS = '';
    this.material = this.bag.add(
      new THREE.ShaderMaterial({
        defines: Object.keys(terrainDefines).length > 0 ? terrainDefines : undefined,
        uniforms: {
          uImpastoMap: { value: brushes.impastoMap },
          uBarkMap: { value: brushes.barkSmearMap },
          uBrushDerivMap: { value: brushes.brushDerivMap },
          uTime: shared.uTime,
          uSunDir: shared.uSunDir,
          uSunColor: shared.uSunColor,
          uShadowTint: shared.uShadowTint,
          uSkyColor: shared.uSkyColor,
          uFogColor: shared.uFogColor,
          uSunGlowColor: shared.uSunGlowColor,
          uFogDensity: shared.uFogDensity,
          uNightFactor: shared.uNightFactor,
          uShimmerStrength: shared.uShimmerStrength,
          uWindDir: shared.uWindDir,
          uHeroPos: shared.uHeroPos,
        },
        vertexShader: TERRAIN_VERTEX_SHADER,
        fragmentShader: TERRAIN_FRAGMENT_SHADER,
      })
    );

    const tmpN = { x: 0, y: 1, z: 0 };

    for (let gz = 0; gz < CHUNK_GRID; gz++) {
      for (let gx = 0; gx < CHUNK_GRID; gx++) {
        const isInner = gx >= 1 && gx <= CHUNK_GRID - 2 && gz >= 1 && gz <= CHUNK_GRID - 2;
        const segs = isInner ? 84 : 48; // ~2.38m inner detail, lighter rim chunks
        const cx = (gx - (CHUNK_GRID - 1) * 0.5) * CHUNK_SIZE;
        const cz = (gz - (CHUNK_GRID - 1) * 0.5) * CHUNK_SIZE;

        const geo = this.bag.add(new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, segs, segs));
        geo.rotateX(-Math.PI / 2);

        const pos = geo.attributes.position as THREE.BufferAttribute;
        const normAttr = geo.attributes.normal as THREE.BufferAttribute;
        const stride = segs + 1;
        const count = pos.count;
        const biomeArr = new Float32Array(count * 4);
        const biomeExtArr = new Float32Array(count * 4);
        const masksArr = new Float32Array(count * 4);
        const heights = new Float32Array(count);

        for (let i = 0; i < count; i++) {
          const wx = cx + pos.getX(i);
          const wz = cz + pos.getZ(i);
          const sample = sampleTerrain(wx, wz);
          heights[i] = sample.height;
          pos.setY(i, sample.height);

          const i4 = i * 4;
          biomeArr[i4] = sample.biome.meadow;
          biomeArr[i4 + 1] = sample.biome.emerald;
          biomeArr[i4 + 2] = sample.biome.autumn;
          biomeArr[i4 + 3] = sample.biome.mystical;

          biomeExtArr[i4] = sample.biome.lavender;
          biomeExtArr[i4 + 1] = sample.biome.highland;
          biomeExtArr[i4 + 2] = sample.biome.sakura;
          biomeExtArr[i4 + 3] = 0;

          masksArr[i4] = sample.pathMask;
          masksArr[i4 + 1] = sample.streamMask;
          masksArr[i4 + 2] = sample.leafLitterMask;
          masksArr[i4 + 3] = sample.rockiness;
        }

        const step = CHUNK_SIZE / segs;
        for (let iz = 0; iz <= segs; iz++) {
          for (let ix = 0; ix <= segs; ix++) {
            const idx = iz * stride + ix;
            if (ix === 0 || ix === segs || iz === 0 || iz === segs) {
              // Seamless exact analytical normal across adjacent chunk boundaries & LOD edges
              getTerrainNormal(cx + pos.getX(idx), cz + pos.getZ(idx), tmpN);
              normAttr.setXYZ(idx, tmpN.x, tmpN.y, tmpN.z);
            } else {
              const hL = heights[idx - 1];
              const hR = heights[idx + 1];
              const hD = heights[idx - stride];
              const hU = heights[idx + stride];
              const nx = hL - hR;
              const ny = 2 * step;
              const nz = hD - hU;
              const inv = 1 / Math.hypot(nx, ny, nz);
              normAttr.setXYZ(idx, nx * inv, ny * inv, nz * inv);
            }
          }
        }
        normAttr.needsUpdate = true;

        geo.setAttribute('aBiome', new THREE.BufferAttribute(biomeArr, 4));
        geo.setAttribute('aBiomeExt', new THREE.BufferAttribute(biomeExtArr, 4));
        geo.setAttribute('aMasks', new THREE.BufferAttribute(masksArr, 4));
        geo.computeBoundingBox();
        geo.computeBoundingSphere();

        const chunk = new THREE.Mesh(geo, this.material);
        chunk.position.set(cx, 0, cz);
        chunk.matrixAutoUpdate = false;
        chunk.updateMatrix();
        chunk.receiveShadow = !PERF_FLAGS.opt_shadow_cull_cache;
        this.group.add(chunk);
      }
    }

    this.group.matrixAutoUpdate = false;
    this.group.updateMatrix();
    scene.add(this.group);
  }

  public dispose(): void {
    this.bag.dispose();
  }
}
