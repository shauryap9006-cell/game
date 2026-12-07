import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { PainterlyPostShader, SoftwarePainterlyShader } from '../shaders/painterlyPost.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { LAKE_CENTER_X, LAKE_CENTER_Z, WATER_LEVEL, getStreamCenterX } from '../utils/noise';
import { PERF_FLAGS } from './perfFlags';
import { QualityPreset } from './types';

export const WATER_RENDER_LAYER = 2;

export interface WaterSharedTargets {
  tOpaqueColor: { value: THREE.Texture | null };
  tOpaqueDepth: { value: THREE.Texture | null };
  uScreenSize: { value: THREE.Vector2 };
  uCameraNear: { value: number };
  uCameraFar: { value: number };
  uHasOpaqueCopy: { value: number };
}

function createDepthRenderTarget(width: number, height: number): THREE.WebGLRenderTarget {
  const depthTexture = new THREE.DepthTexture(Math.max(1, width), Math.max(1, height));
  depthTexture.format = THREE.DepthFormat;
  depthTexture.type = THREE.UnsignedIntType;
  const rt = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });
  rt.texture.generateMipmaps = false;
  rt.depthTexture = depthTexture;
  return rt;
}

class OpaqueScenePass extends RenderPass {
  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean
  ): void {
    this.camera.layers.set(0);
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    this.camera.layers.enable(WATER_RENDER_LAYER);
  }
}

class WaterOverlayPass extends Pass {
  private opaqueCopyRT: THREE.WebGLRenderTarget;
  private copyW = 0;
  private copyH = 0;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly targets: WaterSharedTargets;
  private readonly isSoftwareGl: boolean;
  private preset: QualityPreset = 'high';

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    targets: WaterSharedTargets,
    isSoftwareGl: boolean,
    width: number,
    height: number
  ) {
    super();
    this.needsSwap = false;
    this.clear = false;
    this.scene = scene;
    this.camera = camera;
    this.targets = targets;
    this.isSoftwareGl = isSoftwareGl;
    this.copyW = Math.max(1, Math.floor(width));
    this.copyH = Math.max(1, Math.floor(height));
    this.opaqueCopyRT = createDepthRenderTarget(this.copyW, this.copyH);
  }

  public setQuality(preset: QualityPreset): void {
    this.preset = preset;
  }

  private ensureCopyTargetSize(w: number, h: number): void {
    const iw = Math.max(1, Math.floor(w));
    const ih = Math.max(1, Math.floor(h));
    if (this.copyW === iw && this.copyH === ih) return;
    this.copyW = iw;
    this.copyH = ih;
    this.opaqueCopyRT.depthTexture?.dispose();
    this.opaqueCopyRT.dispose();
    this.opaqueCopyRT = createDepthRenderTarget(iw, ih);
  }

  public override setSize(width: number, height: number): void {
    this.ensureCopyTargetSize(width, height);
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    const w = Math.max(1, readBuffer.width);
    const h = Math.max(1, readBuffer.height);
    this.ensureCopyTargetSize(w, h);

    let copied = false;
    const allowCopy = !this.isSoftwareGl && this.preset !== 'low' && renderer.capabilities.isWebGL2;
    if (allowCopy) {
      const props = renderer.properties as { get: (o: object) => Record<string, unknown> };
      let dstProps = props.get(this.opaqueCopyRT);
      if (dstProps.__webglFramebuffer === undefined) {
        const prev = renderer.getRenderTarget();
        renderer.setRenderTarget(this.opaqueCopyRT);
        renderer.setRenderTarget(prev);
        dstProps = props.get(this.opaqueCopyRT);
      }
      const srcProps = props.get(readBuffer);
      const srcFb = srcProps.__webglFramebuffer as WebGLFramebuffer | undefined;
      const dstFb = dstProps.__webglFramebuffer as WebGLFramebuffer | undefined;
      if (srcFb && dstFb) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const state = renderer.state as unknown as {
          bindFramebuffer: (target: number, fb: WebGLFramebuffer | null) => boolean;
          setScissorTest: (enable: boolean) => void;
        };
        state.setScissorTest(false);
        state.bindFramebuffer(gl.READ_FRAMEBUFFER, srcFb);
        state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dstFb);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
        state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        renderer.setRenderTarget(readBuffer);
        copied = true;
      }
    }

    this.targets.tOpaqueColor.value = copied ? this.opaqueCopyRT.texture : null;
    this.targets.tOpaqueDepth.value = copied ? this.opaqueCopyRT.depthTexture : null;
    this.targets.uScreenSize.value.set(w, h);
    this.targets.uCameraNear.value = this.camera.near;
    this.targets.uCameraFar.value = this.camera.far;
    this.targets.uHasOpaqueCopy.value = copied ? 1.0 : 0.0;

    const oldBg = this.scene.background;
    const oldAutoClear = renderer.autoClear;
    const oldShadowAuto = renderer.shadowMap.autoUpdate;
    const oldShadowNeeds = renderer.shadowMap.needsUpdate;

    this.scene.background = null;
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;
    this.camera.layers.set(WATER_RENDER_LAYER);
    renderer.render(this.scene, this.camera);
    this.camera.layers.set(0);
    this.camera.layers.enable(WATER_RENDER_LAYER);

    this.scene.background = oldBg;
    renderer.autoClear = oldAutoClear;
    renderer.shadowMap.autoUpdate = oldShadowAuto;
    renderer.shadowMap.needsUpdate = oldShadowNeeds;
  }

  public override dispose(): void {
    this.opaqueCopyRT.depthTexture?.dispose();
    this.opaqueCopyRT.dispose();
  }
}

/**
 * Painterly Post-Processing Pipeline:
 * 1. RenderPass -> renders the cel-shaded oil-impasto 3D forest into HDR + Depth buffer
 * 2. PainterlyPostPass -> Edge-preserving Anisotropic Kuwahara + Depth/Luma Sobel ink lines
 *    + fine cold-press cotton linen weave + color grading & vignette
 *    (On software WebGL, runs lightweight SoftwarePainterlyShader so paper/ink/grade stay consistent)
 * 3. UnrealBloomPass -> glows cleanly over crisp painterly silhouettes (hardware GPUs)
 * 4. SMAAPass -> subpixel morphological anti-aliasing across full-resolution edges
 * 5. OutputPass -> ACES Filmic tone mapping & sRGB output
 */
export class PainterlyPostPipeline {
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass | null;
  private readonly smaaPass: SMAAPass;
  private readonly painterlyPass: ShaderPass;
  private readonly waterOverlayPass: WaterOverlayPass | null;
  private readonly isSoftwareGl: boolean;
  private currentPreset: QualityPreset = 'high';
  public enabled = true;
  public readonly waterTargets: WaterSharedTargets = {
    tOpaqueColor: { value: null },
    tOpaqueDepth: { value: null },
    uScreenSize: { value: new THREE.Vector2(1280, 720) },
    uCameraNear: { value: 0.15 },
    uCameraFar: { value: 1050.0 },
    uHasOpaqueCopy: { value: 0.0 },
  };

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    brushes: BrushTextureSet,
    isSoftwareGl: boolean,
    width: number,
    height: number
  ) {
    this.isSoftwareGl = isSoftwareGl;
    const rt1 = createDepthRenderTarget(width, height);
    rt1.texture.name = 'EffectComposer.rt1';
    this.composer = new EffectComposer(renderer, rt1);
    // Give renderTarget2 an independent DepthTexture so RenderPass never shares or drops depth
    const rt2Depth = new THREE.DepthTexture(Math.max(1, width), Math.max(1, height));
    rt2Depth.format = THREE.DepthFormat;
    rt2Depth.type = THREE.UnsignedIntType;
    this.composer.renderTarget2.depthTexture = rt2Depth;

    if (PERF_FLAGS.feat_water_scene_copy) {
      const opaquePass = new OpaqueScenePass(scene, camera);
      this.composer.addPass(opaquePass);
      this.waterOverlayPass = new WaterOverlayPass(
        scene,
        camera,
        this.waterTargets,
        isSoftwareGl,
        width,
        height
      );
      this.composer.addPass(this.waterOverlayPass);
    } else {
      const renderPass = new RenderPass(scene, camera);
      this.composer.addPass(renderPass);
      this.waterOverlayPass = null;
    }

    this.painterlyPass = new ShaderPass(isSoftwareGl ? SoftwarePainterlyShader : PainterlyPostShader);
    if (!isSoftwareGl && PERF_FLAGS.opt_framegraph_post) {
      this.painterlyPass.material.defines = {
        ...this.painterlyPass.material.defines,
        USE_OPTIMIZED_KUWAHARA: '',
      };
    }
    this.painterlyPass.uniforms.uPaperMap.value = brushes.paperGrainMap;
    this.painterlyPass.uniforms.uImpastoMap.value = brushes.impastoMap;
    this.painterlyPass.uniforms.uResolution.value = new THREE.Vector2(width, height);
    this.painterlyPass.uniforms.uCameraNear.value = camera.near;
    this.painterlyPass.uniforms.uCameraFar.value = camera.far;
    this.painterlyPass.uniforms.uIntensity.value = 0.62;
    this.composer.addPass(this.painterlyPass);

    if (!isSoftwareGl) {
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, width), Math.max(1, height)),
        0.26,
        0.45,
        0.86
      );
      this.composer.addPass(this.bloomPass);
    } else {
      this.bloomPass = null;
    }

    this.smaaPass = new SMAAPass();
    if (PERF_FLAGS.opt_framegraph_post) {
      const internalSmaa = this.smaaPass as unknown as {
        _edgesRT?: THREE.WebGLRenderTarget;
        _weightsRT?: THREE.WebGLRenderTarget;
      };
      if (internalSmaa._edgesRT) {
        internalSmaa._edgesRT.texture.type = THREE.UnsignedByteType;
        internalSmaa._edgesRT.dispose();
      }
      if (internalSmaa._weightsRT) {
        internalSmaa._weightsRT.texture.type = THREE.UnsignedByteType;
        internalSmaa._weightsRT.dispose();
      }
      this.smaaPass.setSize(Math.max(1, width), Math.max(1, height));
    }
    this.composer.addPass(this.smaaPass);

    const outputPass = new OutputPass();
    this.composer.addPass(outputPass);
  }

  public setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    const ew = Math.max(1, Math.floor(width * pixelRatio));
    const eh = Math.max(1, Math.floor(height * pixelRatio));
    this.painterlyPass.uniforms.uResolution.value.set(ew, eh);
  }

  public setQuality(preset: QualityPreset): void {
    this.currentPreset = preset;
    this.waterOverlayPass?.setQuality(preset);
    this.smaaPass.enabled = preset !== 'low';
    if (!this.bloomPass) return;

    if (preset === 'low') {
      this.bloomPass.enabled = false;
      this.painterlyPass.enabled = true;
    } else if (preset === 'medium') {
      this.bloomPass.enabled = true;
      this.bloomPass.strength = 0.22;
      this.painterlyPass.enabled = true;
    } else {
      this.bloomPass.enabled = true;
      this.bloomPass.strength = preset === 'ultra' ? 0.32 : 0.26;
      this.painterlyPass.enabled = true;
    }
  }

  public setPainterlyIntensity(intensity: number): void {
    this.painterlyPass.uniforms.uIntensity.value = intensity;
  }

  public getComposer(): EffectComposer {
    return this.composer;
  }

  public getPassNames(): string[] {
    const names = this.waterOverlayPass ? ['OpaqueScenePass', 'WaterOverlayPass', 'PainterlyPostPass'] : ['RenderPass', 'PainterlyPostPass'];
    if (this.bloomPass) names.push('UnrealBloomPass');
    names.push('SMAAPass', 'OutputPass');
    return names;
  }

  public render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number): void {
    this.painterlyPass.uniforms.uTime.value = time;
    this.painterlyPass.uniforms.uCameraNear.value = camera.near;
    this.painterlyPass.uniforms.uCameraFar.value = camera.far;
    // Always bind the depth buffer corresponding to RenderPass's write target
    this.painterlyPass.uniforms.tDepth.value = this.composer.readBuffer.depthTexture;

    let underwater = 0;
    let underwaterDepth = 0;
    if (PERF_FLAGS.feat_water_wetness_underwater && camera.position.y < WATER_LEVEL - 0.015) {
      const cx = camera.position.x;
      const cz = camera.position.z;
      const inChannel = Math.abs(cx - getStreamCenterX(cz)) < 26 && cz > -36 && cz < 320;
      const inLake = Math.hypot(cx - LAKE_CENTER_X, cz - LAKE_CENTER_Z) < 67;
      if (inChannel || inLake) {
        underwaterDepth = WATER_LEVEL - camera.position.y;
        underwater = Math.min(1, underwaterDepth / 0.08);
      }
    }
    this.painterlyPass.uniforms.uUnderWater.value = underwater;
    this.painterlyPass.uniforms.uUnderWaterDepth.value = underwaterDepth;

    if (!this.enabled || (this.isSoftwareGl && this.currentPreset === 'low')) {
      renderer.render(scene, camera);
    } else {
      this.composer.render();
    }
  }

  public dispose(): void {
    this.composer.renderTarget1.depthTexture?.dispose();
    this.composer.renderTarget2.depthTexture?.dispose();
    this.waterOverlayPass?.dispose();
    this.bloomPass?.dispose();
    this.smaaPass.dispose();
    this.painterlyPass.dispose();
    this.composer.dispose();
  }
}
