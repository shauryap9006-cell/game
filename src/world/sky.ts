import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { SKY_FRAGMENT_SHADER, SKY_VERTEX_SHADER } from '../shaders/sky.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { clamp, lerp } from '../utils/random';

interface SkyKey {
  hour: number;
  zenith: THREE.Color;
  horizon: THREE.Color;
  sunColor: THREE.Color;
  shadowTint: THREE.Color;
  skyFill: THREE.Color;
  fogColor: THREE.Color;
  sunGlow: THREE.Color;
  cloudLight: THREE.Color;
  cloudShadow: THREE.Color;
  sunDisc: THREE.Color;
  sunIntensity: number;
  hemiIntensity: number;
}

const SKY_PALETTE: SkyKey[] = [
  // 0:00 Midnight — Deep Prussian-Violet Starry Night
  {
    hour: 0,
    zenith: new THREE.Color('#090f28'),
    horizon: new THREE.Color('#162048'),
    sunColor: new THREE.Color('#4d65a8'),
    shadowTint: new THREE.Color('#131938'),
    skyFill: new THREE.Color('#212f61'),
    fogColor: new THREE.Color('#131c40'),
    sunGlow: new THREE.Color('#6b97eb'),
    cloudLight: new THREE.Color('#344578'),
    cloudShadow: new THREE.Color('#141b38'),
    sunDisc: new THREE.Color('#9bc2ff'),
    sunIntensity: 0.42,
    hemiIntensity: 0.44,
  },
  // 5:45 Golden Dawn — Apricot Rose & Soft Lavender
  {
    hour: 5.75,
    zenith: new THREE.Color('#4d6eb5'),
    horizon: new THREE.Color('#f6a67e'),
    sunColor: new THREE.Color('#ffbe7a'),
    shadowTint: new THREE.Color('#4d4982'),
    skyFill: new THREE.Color('#95a8e6'),
    fogColor: new THREE.Color('#e8a98d'),
    sunGlow: new THREE.Color('#ffc482'),
    cloudLight: new THREE.Color('#ffe0be'),
    cloudShadow: new THREE.Color('#7b6c9e'),
    sunDisc: new THREE.Color('#ffd38a'),
    sunIntensity: 1.25,
    hemiIntensity: 0.72,
  },
  // 9:30 Morning Sun — Lush Studio Ghibli Cerulean & Warm Buttercream
  {
    hour: 9.5,
    zenith: new THREE.Color('#2d79cf'),
    horizon: new THREE.Color('#bfe3ee'),
    sunColor: new THREE.Color('#fff1cc'),
    shadowTint: new THREE.Color('#465b91'),
    skyFill: new THREE.Color('#8ec7f0'),
    fogColor: new THREE.Color('#b4dce6'),
    sunGlow: new THREE.Color('#ffe49e'),
    cloudLight: new THREE.Color('#fffcf2'),
    cloudShadow: new THREE.Color('#84a2cc'),
    sunDisc: new THREE.Color('#fff2b8'),
    sunIntensity: 1.62,
    hemiIntensity: 0.86,
  },
  // 13:30 High Midday — Vibrant Monet Azure & Crisp Gold
  {
    hour: 13.5,
    zenith: new THREE.Color('#2270c9'),
    horizon: new THREE.Color('#c2e7f2'),
    sunColor: new THREE.Color('#fff6db'),
    shadowTint: new THREE.Color('#445a8c'),
    skyFill: new THREE.Color('#93cef5'),
    fogColor: new THREE.Color('#b9e1eb'),
    sunGlow: new THREE.Color('#ffebb3'),
    cloudLight: new THREE.Color('#ffffff'),
    cloudShadow: new THREE.Color('#8ea9cf'),
    sunDisc: new THREE.Color('#fff7cc'),
    sunIntensity: 1.72,
    hemiIntensity: 0.9,
  },
  // 17:45 Impressionist Sunset — Tangerine, Vermilion & Violet Shadows
  {
    hour: 17.75,
    zenith: new THREE.Color('#3b4e99'),
    horizon: new THREE.Color('#f78452'),
    sunColor: new THREE.Color('#ff9d52'),
    shadowTint: new THREE.Color('#443775'),
    skyFill: new THREE.Color('#9e7cc4'),
    fogColor: new THREE.Color('#df8b6b'),
    sunGlow: new THREE.Color('#ffae5c'),
    cloudLight: new THREE.Color('#ffd096'),
    cloudShadow: new THREE.Color('#6b4f85'),
    sunDisc: new THREE.Color('#ffb45c'),
    sunIntensity: 1.38,
    hemiIntensity: 0.72,
  },
  // 20:00 Twilight Dusk — Cobalt & Magenta Indigo
  {
    hour: 20.0,
    zenith: new THREE.Color('#192459'),
    horizon: new THREE.Color('#5a437a'),
    sunColor: new THREE.Color('#9b8de0'),
    shadowTint: new THREE.Color('#272757'),
    skyFill: new THREE.Color('#545f9c'),
    fogColor: new THREE.Color('#3d386b'),
    sunGlow: new THREE.Color('#b889d9'),
    cloudLight: new THREE.Color('#7a6b9e'),
    cloudShadow: new THREE.Color('#2a2852'),
    sunDisc: new THREE.Color('#b6b2f0'),
    sunIntensity: 0.62,
    hemiIntensity: 0.58,
  },
  // 24:00 Wrap back to Midnight
  {
    hour: 24.0,
    zenith: new THREE.Color('#090f28'),
    horizon: new THREE.Color('#162048'),
    sunColor: new THREE.Color('#4d65a8'),
    shadowTint: new THREE.Color('#131938'),
    skyFill: new THREE.Color('#212f61'),
    fogColor: new THREE.Color('#131c40'),
    sunGlow: new THREE.Color('#6b97eb'),
    cloudLight: new THREE.Color('#344578'),
    cloudShadow: new THREE.Color('#141b38'),
    sunDisc: new THREE.Color('#9bc2ff'),
    sunIntensity: 0.42,
    hemiIntensity: 0.44,
  },
];

const _tmpZ = new THREE.Color();
const _tmpH = new THREE.Color();
const _tmpCL = new THREE.Color();
const _tmpCS = new THREE.Color();
const _tmpSD = new THREE.Color();
const _snapQuat = new THREE.Quaternion();
const _snapVec = new THREE.Vector3();

export class SkyAndLighting {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly skyMesh: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly shared: SharedPainterlyUniforms;
  private readonly lastShadowHeroPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly lastShadowSunDir = new THREE.Vector3();
  private shadowDirty = true;
  private shadowFrameTick = 0;
  private skyCubeRT: THREE.WebGLCubeRenderTarget | null = null;
  private skyCubeCam: THREE.CubeCamera | null = null;
  private skyEnvScene: THREE.Scene | null = null;
  private skyEnvMat: THREE.ShaderMaterial | null = null;
  private lastCubeHour = -999;
  public skyEnvTexture: THREE.CubeTexture | null = null;

  constructor(
    scene: THREE.Scene,
    shared: SharedPainterlyUniforms,
    brushes: BrushTextureSet,
    isSoftwareGl: boolean
  ) {
    this.shared = shared;

    // Directional Sun Light with soft shadows (PCF soft)
    this.sunLight = new THREE.DirectionalLight(0xfff1cc, 1.6);
    this.sunLight.position.set(45, 72, 32);
    this.sunLight.castShadow = !isSoftwareGl;
    this.sunLight.layers.enable(2);
    const shadowRes = isSoftwareGl ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowRes, shadowRes);
    const d = 38;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = PERF_FLAGS.opt_shadow_cull_cache ? 132 : 185;
    this.sunLight.shadow.bias = -0.0003;
    this.sunLight.shadow.normalBias = 0.018;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // Cool sky / warm mossy ground hemisphere fill (no flat white ambient!)
    this.hemiLight = new THREE.HemisphereLight(0x8ec7f0, 0x3b4d3f, 0.85);
    this.hemiLight.layers.enable(2);
    scene.add(this.hemiLight);

    // Painted Sky Dome surrounding the expanded 1.2km valley
    const skyGeo = new THREE.SphereGeometry(860, 48, 32);
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uImpastoMap: { value: brushes.impastoMap },
        uTime: shared.uTime,
        uSunDir: shared.uSunDir,
        uZenithColor: { value: new THREE.Color('#2d79cf') },
        uHorizonColor: { value: new THREE.Color('#bfe3ee') },
        uCloudLightColor: { value: new THREE.Color('#fffcf2') },
        uCloudShadowColor: { value: new THREE.Color('#84a2cc') },
        uSunDiscColor: { value: new THREE.Color('#fff2b8') },
        uNightFactor: shared.uNightFactor,
        uWindDir: shared.uWindDir,
      },
      defines: PERF_FLAGS.opt_framegraph_post ? { USE_EARLY_Z_SKY: '' } : undefined,
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      depthFunc: THREE.LessEqualDepth,
    });

    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    this.skyMesh.frustumCulled = false;
    if (PERF_FLAGS.opt_framegraph_post) {
      this.skyMesh.renderOrder = 10;
    }
    scene.add(this.skyMesh);
  }

  public setShadowsEnabled(enabled: boolean, isSoftwareGl: boolean): void {
    this.sunLight.castShadow = enabled && !isSoftwareGl;
    this.invalidateShadows();
  }

  public invalidateShadows(): void {
    this.shadowDirty = true;
    this.lastShadowHeroPos.set(Infinity, Infinity, Infinity);
  }

  public consumeShadowNeedsUpdate(isPlaying: boolean): boolean {
    if (!this.sunLight.castShadow) return false;
    if (this.shadowDirty) {
      this.shadowDirty = false;
      return true;
    }
    if (isPlaying && (this.shadowFrameTick++ & 1) === 0) {
      return true;
    }
    return false;
  }

  public update(hour: number, cameraPos: THREE.Vector3, heroPos: THREE.Vector3, scene: THREE.Scene): void {
    const h = ((hour % 24) + 24) % 24;

    // Keep sky dome centered on camera so horizon is infinite
    this.skyMesh.position.copy(cameraPos);

    // Interpolate keyframe colors
    let k0 = SKY_PALETTE[0];
    let k1 = SKY_PALETTE[SKY_PALETTE.length - 1];
    for (let i = 0; i < SKY_PALETTE.length - 1; i++) {
      if (h >= SKY_PALETTE[i].hour && h <= SKY_PALETTE[i + 1].hour) {
        k0 = SKY_PALETTE[i];
        k1 = SKY_PALETTE[i + 1];
        break;
      }
    }
    const span = Math.max(0.0001, k1.hour - k0.hour);
    const t = clamp((h - k0.hour) / span, 0, 1);
    const st = t * t * (3 - 2 * t);

    _tmpZ.copy(k0.zenith).lerp(k1.zenith, st);
    _tmpH.copy(k0.horizon).lerp(k1.horizon, st);
    _tmpCL.copy(k0.cloudLight).lerp(k1.cloudLight, st);
    _tmpCS.copy(k0.cloudShadow).lerp(k1.cloudShadow, st);
    _tmpSD.copy(k0.sunDisc).lerp(k1.sunDisc, st);

    this.skyMat.uniforms.uZenithColor.value.copy(_tmpZ);
    this.skyMat.uniforms.uHorizonColor.value.copy(_tmpH);
    this.skyMat.uniforms.uCloudLightColor.value.copy(_tmpCL);
    this.skyMat.uniforms.uCloudShadowColor.value.copy(_tmpCS);
    this.skyMat.uniforms.uSunDiscColor.value.copy(_tmpSD);

    this.shared.uSunColor.value.copy(k0.sunColor).lerp(k1.sunColor, st);
    this.shared.uShadowTint.value.copy(k0.shadowTint).lerp(k1.shadowTint, st);
    this.shared.uSkyColor.value.copy(k0.skyFill).lerp(k1.skyFill, st);
    this.shared.uFogColor.value.copy(k0.fogColor).lerp(k1.fogColor, st);
    this.shared.uSunGlowColor.value.copy(k0.sunGlow).lerp(k1.sunGlow, st);

    // Sun orbital arc (rises east at 6:00, zenith at 12:00, sets west at 18:00)
    const dayAngle = ((h - 6) / 24) * Math.PI * 2;
    const sunY = Math.sin(dayAngle);
    const sunHoriz = Math.cos(dayAngle);

    // Night factor: 0 during day, smoothly ramps to 1 after dusk
    const nightFactor = clamp(1 - (sunY + 0.12) / 0.34, 0, 1);
    this.shared.uNightFactor.value = nightFactor;

    // During night, use moon elevation for gentle cool moonlight directional light
    const effectiveY = nightFactor > 0.6 ? Math.max(0.28, -sunY * 0.72) : Math.max(0.18, sunY);
    const effectiveX = nightFactor > 0.6 ? -sunHoriz * 0.8 : sunHoriz * 0.85;
    const effectiveZ = -0.45;
    this.shared.uSunDir.value.set(effectiveX, effectiveY, effectiveZ).normalize();

    // Update Three.js lights & follow hero with texel-snapped tight shadow frustum
    this.sunLight.color.copy(this.shared.uSunColor.value);
    this.sunLight.intensity = lerp(k0.sunIntensity, k1.sunIntensity, st);

    const movedSq = this.lastShadowHeroPos.distanceToSquared(heroPos);
    const sunMovedSq = this.lastShadowSunDir.distanceToSquared(this.shared.uSunDir.value);
    const shouldResnap =
      !PERF_FLAGS.opt_shadow_cull_cache ||
      this.shadowDirty ||
      movedSq > 0.22 * 0.22 ||
      sunMovedSq > 0.008 * 0.008;

    if (shouldResnap) {
      this.lastShadowHeroPos.copy(heroPos);
      this.lastShadowSunDir.copy(this.shared.uSunDir.value);
      this.shadowDirty = true;

      this.sunLight.target.position.set(heroPos.x, heroPos.y, heroPos.z);
      this.sunLight.position.set(
        heroPos.x + this.shared.uSunDir.value.x * 68,
        heroPos.y + this.shared.uSunDir.value.y * 68,
        heroPos.z + this.shared.uSunDir.value.z * 68
      );
      this.sunLight.updateMatrixWorld();
      this.sunLight.target.updateMatrixWorld();

      const shadowCam = this.sunLight.shadow.camera;
      shadowCam.position.copy(this.sunLight.position);
      shadowCam.lookAt(this.sunLight.target.position);
      shadowCam.updateMatrixWorld();

      const snapFactor = PERF_FLAGS.opt_shadow_cull_cache ? 4 : 1;
      const texelSize = ((shadowCam.right - shadowCam.left) / Math.max(1, this.sunLight.shadow.mapSize.width)) * snapFactor;
      _snapQuat.copy(shadowCam.quaternion).invert();
      _snapVec.copy(heroPos).applyQuaternion(_snapQuat);
      _snapVec.x -= Math.round(_snapVec.x / texelSize) * texelSize;
      _snapVec.y -= Math.round(_snapVec.y / texelSize) * texelSize;
      _snapVec.z = 0;
      _snapVec.applyQuaternion(shadowCam.quaternion);
      this.sunLight.target.position.sub(_snapVec);
      this.sunLight.position.sub(_snapVec);
    }

    this.hemiLight.color.copy(this.shared.uSkyColor.value);
    this.hemiLight.groundColor.copy(this.shared.uShadowTint.value);
    this.hemiLight.intensity = lerp(k0.hemiIntensity, k1.hemiIntensity, st);

    // Fog matches painted horizon seamlessly while revealing distant mountain peaks
    this.shared.uFogDensity.value = lerp(0.0030, 0.0048, nightFactor);
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(this.shared.uFogColor.value);
      scene.fog.density = this.shared.uFogDensity.value;
    }
    scene.background = this.shared.uFogColor.value;
  }

  public static formatTimeLabel(hour: number): string {
    const h = ((hour % 24) + 24) % 24;
    const hh = Math.floor(h);
    const mm = Math.floor((h - hh) * 60);
    const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    let period = 'Morning';
    if (h < 5 || h >= 21) period = 'Starry Night';
    else if (h < 7.5) period = 'Golden Dawn';
    else if (h < 12) period = 'Morning';
    else if (h < 16.5) period = 'Sunlit Midday';
    else if (h < 19.2) period = 'Amber Sunset';
    else period = 'Twilight';
    return `${pad(hh)}:${pad(mm)} · ${period}`;
  }

  public updateEnvCubemap(renderer: THREE.WebGLRenderer, hour: number): THREE.CubeTexture | null {
    if (!PERF_FLAGS.feat_water_reflections_foam_wakes) return null;
    if (this.skyCubeRT && Math.abs(hour - this.lastCubeHour) < 0.25) {
      return this.skyEnvTexture;
    }
    if (!this.skyCubeRT) {
      this.skyCubeRT = new THREE.WebGLCubeRenderTarget(128, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        type: THREE.HalfFloatType,
      });
      this.skyCubeCam = new THREE.CubeCamera(0.5, 500, this.skyCubeRT);
      this.skyEnvScene = new THREE.Scene();
      const envGeo = new THREE.SphereGeometry(20, 24, 16);
      this.skyEnvMat = new THREE.ShaderMaterial({
        uniforms: {
          uImpastoMap: this.skyMat.uniforms.uImpastoMap,
          uTime: this.skyMat.uniforms.uTime,
          uSunDir: this.skyMat.uniforms.uSunDir,
          uZenithColor: this.skyMat.uniforms.uZenithColor,
          uHorizonColor: this.skyMat.uniforms.uHorizonColor,
          uCloudLightColor: this.skyMat.uniforms.uCloudLightColor,
          uCloudShadowColor: this.skyMat.uniforms.uCloudShadowColor,
          uSunDiscColor: this.skyMat.uniforms.uSunDiscColor,
          uNightFactor: this.skyMat.uniforms.uNightFactor,
          uWindDir: this.skyMat.uniforms.uWindDir,
        },
        vertexShader: SKY_VERTEX_SHADER,
        fragmentShader: SKY_FRAGMENT_SHADER,
        side: THREE.BackSide,
        depthWrite: false,
      });
      const envSphere = new THREE.Mesh(envGeo, this.skyEnvMat);
      this.skyEnvScene.add(envSphere);
    }
    const prevTarget = renderer.getRenderTarget();
    this.skyCubeCam!.update(renderer, this.skyEnvScene!);
    renderer.setRenderTarget(prevTarget);
    this.lastCubeHour = hour;
    this.skyEnvTexture = this.skyCubeRT.texture;
    return this.skyEnvTexture;
  }

  public dispose(): void {
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
    if (this.skyEnvScene) {
      this.skyEnvScene.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
    }
    this.skyEnvMat?.dispose();
    this.skyCubeRT?.dispose();
  }
}
