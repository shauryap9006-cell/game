import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import { WATER_RENDER_LAYER, WaterSharedTargets } from '../core/postprocess';
import { QualityPreset, SmartSeatAnchor } from '../core/types';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import {
  WAKE_SIM_FRAGMENT_SHADER,
  WAKE_SIM_VERTEX_SHADER,
  WATERFALL_FRAGMENT_SHADER,
  WATERFALL_MIST_FRAGMENT_SHADER,
  WATERFALL_MIST_VERTEX_SHADER,
  WATERFALL_VERTEX_SHADER,
  WATER_FRAGMENT_SHADER,
  WATER_VERTEX_SHADER,
} from '../shaders/water.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import {
  BRIDGE_ARCH_HEIGHT,
  BRIDGE_HALF_WIDTH,
  BRIDGE_SPAN,
  BRIDGE_Z,
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
  PIER_HALF_WIDTH,
  PIER_X_END,
  PIER_X_START,
  PIER_Z,
  WATER_LEVEL,
  getCreekSteppingStoneCoords,
  getSakuraCausewayStoneCoords,
  getStreamCenterX,
  getTerrainHeight,
} from '../utils/noise';
import { consolidateStaticMeshesByMaterial } from './batchUtils';
import { DisposableBag, addPaintedMesh, createChiseledRockGeometry, createPleatedLatheGeometry } from './sharedMesh';

interface RippleRingMeta {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  phase: number;
}

interface KoiMeta {
  centerX: number;
  centerZ: number;
  radiusX: number;
  radiusZ: number;
  speed: number;
  phase: number;
  leapOffset: number;
}

/**
 * Hand-painted stream, Whispering Pond, 3-layer cascading Waterfall ribbons,
 * arched wooden footbridge, stepping stones, Mirror Lake dock, wooden rowboat,
 * and Sakura Sanctuary causeway across the 1.2 km valley.
 */
export class PaintedWaterSystem {
  public readonly group = new THREE.Group();
  public readonly smartSeats: SmartSeatAnchor[] = [];
  private readonly bag = new DisposableBag();
  private readonly splashSprites: THREE.InstancedMesh;
  private readonly splashMeta: Array<{ baseAngle: number; phase: number; radius: number; speed: number }> = [];
  private readonly lilyPads: Array<{ mesh: THREE.Object3D; baseY: number; phase: number }> = [];
  private readonly ripples: RippleRingMeta[] = [];
  private koiInst: THREE.InstancedMesh | null = null;
  private readonly koiList: KoiMeta[] = [];
  private rowboatGroup: THREE.Group | null = null;
  private readonly waterfallMeshes: THREE.Mesh[] = [];
  private readonly waterMaterials: THREE.ShaderMaterial[] = [];
  private readonly depthConsumerMaterials: THREE.ShaderMaterial[] = [];
  private readonly waterfallMaterials: THREE.ShaderMaterial[] = [];
  private mistMat: THREE.ShaderMaterial | null = null;
  private plungeBoilMesh: THREE.Mesh | null = null;
  private splashMaxCount = 48;
  private readonly _dummy = new THREE.Object3D();
  private readonly _tmpClearColor = new THREE.Color();
  private wakeRTs: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private wakeReadIdx = 0;
  private wakeCleared = false;
  private wakeAnchorX = 0;
  private wakeAnchorZ = 0;
  private wakeScene: THREE.Scene | null = null;
  private wakeCam: THREE.OrthographicCamera | null = null;
  private wakeMat: THREE.ShaderMaterial | null = null;
  private readonly koiWorldPos: Array<{ x: number; z: number }> = [];

  constructor(scene: THREE.Scene, shared: SharedPainterlyUniforms, brushes: BrushTextureSet) {
    const fallbackFlow = this.bag.add(
      new THREE.DataTexture(new Uint8Array([128, 255, 140, 255]), 1, 1, THREE.RGBAFormat)
    );
    fallbackFlow.flipY = false;
    fallbackFlow.colorSpace = THREE.NoColorSpace;
    fallbackFlow.needsUpdate = true;

    const fallbackNorm = this.bag.add(
      new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, THREE.RGBAFormat)
    );
    fallbackNorm.flipY = false;
    fallbackNorm.colorSpace = THREE.NoColorSpace;
    fallbackNorm.needsUpdate = true;

    const usePhysical = PERF_FLAGS.feat_water_refraction_absorption;
    const useReflFoam = PERF_FLAGS.feat_water_reflections_foam_wakes;
    const flowBounds = new THREE.Vector4(-20.0, -45.0, 1.0 / 330.0, 1.0 / 370.0);
    const wakeBounds = new THREE.Vector4(-16.0, -16.0, 1.0 / 32.0, 1.0 / 32.0);
    const waterMat = this.bag.add(
      new THREE.ShaderMaterial({
        uniforms: {
          uImpastoMap: { value: brushes.impastoMap },
          tFlowSdfMap: { value: fallbackFlow },
          tNormalMapA: { value: fallbackNorm },
          tNormalMapB: { value: fallbackNorm },
          tOpaqueColor: { value: null },
          tOpaqueDepth: { value: null },
          tSkyCube: { value: null },
          tWakeMap: { value: fallbackFlow },
          uFlowBounds: { value: flowBounds },
          uWakeBounds: { value: wakeBounds },
          uScreenSize: { value: new THREE.Vector2(1280, 720) },
          uCameraNear: { value: 0.15 },
          uCameraFar: { value: 1050.0 },
          uHasOpaqueCopy: { value: 0.0 },
          uUseFlowMap: { value: PERF_FLAGS.feat_water_scene_copy ? 1.0 : 0.0 },
          uUsePhysicalOptics: { value: usePhysical ? 1.0 : 0.0 },
          uUseSkyCube: { value: 0.0 },
          uUseWakeSim: { value: 0.0 },
          uUseReflFoam: { value: useReflFoam ? 1.0 : 0.0 },
          uDiscardInLake: { value: usePhysical ? 1.0 : 0.0 },
          uTime: shared.uTime,
          uFlowSpeed: { value: 1.15 },
          uIsWaterfall: { value: 0.0 },
          uSunDir: shared.uSunDir,
          uSunColor: shared.uSunColor,
          uSkyColor: shared.uSkyColor,
          uFogColor: shared.uFogColor,
          uSunGlowColor: shared.uSunGlowColor,
          uFogDensity: shared.uFogDensity,
          uNightFactor: shared.uNightFactor,
        },
        vertexShader: WATER_VERTEX_SHADER,
        fragmentShader: WATER_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        side: usePhysical ? THREE.DoubleSide : THREE.FrontSide,
      })
    );
    const lakeMat = this.bag.add(waterMat.clone());
    lakeMat.uniforms.uFlowSpeed.value = 0.24;
    lakeMat.uniforms.uDiscardInLake.value = 0.0;
    lakeMat.uniforms.uFlowBounds.value = flowBounds;
    lakeMat.uniforms.uWakeBounds.value = wakeBounds;
    lakeMat.uniforms.uTime = shared.uTime;
    lakeMat.uniforms.uSunDir = shared.uSunDir;
    lakeMat.uniforms.uSunColor = shared.uSunColor;
    lakeMat.uniforms.uSkyColor = shared.uSkyColor;
    lakeMat.uniforms.uFogColor = shared.uFogColor;
    lakeMat.uniforms.uSunGlowColor = shared.uSunGlowColor;
    lakeMat.uniforms.uFogDensity = shared.uFogDensity;
    lakeMat.uniforms.uNightFactor = shared.uNightFactor;
    this.waterMaterials.push(waterMat, lakeMat);

    if (useReflFoam) {
      const wakeOpts: THREE.RenderTargetOptions = {
        format: THREE.RGBAFormat,
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
      };
      const rtA = this.bag.add(new THREE.WebGLRenderTarget(128, 128, wakeOpts));
      const rtB = this.bag.add(new THREE.WebGLRenderTarget(128, 128, wakeOpts));
      this.wakeRTs = [rtA, rtB];
      this.wakeScene = new THREE.Scene();
      this.wakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const quadGeo = this.bag.add(new THREE.PlaneGeometry(2, 2));
      this.wakeMat = this.bag.add(
        new THREE.ShaderMaterial({
          uniforms: {
            tPrevWake: { value: rtA.texture },
            uShiftUv: { value: new THREE.Vector2(0, 0) },
            uTexelStep: { value: 1.0 / 128.0 },
            uDamping: { value: 0.968 },
            uHeroLocalUv: { value: new THREE.Vector2(0.5, 0.5) },
            uHeroImpulse: { value: 0.0 },
            uPlungeLocalUv: { value: new THREE.Vector2(-10, -10) },
            uPlungeStrength: { value: 0.0 },
            uKoiUv0: { value: new THREE.Vector2(-10, -10) },
            uKoiUv1: { value: new THREE.Vector2(-10, -10) },
            uKoiActive0: { value: 0.0 },
            uKoiActive1: { value: 0.0 },
            uTime: shared.uTime,
          },
          vertexShader: WAKE_SIM_VERTEX_SHADER,
          fragmentShader: WAKE_SIM_FRAGMENT_SHADER,
          depthTest: false,
          depthWrite: false,
        })
      );
      this.wakeScene.add(new THREE.Mesh(quadGeo, this.wakeMat));
    }

    if (PERF_FLAGS.feat_water_scene_copy && typeof window !== 'undefined') {
      const texLoader = new THREE.TextureLoader();
      texLoader.load('/textures/water/river_flow_sdf.png', (tex) => {
        tex.flipY = false;
        tex.colorSpace = THREE.NoColorSpace;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        tex.needsUpdate = true;
        this.bag.add(tex);
        for (const m of this.waterMaterials) {
          m.uniforms.tFlowSdfMap.value = tex;
        }
      });
      if (usePhysical) {
        const loadWaterNorm = (url: string, key: 'tNormalMapA' | 'tNormalMapB') => {
          texLoader.load(url, (tex) => {
            tex.flipY = false;
            tex.colorSpace = THREE.NoColorSpace;
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.RepeatWrapping;
            tex.minFilter = THREE.LinearMipmapLinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = true;
            tex.anisotropy = 4;
            tex.needsUpdate = true;
            this.bag.add(tex);
            for (const m of this.waterMaterials) {
              m.uniforms[key].value = tex;
            }
          });
        };
        loadWaterNorm('/textures/water/water_normal_a.png', 'tNormalMapA');
        loadWaterNorm('/textures/water/water_normal_b.png', 'tNormalMapB');
      }
      if (PERF_FLAGS.feat_waterfall_multilayer_mist) {
        texLoader.load('/textures/water/waterfall_streaks.png', (tex) => {
          tex.flipY = false;
          tex.colorSpace = THREE.NoColorSpace;
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = true;
          tex.needsUpdate = true;
          this.bag.add(tex);
          for (const wfMat of this.waterfallMaterials) {
            if (wfMat.uniforms.tWaterfallStreaks) {
              wfMat.uniforms.tWaterfallStreaks.value = tex;
            }
            if (wfMat.uniforms.uUseStreaksMap) {
              wfMat.uniforms.uUseStreaksMap.value = 1.0;
            }
          }
        });
        texLoader.load('/textures/vfx/mist_atlas.png', (tex) => {
          tex.flipY = false;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = true;
          tex.needsUpdate = true;
          this.bag.add(tex);
          if (this.mistMat) {
            this.mistMat.uniforms.tMistAtlas.value = tex;
          }
        });
      }
    }

    // Spline-aligned stream ribbon: channel-fitted on narrow bends, widened smoothly around Whispering Pond
    const streamGeo = this.bag.add(
      PERF_FLAGS.feat_water_scene_copy
        ? new THREE.PlaneGeometry(1.0, 356.0, 48, 240)
        : new THREE.PlaneGeometry(78, 450, 56, 180)
    );
    streamGeo.rotateX(-Math.PI / 2);
    const pos = streamGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const uNorm = pos.getX(i);
      const rawZ = pos.getZ(i);
      const lz = PERF_FLAGS.feat_water_scene_copy ? rawZ + 142.0 : rawZ + 115.0; // [-36..+320] when enabled
      const centerX = getStreamCenterX(lz);
      let worldX = centerX + uNorm;
      if (PERF_FLAGS.feat_water_scene_copy) {
        // Widen smoothly around Whispering Pond (20..62 around z=-18) so the entire pond + stream fit seamlessly
        const pondWiden = Math.exp(-Math.pow((lz + 18.0) / 16.0, 2.0));
        const halfWidth = 17.5 + pondWiden * 14.5;
        worldX = centerX + uNorm * halfWidth * 2.0 - pondWiden * 4.5;
      }
      pos.setXYZ(i, worldX, WATER_LEVEL, lz);
    }
    streamGeo.computeVertexNormals();
    const waterMesh = new THREE.Mesh(streamGeo, waterMat);
    waterMesh.renderOrder = 2;
    if (PERF_FLAGS.feat_water_scene_copy) waterMesh.layers.set(WATER_RENDER_LAYER);
    this.group.add(waterMesh);

    // Wide painted Mirror Lake sheet surrounding Sakura Sanctuary Island
    const lakeGeo = this.bag.add(new THREE.CircleGeometry(66, PERF_FLAGS.feat_water_scene_copy ? 72 : 64));
    lakeGeo.rotateX(-Math.PI / 2);
    const lakeMesh = new THREE.Mesh(lakeGeo, lakeMat);
    lakeMesh.position.set(LAKE_CENTER_X, usePhysical ? WATER_LEVEL : WATER_LEVEL + 0.004, LAKE_CENTER_Z);
    lakeMesh.renderOrder = 2;
    if (PERF_FLAGS.feat_water_scene_copy) lakeMesh.layers.set(WATER_RENDER_LAYER);
    this.group.add(lakeMesh);

    this.buildWaterfallAmphitheater(shared, brushes);
    this.buildSteppingStones(shared, brushes);
    this.buildArchedFootbridge(shared, brushes);
    this.buildMirrorLakePierAndBoat(shared, brushes);
    this.buildPondLilies(shared, brushes);
    this.buildPondKoi(shared, brushes);

    const useMultiMist = PERF_FLAGS.feat_waterfall_multilayer_mist;
    const puffGeo = this.bag.add(new THREE.PlaneGeometry(1.45, 1.45));
    const puffCount = useMultiMist ? 48 : 28;
    this.splashMaxCount = puffCount;
    let puffMat: THREE.Material;
    if (useMultiMist) {
      const mistParams = new Float32Array(puffCount * 4);
      for (let i = 0; i < puffCount; i++) {
        mistParams[i * 4 + 0] = (i * 5) % 16;
        mistParams[i * 4 + 1] = (i * 0.37) % 1;
        mistParams[i * 4 + 2] = 0.72 + ((i * 7) % 5) * 0.08;
        mistParams[i * 4 + 3] = (i * 1.13) % (Math.PI * 2);
      }
      puffGeo.setAttribute('aMistParam', new THREE.InstancedBufferAttribute(mistParams, 4));
      this.mistMat = this.bag.add(
        new THREE.ShaderMaterial({
          uniforms: {
            tMistAtlas: { value: brushes.softParticleMap },
            tOpaqueDepth: { value: null },
            uScreenSize: { value: new THREE.Vector2(1280, 720) },
            uCameraNear: { value: 0.15 },
            uCameraFar: { value: 1050.0 },
            uHasOpaqueCopy: { value: 0.0 },
            uTime: shared.uTime,
            uPlungeCenter: { value: new THREE.Vector3(47.4, WATER_LEVEL + 0.15, -22.6) },
            uSunColor: shared.uSunColor,
            uSkyColor: shared.uSkyColor,
            uFogColor: shared.uFogColor,
            uNightFactor: shared.uNightFactor,
          },
          vertexShader: WATERFALL_MIST_VERTEX_SHADER,
          fragmentShader: WATERFALL_MIST_FRAGMENT_SHADER,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      this.depthConsumerMaterials.push(this.mistMat);
      puffMat = this.mistMat;
    } else {
      puffMat = this.bag.add(
        new THREE.MeshBasicMaterial({
          map: brushes.softParticleMap,
          color: 0xeef8ff,
          transparent: true,
          opacity: 0.42,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
    }

    this.splashSprites = new THREE.InstancedMesh(puffGeo, puffMat, puffCount);
    if (PERF_FLAGS.opt_draw_batching_culling) {
      this.splashSprites.boundingSphere = new THREE.Sphere(new THREE.Vector3(47.4, WATER_LEVEL + 1.5, -22.6), 11.0);
      this.splashSprites.frustumCulled = true;
      this.splashSprites.matrixAutoUpdate = false;
    } else {
      this.splashSprites.frustumCulled = false;
    }
    this.splashSprites.renderOrder = 5;
    if (PERF_FLAGS.feat_water_scene_copy) this.splashSprites.layers.set(WATER_RENDER_LAYER);
    for (let i = 0; i < puffCount; i++) {
      this.splashMeta.push({
        baseAngle: (i / puffCount) * Math.PI * 2,
        phase: (i * 0.37) % 1,
        radius: 0.8 + (i % 6) * 0.72,
        speed: 0.34 + (i % 5) * 0.09,
      });
    }
    this.group.add(this.splashSprites);

    if (PERF_FLAGS.feat_water_scene_copy) {
      for (const wf of this.waterfallMeshes) wf.layers.set(WATER_RENDER_LAYER);
      for (const rp of this.ripples) rp.mesh.layers.set(WATER_RENDER_LAYER);
      if (this.plungeBoilMesh) this.plungeBoilMesh.layers.set(WATER_RENDER_LAYER);
    }

    if (PERF_FLAGS.opt_draw_batching_culling) {
      const skipNodes = new Set<THREE.Object3D>([waterMesh, lakeMesh, this.splashSprites]);
      for (const wf of this.waterfallMeshes) skipNodes.add(wf);
      for (const rp of this.ripples) skipNodes.add(rp.mesh);
      for (const lp of this.lilyPads) skipNodes.add(lp.mesh);
      if (this.plungeBoilMesh) skipNodes.add(this.plungeBoilMesh);
      if (this.rowboatGroup) skipNodes.add(this.rowboatGroup);
      if (this.koiInst) skipNodes.add(this.koiInst);
      consolidateStaticMeshesByMaterial(this.group, skipNodes, this.bag, 140);
      waterMesh.matrixAutoUpdate = false;
      lakeMesh.matrixAutoUpdate = false;
      for (const wf of this.waterfallMeshes) wf.matrixAutoUpdate = false;
      if (this.plungeBoilMesh) this.plungeBoilMesh.matrixAutoUpdate = false;
      this.group.matrixAutoUpdate = false;
    }

    scene.add(this.group);
  }

  private createWaterfallShader(
    shared: SharedPainterlyUniforms,
    brushes: BrushTextureSet,
    tintBoost: number,
    scrollSpeed: number,
    alphaScale: number,
    layerIndex = 0
  ): THREE.ShaderMaterial {
    if (PERF_FLAGS.feat_waterfall_multilayer_mist) {
      const mat = this.bag.add(
        new THREE.ShaderMaterial({
          uniforms: {
            uImpastoMap: { value: brushes.impastoMap },
            tWaterfallStreaks: { value: brushes.impastoMap },
            tOpaqueDepth: { value: null },
            uScreenSize: { value: new THREE.Vector2(1280, 720) },
            uCameraNear: { value: 0.15 },
            uCameraFar: { value: 1050.0 },
            uHasOpaqueCopy: { value: 0.0 },
            uUseStreaksMap: { value: 0.0 },
            uTime: shared.uTime,
            uSunDir: shared.uSunDir,
            uSunColor: shared.uSunColor,
            uSkyColor: shared.uSkyColor,
            uFogColor: shared.uFogColor,
            uSunGlowColor: shared.uSunGlowColor,
            uFogDensity: shared.uFogDensity,
            uNightFactor: shared.uNightFactor,
            uTintBoost: { value: tintBoost },
            uScrollSpeed: { value: scrollSpeed },
            uAlphaScale: { value: alphaScale },
            uLayerIndex: { value: layerIndex },
          },
          vertexShader: WATERFALL_VERTEX_SHADER,
          fragmentShader: WATERFALL_FRAGMENT_SHADER,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      this.waterfallMaterials.push(mat);
      this.depthConsumerMaterials.push(mat);
      return mat;
    }

    return this.bag.add(
      new THREE.ShaderMaterial({
        uniforms: {
          uImpastoMap: { value: brushes.impastoMap },
          uTime: shared.uTime,
          uSunColor: shared.uSunColor,
          uFogColor: shared.uFogColor,
          uFogDensity: shared.uFogDensity,
          uTintBoost: { value: tintBoost },
          uScrollSpeed: { value: scrollSpeed },
          uAlphaScale: { value: alphaScale },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vWorldPos;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D uImpastoMap;
          uniform float uTime;
          uniform vec3 uSunColor;
          uniform vec3 uFogColor;
          uniform float uFogDensity;
          uniform float uTintBoost;
          uniform float uScrollSpeed;
          uniform float uAlphaScale;
          varying vec2 vUv;
          varying vec3 vWorldPos;

          void main() {
            vec2 flowUv = vec2(vUv.x * 2.4, vUv.y * 2.8 + uTime * uScrollSpeed);
            vec3 n1 = texture2D(uImpastoMap, flowUv).rgb;
            vec3 n2 = texture2D(uImpastoMap, flowUv * 1.6 - vec2(0.28, uTime * 0.38)).rgb;

            float foamRibbon = smoothstep(0.42, 0.78, n1.r * 0.62 + n2.g * 0.48);
            float basePlungeFoam = smoothstep(0.24, 0.0, vUv.y);
            float crestFoam = smoothstep(0.78, 0.99, vUv.y);

            vec3 deepFall = vec3(0.24, 0.64, 0.78);
            vec3 foamCol = mix(vec3(0.88, 0.97, 1.0), uSunColor * 1.08, 0.24);
            vec3 col = mix(deepFall, foamCol, clamp(foamRibbon * 0.75 + basePlungeFoam * 0.85 + crestFoam * 0.7, 0.0, 1.0));
            col *= uTintBoost;

            float edgeFade = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x);
            float alpha = clamp((0.68 + foamRibbon * 0.24 + basePlungeFoam * 0.22) * edgeFade * uAlphaScale, 0.0, 0.96);

            float dist = length(cameraPosition - vWorldPos);
            float fogF = 1.0 - exp(-pow(dist * uFogDensity * 0.82, 2.0));
            col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));
            gl_FragColor = vec4(col, alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
  }

  private createCascadeSheetGeometry(width: number, height: number, arcOut: number, waveAmp: number): THREE.BufferGeometry {
    const geo = this.bag.add(new THREE.PlaneGeometry(width, height, 14, 22));
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const t = (y + height * 0.5) / height;
      const zCurve = Math.sin(t * Math.PI * 0.5) * arcOut - Math.cos((x / width) * Math.PI) * waveAmp;
      pos.setZ(i, -zCurve);
    }
    geo.computeVertexNormals();
    return geo;
  }

  private buildWaterfallAmphitheater(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const fallAngle = -0.91;
    const useMultiMist = PERF_FLAGS.feat_waterfall_multilayer_mist;

    if (useMultiMist) {
      const multiSheets: Array<{
        w: number;
        h: number;
        arc: number;
        wave: number;
        pos: [number, number, number];
        boost: number;
        speed: number;
        alpha: number;
        order: number;
        layerIdx: number;
      }> = [
        { w: 6.2, h: 10.7, arc: 2.85, wave: 0.22, pos: [50.45, WATER_LEVEL + 4.45, -25.35], boost: 0.90, speed: 1.05, alpha: 0.92, order: 3, layerIdx: 0 },
        { w: 5.4, h: 10.6, arc: 3.15, wave: 0.30, pos: [50.05, WATER_LEVEL + 4.45, -24.98], boost: 0.98, speed: 1.28, alpha: 0.78, order: 4, layerIdx: 1 },
        { w: 4.3, h: 10.4, arc: 3.45, wave: 0.38, pos: [49.70, WATER_LEVEL + 4.35, -24.65], boost: 1.04, speed: 1.54, alpha: 0.56, order: 4, layerIdx: 2 },
      ];

      const sinA = Math.sin(fallAngle);
      const cosA = Math.cos(fallAngle);
      for (const s of multiSheets) {
        const geo = this.bag.add(new THREE.PlaneGeometry(s.w, s.h, 16, 26));
        const pos = geo.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < pos.count; i++) {
          const lx = pos.getX(i);
          const ly = pos.getY(i);
          const tTop = (ly + s.h * 0.5) / s.h; // 1 = crest lip, 0 = plunge bottom
          const dropT = Math.max(0, Math.min(1, 1 - tTop));
          // Parabolic ballistic throw arching forward from crest lip toward +Z_local (pond)
          let lz = Math.sin(dropT * Math.PI * 0.52) * s.arc - 0.35 + Math.cos((lx / s.w) * Math.PI) * s.wave;

          // Ensure zero terrain cliff face triangles ever pierce the crest or drop sheet
          const wx0 = s.pos[0] + lx * cosA + lz * sinA;
          const wy0 = s.pos[1] + ly;
          const wz0 = s.pos[2] - lx * sinA + lz * cosA;
          const terrY = getTerrainHeight(wx0, wz0);
          if (wy0 < terrY + 0.32 && tTop > 0.16) {
            const liftForward = Math.min(1.85, (terrY + 0.32 - wy0) * 0.65);
            lz += liftForward;
          }
          pos.setZ(i, lz);
        }
        geo.computeVertexNormals();
        const mat = this.createWaterfallShader(shared, brushes, s.boost, s.speed, s.alpha, s.layerIdx);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(...s.pos);
        mesh.rotation.y = fallAngle;
        mesh.renderOrder = s.order;
        this.group.add(mesh);
        this.waterfallMeshes.push(mesh);
      }

      // Low aerated plunge boil collar swirling smoothly at the impact pool
      const boilGeo = this.bag.add(new THREE.CylinderGeometry(2.6, 4.4, 0.72, 24, 2, true));
      const boilMat = this.bag.add(
        new THREE.ShaderMaterial({
          uniforms: {
            tWaterfallStreaks: { value: brushes.impastoMap },
            tOpaqueDepth: { value: null },
            uScreenSize: { value: new THREE.Vector2(1280, 720) },
            uCameraNear: { value: 0.15 },
            uCameraFar: { value: 1050.0 },
            uHasOpaqueCopy: { value: 0.0 },
            uTime: shared.uTime,
            uSunColor: shared.uSunColor,
            uSkyColor: shared.uSkyColor,
            uFogColor: shared.uFogColor,
            uNightFactor: shared.uNightFactor,
          },
          vertexShader: /* glsl */ `
            varying vec2 vUv;
            varying float vViewZ;
            void main() {
              vUv = uv;
              vec4 mv = viewMatrix * modelMatrix * vec4(position, 1.0);
              vViewZ = -mv.z;
              gl_Position = projectionMatrix * mv;
            }
          `,
          fragmentShader: /* glsl */ `
            #include <packing>
            uniform sampler2D tWaterfallStreaks;
            uniform sampler2D tOpaqueDepth;
            uniform vec2 uScreenSize;
            uniform float uCameraNear;
            uniform float uCameraFar;
            uniform float uHasOpaqueCopy;
            uniform float uTime;
            uniform vec3 uSunColor;
            uniform vec3 uSkyColor;
            uniform float uNightFactor;
            varying vec2 vUv;
            varying float vViewZ;
            void main() {
              vec4 nA = texture2D(tWaterfallStreaks, vec2(vUv.x * 3.0 + uTime * 0.22, vUv.y * 1.4 - uTime * 0.95));
              vec4 nB = texture2D(tWaterfallStreaks, vec2(vUv.x * 4.5 - uTime * 0.18, vUv.y * 1.8 - uTime * 1.25));
              float boil = smoothstep(0.28, 0.82, nA.g * 0.55 + nB.b * 0.45);
              float fadeV = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.48, vUv.y);
              float soft = 1.0;
              if (uHasOpaqueCopy > 0.5) {
                vec2 sUv = clamp(gl_FragCoord.xy / max(uScreenSize, vec2(1.0)), vec2(0.001), vec2(0.999));
                float rawZ = texture2D(tOpaqueDepth, sUv).x;
                float sceneZ = rawZ >= 0.9999 ? uCameraFar : -perspectiveDepthToViewZ(rawZ, uCameraNear, uCameraFar);
                soft = clamp((sceneZ - vViewZ) * 1.35, 0.0, 1.0);
              }
              float alpha = boil * fadeV * soft * 0.56;
              if (alpha < 0.01) discard;
              vec3 foam = mix(vec3(0.86, 0.94, 0.98) * (uSkyColor * 0.4 + uSunColor * 0.45 + vec3(0.22)), vec3(0.42, 0.58, 0.76), uNightFactor * 0.72);
              gl_FragColor = vec4(foam, alpha);
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          `,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      this.waterfallMaterials.push(boilMat);
      this.depthConsumerMaterials.push(boilMat);
      this.plungeBoilMesh = new THREE.Mesh(boilGeo, boilMat);
      this.plungeBoilMesh.position.set(47.4, WATER_LEVEL + 0.22, -22.6);
      this.plungeBoilMesh.renderOrder = 4;
      this.group.add(this.plungeBoilMesh);
    } else {
      const sheets: Array<{
        w: number;
        h: number;
        arc: number;
        wave: number;
        pos: [number, number, number];
        boost: number;
        speed: number;
        alpha: number;
        order: number;
      }> = [
        { w: 6.4, h: 10.4, arc: 2.35, wave: 0.25, pos: [50.1, WATER_LEVEL + 4.85, -24.9], boost: 0.94, speed: 1.15, alpha: 0.95, order: 3 },
        { w: 5.5, h: 10.6, arc: 2.65, wave: 0.35, pos: [49.75, WATER_LEVEL + 4.9, -24.6], boost: 1.06, speed: 1.38, alpha: 0.78, order: 4 },
        { w: 4.3, h: 10.2, arc: 2.95, wave: 0.42, pos: [49.45, WATER_LEVEL + 4.75, -24.35], boost: 1.16, speed: 1.62, alpha: 0.52, order: 4 },
      ];

      for (const s of sheets) {
        const geo = this.createCascadeSheetGeometry(s.w, s.h, s.arc, s.wave);
        const mat = this.createWaterfallShader(shared, brushes, s.boost, s.speed, s.alpha);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(...s.pos);
        mesh.rotation.y = fallAngle;
        mesh.renderOrder = s.order;
        this.group.add(mesh);
        this.waterfallMeshes.push(mesh);
      }
    }

    const cliffMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x626b7a,
        accentColor: 0x45754a,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.36,
        rimStrength: 0.32,
      })
    );
    const cliffGeo = this.bag.add(createChiseledRockGeometry(2, 3.1, 0.85));
    if (useMultiMist) {
      // Wet sculpted basalt lip weir sitting neatly behind top spillway crest
      addPaintedMesh(this.group, cliffGeo, cliffMat, this.bag, {
        position: [52.65, WATER_LEVEL + 7.55, -27.45],
        scale: [3.4, 1.15, 2.8],
        rotation: [0.1, fallAngle + 0.15, 0],
      });
    }
    const cliffRocks: Array<[number, number, number, number, number, number]> = [
      [54.6, WATER_LEVEL + 8.9, -28.4, 3.8, 2.3, 3.4],
      [51.4, WATER_LEVEL + 8.7, -30.5, 3.4, 2.5, 3.1],
      [56.8, WATER_LEVEL + 8.2, -24.8, 3.3, 2.6, 3.0],
      [46.8, WATER_LEVEL + 6.4, -29.2, 2.7, 3.1, 2.6],
      [45.1, WATER_LEVEL + 3.8, -28.1, 2.8, 2.8, 2.5],
      [43.8, WATER_LEVEL + 1.0, -25.6, 2.3, 1.6, 2.1],
      [54.2, WATER_LEVEL + 5.4, -20.8, 2.8, 3.0, 2.6],
      [52.5, WATER_LEVEL + 2.9, -19.6, 2.6, 2.3, 2.3],
      [50.8, WATER_LEVEL + 0.9, -18.7, 2.2, 1.4, 2.0],
    ];
    for (let i = 0; i < cliffRocks.length; i++) {
      const [rx, ry, rz, sx, sy, sz] = cliffRocks[i];
      addPaintedMesh(this.group, cliffGeo, cliffMat, this.bag, {
        position: [rx, ry, rz],
        scale: [sx, sy, sz],
        rotation: [i * 0.37, i * 1.07, i * 0.24],
      });
      if (PERF_FLAGS.feat_water_wetness_underwater && ry <= WATER_LEVEL + 4.0) {
        // Bedrock anchor plinth reaching pond bed so base boulders never appear floating underwater
        addPaintedMesh(this.group, cliffGeo, cliffMat, this.bag, {
          position: [rx, ry - sy * 0.78, rz],
          scale: [sx * 0.92, sy * 1.35, sz * 0.92],
          rotation: [0, i * 0.95, 0],
        });
      }
    }

    const rippleGeo = this.bag.add(new THREE.RingGeometry(0.75, 1.0, 32));
    rippleGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 3; i++) {
      const mat = this.bag.add(
        new THREE.MeshBasicMaterial({
          color: 0xe6f8ff,
          transparent: true,
          opacity: 0.4,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      const ring = new THREE.Mesh(rippleGeo, mat);
      ring.position.set(47.4, WATER_LEVEL + 0.035, -22.6);
      ring.renderOrder = 3;
      this.group.add(ring);
      this.ripples.push({ mesh: ring, mat, phase: i / 3 });
    }
  }

  private buildSteppingStones(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const stoneMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x6c727e,
        accentColor: 0x4f7a52,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.55,
        rimStrength: 0.22,
      })
    );
    const stoneGeo = this.bag.add(createChiseledRockGeometry(2, 11.4, 0.42));
    const pedestalGeo = PERF_FLAGS.feat_water_wetness_underwater
      ? this.bag.add(new THREE.CylinderGeometry(0.66, 0.92, 2.3, 8))
      : null;
    const creekStones = getCreekSteppingStoneCoords();
    for (let i = 0; i < creekStones.length; i++) {
      const { x: sx, z: sz } = creekStones[i];
      const h = Math.max(getTerrainHeight(sx, sz), WATER_LEVEL - 0.18);
      addPaintedMesh(this.group, stoneGeo, stoneMat, this.bag, {
        position: [sx, h + 0.125, sz],
        scale: [1.08 + (i % 2) * 0.16, 0.72, 1.02],
        rotation: [0, (i - 3) * 0.8, 0],
        castShadow: false,
      });
      if (pedestalGeo) {
        addPaintedMesh(this.group, pedestalGeo, stoneMat, this.bag, {
          position: [sx, h - 1.08, sz],
          scale: [1.02, 1.0, 0.98],
          rotation: [0, i * 0.7, 0],
          castShadow: false,
        });
      }
    }

    // Sakura causeway stones across Mirror Lake toward Sanctuary Island
    const sakuraStones = getSakuraCausewayStoneCoords();
    for (let i = 0; i < sakuraStones.length; i++) {
      const { x: sx, z: sz } = sakuraStones[i];
      addPaintedMesh(this.group, stoneGeo, stoneMat, this.bag, {
        position: [sx, WATER_LEVEL + 0.125, sz],
        scale: [1.18, 0.72, 1.12],
        rotation: [0, i * 0.65, 0],
        castShadow: false,
      });
      if (pedestalGeo) {
        addPaintedMesh(this.group, pedestalGeo, stoneMat, this.bag, {
          position: [sx, WATER_LEVEL - 1.12, sz],
          scale: [1.08, 1.05, 1.04],
          rotation: [0, i * 0.5, 0],
          castShadow: false,
        });
      }
    }
  }

  private buildArchedFootbridge(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const cx = getStreamCenterX(BRIDGE_Z);
    const bridgeGroup = new THREE.Group();
    bridgeGroup.position.set(cx, WATER_LEVEL + 0.35, BRIDGE_Z);

    const timberMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x825736,
        accentColor: 0xb58554,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.65,
        rimStrength: 0.30,
      })
    );
    const ropeMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xd6ba82,
        accentColor: 0xa6834c,
        brushMap: brushes.impastoMap,
        brushScale: 1.2,
        rimStrength: 0.24,
      })
    );
    const lanternMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xffdc78,
        accentColor: 0xfff8dc,
        emissiveColor: 0xffb845,
        emissiveStrength: 0.85,
        nightEmissiveBoost: 2.6,
        brushMap: brushes.impastoMap,
        brushScale: 1.1,
        rimStrength: 0.55,
      })
    );

    const plankWidth = BRIDGE_HALF_WIDTH * 2;
    const railOffsetZ = BRIDGE_HALF_WIDTH - 0.1;
    const plankCount = 24;
    const plankGeo = this.bag.add(new THREE.BoxGeometry(0.54, 0.14, plankWidth, 2, 1, 2));
    const postGeo = this.bag.add(
      createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.14, -0.78),
          new THREE.Vector2(0.11, -0.40),
          new THREE.Vector2(0.10, 0.55),
          new THREE.Vector2(0.135, 0.68),
          new THREE.Vector2(0.08, 0.80),
          new THREE.Vector2(0.0, 0.84),
        ],
        12
      )
    );
    const lampParts: THREE.BufferGeometry[] = [
      new THREE.CylinderGeometry(0.11, 0.12, 0.05, 8).translate(0, -0.14, 0),
      new THREE.ConeGeometry(0.24, 0.16, 8).translate(0, 0.16, 0),
    ];
    const lampFrameGeo = this.bag.add(mergeGeometries(lampParts, false)!);
    for (const lp of lampParts) lp.dispose();
    const lampCoreGeo = this.bag.add(new THREE.SphereGeometry(0.13, 12, 10));

    const railPtsTop: THREE.Vector3[] = [];
    const railPtsLow: THREE.Vector3[] = [];
    for (let i = 0; i < plankCount; i++) {
      const t = i / (plankCount - 1);
      const x = (t - 0.5) * BRIDGE_SPAN;
      const archY = Math.sin(t * Math.PI) * BRIDGE_ARCH_HEIGHT;
      const slope = Math.cos(t * Math.PI) * ((Math.PI * BRIDGE_ARCH_HEIGHT) / BRIDGE_SPAN);

      addPaintedMesh(bridgeGroup, plankGeo, timberMat, this.bag, {
        position: [x, archY, 0],
        rotation: [0, 0, slope],
      });

      railPtsTop.push(new THREE.Vector3(x, archY + 1.24, 0));
      railPtsLow.push(new THREE.Vector3(x, archY + 0.72, 0));

      if (i % 4 === 0 || i === plankCount - 1) {
        for (const side of [-1, 1]) {
          addPaintedMesh(bridgeGroup, postGeo, timberMat, this.bag, {
            position: [x, archY + 0.65, side * railOffsetZ],
            receiveShadow: false,
          });

          if (i === 0 || i === plankCount - 1) {
            addPaintedMesh(bridgeGroup, lampFrameGeo, timberMat, this.bag, {
              position: [x, archY + 1.56, side * railOffsetZ],
              castShadow: false,
              receiveShadow: false,
            });
            addPaintedMesh(bridgeGroup, lampCoreGeo, lanternMat, this.bag, {
              position: [x, archY + 1.56, side * railOffsetZ],
              castShadow: false,
              receiveShadow: false,
            });
          }
        }
      }
    }

    const railGeoTop = this.bag.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPtsTop), 36, 0.068, 10, false));
    const railGeoLow = this.bag.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPtsLow), 32, 0.042, 8, false));
    for (const side of [-1, 1]) {
      addPaintedMesh(bridgeGroup, railGeoTop, timberMat, this.bag, {
        position: [0, 0, side * railOffsetZ],
        castShadow: false,
        receiveShadow: false,
      });
      addPaintedMesh(bridgeGroup, railGeoLow, ropeMat, this.bag, {
        position: [0, 0, side * railOffsetZ],
        castShadow: false,
        receiveShadow: false,
      });
    }

    this.group.add(bridgeGroup);
  }

  private buildMirrorLakePierAndBoat(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const woodMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x7b5235,
        accentColor: 0xa87849,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.6,
        rimStrength: 0.28,
      })
    );
    const lanternMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xffdf7d,
        accentColor: 0xfff8de,
        emissiveColor: 0xffb342,
        emissiveStrength: 0.9,
        nightEmissiveBoost: 2.8,
        brushMap: brushes.impastoMap,
        brushScale: 1.0,
        rimStrength: 0.55,
      })
    );

    const span = PIER_X_END - PIER_X_START;
    const dockGroup = new THREE.Group();
    const deckY = WATER_LEVEL + 0.41;
    const deckGeo = this.bag.add(new THREE.BoxGeometry(0.95, 0.14, PIER_HALF_WIDTH * 2, 2, 1, 2));
    const pilingGeo = this.bag.add(
      createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.18, -1.3),
          new THREE.Vector2(0.15, 0.85),
          new THREE.Vector2(0.19, 0.95),
          new THREE.Vector2(0.14, 1.15),
          new THREE.Vector2(0.0, 1.24),
        ],
        12
      )
    );
    const lampGeo = this.bag.add(new THREE.SphereGeometry(0.20, 12, 10));

    const planks = 24;
    for (let i = 0; i < planks; i++) {
      const px = PIER_X_START + (i / (planks - 1)) * span;
      addPaintedMesh(dockGroup, deckGeo, woodMat, this.bag, {
        position: [px, deckY, PIER_Z],
      });
      if (i % 6 === 0 || i === planks - 1) {
        for (const side of [-1, 1]) {
          addPaintedMesh(dockGroup, pilingGeo, woodMat, this.bag, {
            position: [px, WATER_LEVEL + 0.18, PIER_Z + side * (PIER_HALF_WIDTH - 0.15)],
          });
          if (i === planks - 1 || i === 0) {
            addPaintedMesh(dockGroup, lampGeo, lanternMat, this.bag, {
              position: [px, WATER_LEVEL + 1.54, PIER_Z + side * (PIER_HALF_WIDTH - 0.15)],
              castShadow: false,
              receiveShadow: false,
            });
          }
        }
      }
    }
    this.group.add(dockGroup);
    if (PERF_FLAGS.feat_anim_smart_sitting) {
      this.smartSeats.push({
        id: 'mirror_lake_pier',
        label: 'Mirror Lake Pier Edge',
        x: PIER_X_END - 0.55,
        y: WATER_LEVEL + 0.48,
        z: PIER_Z,
        seatHeightY: WATER_LEVEL + 0.48,
        facingYaw: -Math.PI * 0.5,
        kind: 'pier',
      });
    }

    // Sculpted wooden skiff rowboat with curved hull ribs, gunwales, benches & resting oars
    const boat = new THREE.Group();
    const boatRestY = WATER_LEVEL + (PERF_FLAGS.feat_water_wetness_underwater ? 0.22 : 0.14);
    boat.position.set(199, boatRestY, PIER_Z + 5.2);
    boat.rotation.y = 0.42;

    const uSteps = 22;
    const vSteps = 12;
    const hPos: number[] = [];
    const hUvs: number[] = [];
    const hIdx: number[] = [];
    for (let u = 0; u <= uSteps; u++) {
      const t = u / uSteps;
      const x = (t - 0.5) * 4.0;
      const beam = Math.sin(Math.pow(t, 0.78) * Math.PI) * 0.96 + (t > 0.7 ? (1 - t) * 0.18 : 0);
      const sheer = Math.pow((t - 0.5) * 2, 2) * 0.24;
      for (let v = 0; v <= vSteps; v++) {
        const phi = (v / vSteps - 0.5) * Math.PI;
        const y = -Math.cos(phi) * 0.52 + 0.24 + sheer * Math.abs(Math.sin(phi));
        const z = Math.sin(phi) * beam;
        hPos.push(x, y, z);
        hUvs.push(t * 3, v / vSteps);
      }
    }
    for (let u = 0; u < uSteps; u++) {
      for (let v = 0; v < vSteps; v++) {
        const a = u * (vSteps + 1) + v;
        const b = (u + 1) * (vSteps + 1) + v;
        const c = (u + 1) * (vSteps + 1) + (v + 1);
        const d = u * (vSteps + 1) + (v + 1);
        hIdx.push(a, b, d, b, c, d);
      }
    }
    const hullGeo = new THREE.BufferGeometry();
    hullGeo.setAttribute('position', new THREE.Float32BufferAttribute(hPos, 3));
    hullGeo.setAttribute('uv', new THREE.Float32BufferAttribute(hUvs, 2));
    hullGeo.setIndex(hIdx);
    hullGeo.computeVertexNormals();
    const hullMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x7b5235,
        accentColor: 0xa87849,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.6,
        rimStrength: 0.28,
        side: THREE.DoubleSide,
      })
    );
    addPaintedMesh(boat, hullGeo, hullMat, this.bag);

    const gunwaleL: THREE.Vector3[] = [];
    const gunwaleR: THREE.Vector3[] = [];
    for (let u = 0; u <= 16; u++) {
      const t = u / 16;
      const x = (t - 0.5) * 4.0;
      const beam = Math.sin(Math.pow(t, 0.78) * Math.PI) * 0.96 + (t > 0.7 ? (1 - t) * 0.18 : 0);
      const sheer = Math.pow((t - 0.5) * 2, 2) * 0.24;
      gunwaleL.push(new THREE.Vector3(x, 0.25 + sheer, beam));
      gunwaleR.push(new THREE.Vector3(x, 0.25 + sheer, -beam));
    }
    addPaintedMesh(boat, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(gunwaleL), 20, 0.055, 8, false), woodMat, this.bag);
    addPaintedMesh(boat, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(gunwaleR), 20, 0.055, 8, false), woodMat, this.bag);

    const seatGeo = this.bag.add(new THREE.BoxGeometry(0.42, 0.075, 1.48));
    addPaintedMesh(boat, seatGeo, woodMat, this.bag, { position: [-0.45, 0.20, 0] });
    addPaintedMesh(boat, seatGeo, woodMat, this.bag, { position: [0.55, 0.20, 0], scale: [1, 1, 0.92] });

    const oarShaftGeo = this.bag.add(new THREE.CylinderGeometry(0.024, 0.032, 2.35, 8));
    oarShaftGeo.rotateZ(Math.PI * 0.5);
    addPaintedMesh(boat, oarShaftGeo, woodMat, this.bag, { position: [-0.1, 0.27, 0.36], rotation: [0, 0.12, 0] });
    addPaintedMesh(boat, oarShaftGeo, woodMat, this.bag, { position: [-0.1, 0.27, -0.36], rotation: [0, -0.10, 0] });

    addPaintedMesh(boat, new THREE.CylinderGeometry(0.03, 0.035, 0.65, 8), woodMat, this.bag, { position: [1.58, 0.42, 0] });
    addPaintedMesh(boat, lampGeo, lanternMat, this.bag, {
      position: [1.58, 0.76, 0],
      castShadow: false,
      receiveShadow: false,
    });
    this.group.add(boat);
    this.rowboatGroup = boat;
  }

  private buildPondLilies(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const padMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x3b8c52,
        accentColor: 0x72b554,
        brushMap: brushes.impastoMap,
        brushScale: 0.9,
        rimStrength: 0.34,
      })
    );
    const lotusPinkMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xf7a8ca,
        accentColor: 0xfff0f7,
        emissiveColor: 0xf279ae,
        emissiveStrength: 0.18,
        brushMap: brushes.impastoMap,
        brushScale: 1.4,
        rimStrength: 0.48,
      })
    );
    const lotusCreamMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xfff3d4,
        accentColor: 0xffe066,
        emissiveColor: 0xffd266,
        emissiveStrength: 0.16,
        brushMap: brushes.impastoMap,
        brushScale: 1.4,
        rimStrength: 0.48,
      })
    );

    const padGeo = this.bag.add(
      new THREE.CylinderGeometry(
        0.65,
        0.65,
        0.04,
        PERF_FLAGS.opt_meshopt_foliage_lods ? 14 : 24,
        1,
        false,
        0,
        Math.PI * 1.84
      )
    );
    const lotusParts: THREE.BufferGeometry[] = [];
    for (let ring = 0; ring < 2; ring++) {
      const petals = ring === 0 ? 8 : 6;
      const tilt = ring === 0 ? -0.78 : -0.36;
      const rad = ring === 0 ? 0.06 : 0.035;
      const scale = ring === 0 ? 1.0 : 0.78;
      for (let p = 0; p < petals; p++) {
        const ang = (p / petals) * Math.PI * 2 + ring * 0.35;
        const pet = new THREE.SphereGeometry(
          0.11 * scale,
          PERF_FLAGS.opt_meshopt_foliage_lods ? 6 : 8,
          PERF_FLAGS.opt_meshopt_foliage_lods ? 4 : 6
        );
        pet.scale(0.55, 1.35, 0.25);
        pet.translate(0, 0.10 * scale, 0);
        pet.rotateX(tilt);
        pet.rotateY(ang);
        pet.translate(-Math.sin(ang) * rad, 0.02, -Math.cos(ang) * rad);
        lotusParts.push(pet);
      }
    }
    const petalGeo = this.bag.add(mergeGeometries(lotusParts, false)!);
    for (const lp of lotusParts) lp.dispose();
    petalGeo.computeVertexNormals();

    const pondCenters: Array<[number, number, number, boolean]> = [
      [38.5, -15.5, 0.95, true],
      [41.2, -16.8, 0.72, false],
      [36.4, -18.2, 1.05, true],
      [42.8, -19.5, 0.88, false],
      [39.8, -14.1, 0.78, true],
      [44.4, -14.8, 0.92, false],
      [35.2, -15.0, 0.68, false],
      [43.6, -12.4, 0.85, true],
      [37.4, -20.4, 0.92, true],
      [46.2, -11.2, 0.84, false],
      [getStreamCenterX(8) - 2.4, 8.2, 0.78, true],
      [getStreamCenterX(9) - 1.8, 9.4, 0.65, false],
      [getStreamCenterX(-4) + 2.2, -4.4, 0.82, true],
      // Mirror Lake Lotus Clusters
      [212, 132, 1.08, true],
      [219, 125, 0.88, false],
      [226, 160, 1.12, true],
      [214, 165, 0.90, true],
      [242, 122, 1.02, true],
      [238, 170, 0.95, false],
    ];

    for (let i = 0; i < pondCenters.length; i++) {
      const [lx, lz, sc, hasFlower] = pondCenters[i];
      const holder = new THREE.Group();
      const baseY = WATER_LEVEL + 0.03;
      holder.position.set(lx, baseY, lz);
      holder.rotation.y = i * 1.47;
      holder.scale.setScalar(sc);

      const pad = new THREE.Mesh(padGeo, padMat);
      holder.add(pad);

      if (hasFlower) {
        const flower = new THREE.Mesh(petalGeo, i % 2 === 0 ? lotusPinkMat : lotusCreamMat);
        flower.position.y = 0.11;
        holder.add(flower);
      }

      this.group.add(holder);
      this.lilyPads.push({ mesh: holder, baseY, phase: i * 0.72 });
    }
  }

  private buildPondKoi(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const koiBody = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, -0.26),
        new THREE.Vector2(0.065, -0.18),
        new THREE.Vector2(0.095, -0.04),
        new THREE.Vector2(0.072, 0.12),
        new THREE.Vector2(0.026, 0.24),
        new THREE.Vector2(0.0, 0.28),
      ],
      16
    );
    koiBody.scale(0.85, 1.0, 1.15);
    koiBody.rotateX(Math.PI * 0.5);
    const tailShape = new THREE.Shape();
    tailShape.moveTo(0, 0);
    tailShape.lineTo(0.11, 0.13);
    tailShape.lineTo(0.04, 0.0);
    tailShape.lineTo(0.11, -0.13);
    tailShape.closePath();
    const tailFin = new THREE.ShapeGeometry(tailShape, 4);
    tailFin.rotateY(-Math.PI * 0.5);
    tailFin.translate(0, 0, 0.26);
    const dorsalFin = new THREE.ShapeGeometry(tailShape, 3);
    dorsalFin.scale(0.65, 0.45, 1);
    dorsalFin.rotateY(-Math.PI * 0.5);
    dorsalFin.rotateX(0.45);
    dorsalFin.translate(0, 0.08, 0.02);
    const bodyGeo = mergeGeometries([koiBody, tailFin, dorsalFin], false)!;
    koiBody.dispose();
    tailFin.dispose();
    dorsalFin.dispose();
    bodyGeo.computeVertexNormals();
    const koiMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0xffffff,
        accentColor: 0xffe4bd,
        brushMap: brushes.impastoMap,
        brushScale: 1.8,
        rimStrength: 0.45,
        side: THREE.DoubleSide,
      })
    );
    this.bag.add(bodyGeo);

    const spots: KoiMeta[] = [
      { centerX: 39.5, centerZ: -17.5, radiusX: 3.4, radiusZ: 2.8, speed: 0.55, phase: 0.4, leapOffset: 0.1 },
      { centerX: 41.0, centerZ: -15.5, radiusX: 2.8, radiusZ: 3.2, speed: -0.48, phase: 2.1, leapOffset: 0.55 },
      { centerX: 37.8, centerZ: -19.0, radiusX: 2.4, radiusZ: 2.2, speed: 0.62, phase: 4.3, leapOffset: 0.32 },
      { centerX: 218.0, centerZ: 148.0, radiusX: 6.5, radiusZ: 5.2, speed: 0.42, phase: 1.0, leapOffset: 0.15 },
      { centerX: 224.0, centerZ: 132.0, radiusX: 5.8, radiusZ: 4.6, speed: -0.38, phase: 2.9, leapOffset: 0.68 },
      { centerX: 230.0, centerZ: 158.0, radiusX: 6.0, radiusZ: 5.0, speed: 0.46, phase: 4.8, leapOffset: 0.42 },
      { centerX: 210.0, centerZ: 150.0, radiusX: 4.5, radiusZ: 3.8, speed: -0.52, phase: 0.8, leapOffset: 0.84 },
      { centerX: 235.0, centerZ: 128.0, radiusX: 5.2, radiusZ: 4.1, speed: 0.40, phase: 3.6, leapOffset: 0.25 },
    ];
    this.koiList.push(...spots);

    const inst = new THREE.InstancedMesh(bodyGeo, koiMat, spots.length);
    const col = new THREE.Color();
    const koiPalette = [0xf2522e, 0xffa833, 0xfff3e0, 0xe83b48, 0xf78636];
    for (let i = 0; i < spots.length; i++) {
      col.setHex(koiPalette[i % koiPalette.length]);
      inst.setColorAt(i, col);
    }
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    if (PERF_FLAGS.opt_draw_batching_culling) {
      inst.boundingSphere = new THREE.Sphere(new THREE.Vector3(135, WATER_LEVEL, 65), 145);
      inst.frustumCulled = true;
      inst.matrixAutoUpdate = false;
    } else {
      inst.frustumCulled = false;
    }
    this.koiInst = inst;
    this.group.add(inst);
  }

  public setSharedWaterTargets(targets: WaterSharedTargets): void {
    for (const m of [...this.waterMaterials, ...this.depthConsumerMaterials]) {
      m.uniforms.tOpaqueColor = targets.tOpaqueColor;
      m.uniforms.tOpaqueDepth = targets.tOpaqueDepth;
      m.uniforms.uScreenSize = targets.uScreenSize;
      m.uniforms.uCameraNear = targets.uCameraNear;
      m.uniforms.uCameraFar = targets.uCameraFar;
      m.uniforms.uHasOpaqueCopy = targets.uHasOpaqueCopy;
    }
  }

  public setSkyCubemap(cube: THREE.CubeTexture | null): void {
    const active = cube && PERF_FLAGS.feat_water_reflections_foam_wakes ? 1.0 : 0.0;
    for (const m of this.waterMaterials) {
      m.uniforms.tSkyCube.value = cube;
      m.uniforms.uUseSkyCube.value = active;
    }
  }

  public stepWakeSimulation(
    renderer: THREE.WebGLRenderer,
    simTime: number,
    heroPos: THREE.Vector3,
    heroSpeed: number,
    quality: QualityPreset
  ): void {
    const allowWake =
      PERF_FLAGS.feat_water_reflections_foam_wakes &&
      (quality === 'high' || quality === 'ultra') &&
      this.wakeRTs !== null &&
      this.wakeMat !== null &&
      this.wakeScene !== null &&
      this.wakeCam !== null;
    if (PERF_FLAGS.feat_waterfall_multilayer_mist) {
      this.splashSprites.count =
        quality === 'low' ? 16 : quality === 'medium' ? 28 : this.splashMaxCount;
    }
    if (!allowWake) {
      for (const m of this.waterMaterials) {
        m.uniforms.uUseWakeSim.value = 0.0;
      }
      return;
    }

    const rts = this.wakeRTs!;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevClearColor = renderer.getClearColor(this._tmpClearColor);
    const prevClearAlpha = renderer.getClearAlpha();

    if (!this.wakeCleared) {
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(rts[0]);
      renderer.clearColor();
      renderer.setRenderTarget(rts[1]);
      renderer.clearColor();
      renderer.setClearColor(prevClearColor, prevClearAlpha);
      this.wakeCleared = true;
      this.wakeAnchorX = Math.floor(heroPos.x / 0.25) * 0.25;
      this.wakeAnchorZ = Math.floor(heroPos.z / 0.25) * 0.25;
    }

    const texelSize = 32.0 / 128.0; // 0.25 m
    const nextAnchorX = Math.floor(heroPos.x / texelSize) * texelSize;
    const nextAnchorZ = Math.floor(heroPos.z / texelSize) * texelSize;
    const dx = nextAnchorX - this.wakeAnchorX;
    const dz = nextAnchorZ - this.wakeAnchorZ;
    this.wakeAnchorX = nextAnchorX;
    this.wakeAnchorZ = nextAnchorZ;

    const minX = nextAnchorX - 16.0;
    const minZ = nextAnchorZ - 16.0;
    const invSpan = 1.0 / 32.0;

    const u = this.wakeMat!.uniforms;
    const readRT = rts[this.wakeReadIdx];
    const writeIdx = 1 - this.wakeReadIdx;
    const writeRT = rts[writeIdx];

    u.tPrevWake.value = readRT.texture;
    (u.uShiftUv.value as THREE.Vector2).set(dx * invSpan, dz * invSpan);
    u.uTime.value = simTime;

    const inWaterDepth = WATER_LEVEL + 0.40 - heroPos.y;
    const hU = (heroPos.x - minX) * invSpan;
    const hV = (heroPos.z - minZ) * invSpan;
    (u.uHeroLocalUv.value as THREE.Vector2).set(hU, hV);
    u.uHeroImpulse.value = inWaterDepth > 0 && heroSpeed > 0.22 ? Math.min(0.28, 0.06 + heroSpeed * 0.032) : 0.0;

    const pU = (47.4 - minX) * invSpan;
    const pV = (-22.6 - minZ) * invSpan;
    (u.uPlungeLocalUv.value as THREE.Vector2).set(pU, pV);
    u.uPlungeStrength.value = pU > -0.15 && pU < 1.15 && pV > -0.15 && pV < 1.15 ? 1.0 : 0.0;

    let koiFound = 0;
    u.uKoiActive0.value = 0.0;
    u.uKoiActive1.value = 0.0;
    for (let i = 0; i < this.koiWorldPos.length && koiFound < 2; i++) {
      const kp = this.koiWorldPos[i];
      const ku = (kp.x - minX) * invSpan;
      const kv = (kp.z - minZ) * invSpan;
      if (ku > 0.04 && ku < 0.96 && kv > 0.04 && kv < 0.96) {
        if (koiFound === 0) {
          (u.uKoiUv0.value as THREE.Vector2).set(ku, kv);
          u.uKoiActive0.value = 1.0;
        } else {
          (u.uKoiUv1.value as THREE.Vector2).set(ku, kv);
          u.uKoiActive1.value = 1.0;
        }
        koiFound++;
      }
    }

    renderer.autoClear = false;
    renderer.setRenderTarget(writeRT);
    renderer.render(this.wakeScene!, this.wakeCam!);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;

    this.wakeReadIdx = writeIdx;
    for (const m of this.waterMaterials) {
      m.uniforms.tWakeMap.value = writeRT.texture;
      (m.uniforms.uWakeBounds.value as THREE.Vector4).set(minX, minZ, invSpan, invSpan);
      m.uniforms.uUseWakeSim.value = 1.0;
    }
  }

  public update(time: number, cameraPos: THREE.Vector3): void {
    const useMultiMist = PERF_FLAGS.feat_waterfall_multilayer_mist;
    const activePuffs = this.splashSprites.count;
    for (let i = 0; i < activePuffs; i++) {
      const m = this.splashMeta[i];
      const life = (time * m.speed + m.phase) % 1;
      const rad = m.radius + life * (useMultiMist ? 3.2 : 2.5);
      const x = 47.4 + Math.cos(m.baseAngle + life * 0.8) * rad;
      const z = -22.6 + Math.sin(m.baseAngle + life * 0.8) * rad;
      const y = useMultiMist
        ? WATER_LEVEL + 0.25 + life * 3.1 + Math.sin(life * Math.PI) * 0.85
        : WATER_LEVEL + 0.35 + Math.sin(life * Math.PI) * 2.05;
      const scale = useMultiMist ? 1.55 + life * 2.35 : (0.7 + life * 1.55) * (1 - life * 0.35);

      this._dummy.position.set(x, y, z);
      if (useMultiMist) {
        this._dummy.rotation.set(0, 0, 0);
      } else {
        this._dummy.lookAt(cameraPos);
      }
      this._dummy.scale.setScalar(scale);
      this._dummy.updateMatrix();
      this.splashSprites.setMatrixAt(i, this._dummy.matrix);
    }
    this.splashSprites.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.ripples.length; i++) {
      const r = this.ripples[i];
      const life = (time * 0.38 + r.phase) % 1;
      r.mesh.scale.setScalar(1.2 + life * 4.4);
      r.mat.opacity = Math.sin(life * Math.PI) * 0.36;
    }

    for (let i = 0; i < this.lilyPads.length; i++) {
      const lp = this.lilyPads[i];
      lp.mesh.position.y = lp.baseY + Math.sin(time * 1.7 + lp.phase) * 0.025;
      lp.mesh.rotation.z = Math.sin(time * 1.1 + lp.phase) * 0.04;
    }

    if (this.rowboatGroup) {
      const restY = WATER_LEVEL + (PERF_FLAGS.feat_water_wetness_underwater ? 0.22 : 0.14);
      this.rowboatGroup.position.y = restY + Math.sin(time * 1.35) * 0.032;
      this.rowboatGroup.rotation.z = Math.sin(time * 1.05) * 0.035;
    }

    if (this.koiInst) {
      for (let i = 0; i < this.koiList.length; i++) {
        const k = this.koiList[i];
        const ang = time * k.speed + k.phase;
        const x = k.centerX + Math.cos(ang) * k.radiusX;
        const z = k.centerZ + Math.sin(ang) * k.radiusZ;
        if (this.koiWorldPos[i]) {
          this.koiWorldPos[i].x = x;
          this.koiWorldPos[i].z = z;
        } else {
          this.koiWorldPos[i] = { x, z };
        }
        // Occasional playful sunlit water leap every ~11s staggered per fish
        const leapCycle = (time * 0.09 + k.leapOffset) % 1;
        const leaping = leapCycle < 0.11;
        const leapT = leaping ? leapCycle / 0.11 : 0;
        const y = leaping
          ? WATER_LEVEL - 0.12 + Math.sin(leapT * Math.PI) * 0.92
          : WATER_LEVEL - 0.16 + Math.sin(time * 2.5 + k.phase) * 0.04;
        const pitch = leaping ? (0.5 - leapT) * 1.45 : 0;
        const yaw = Math.atan2(Math.sin(ang) * k.radiusX * k.speed, -Math.cos(ang) * k.radiusZ * k.speed);

        this._dummy.position.set(x, y, z);
        this._dummy.rotation.set(pitch, yaw, Math.sin(time * 8.0 + k.phase) * 0.09);
        this._dummy.scale.setScalar(1.0);
        this._dummy.updateMatrix();
        this.koiInst.setMatrixAt(i, this._dummy.matrix);
      }
      this.koiInst.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.bag.dispose();
  }
}
